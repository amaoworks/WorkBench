package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"workbench/internal/capabilities/ai"
	"workbench/internal/capabilities/conversation"
	"workbench/internal/capabilities/dashboard"
	"workbench/internal/capabilities/mcp"
	"workbench/internal/capabilities/mobilepush"
	"workbench/internal/capabilities/notifications"
	"workbench/internal/capabilities/scheduler"
	"workbench/internal/capabilities/webhooks"
	"workbench/internal/contracts"
	"workbench/internal/foundation/auth"
	workbenchdb "workbench/internal/foundation/database"
	"workbench/internal/foundation/database/sqlc"
	"workbench/internal/foundation/events"
	"workbench/internal/foundation/httpapi"
	"workbench/internal/foundation/logging"
	"workbench/internal/foundation/modules"
	"workbench/internal/modules/investment"
	"workbench/internal/modules/news"
	"workbench/internal/modules/todo"
	"workbench/internal/webui"
)

type builtinBinding struct {
	id     contracts.ModuleID
	module contracts.Module
	routes contracts.ModuleRouteProvider
}

type App struct {
	webhookDispatcher  *events.Dispatcher
	hooks              *webhooks.Service
	open               []contracts.OpenRoute
	mcp                mcp.Server
	config             Config
	logger             *slog.Logger
	logLevel           *slog.LevelVar
	database           *workbenchdb.Database
	registry           *modules.Registry
	eventStore         *events.Store
	dispatcher         *events.Dispatcher
	channels           *notifications.Channels
	feishuDispatcher   *events.Dispatcher
	wechatDispatcher   *events.Dispatcher
	telegramDispatcher *events.Dispatcher
	telegram           *notifications.Telegram
	mobileDispatcher   *events.Dispatcher
	mobilePush         *mobilepush.Service
	scheduler          *scheduler.Scheduler
	auth               *auth.Service
	handler            http.Handler
	server             *http.Server
	closeOnce          sync.Once
	settingsMu         sync.Mutex
	aiSettings         AISettings
	logging            LoggingSettings
	gateway            *ai.Gateway
	textAI             *ai.TextService
	aiRuntime          *ai.Runtime
	builtins           []builtinBinding
}

func New(ctx context.Context, cfg Config, logger *slog.Logger) (*App, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	mobilePushConfig, err := loadMobilePushConfig(cfg.MobilePush)
	if err != nil {
		return nil, err
	}
	if cfg.PublicURL != "" {
		origin, _ := url.Parse(cfg.PublicURL) // Validated above.
		cfg.AllowedHosts = append(append([]string(nil), cfg.AllowedHosts...), origin.Host)
	}
	cfg.AllowedHosts = uniqueHosts(cfg.AllowedHosts)
	if cfg.LogLevel == "" {
		cfg.LogLevel = "info"
	}
	logger, logLevel, err := logging.New(logger, cfg.LogLevel)
	if err != nil {
		return nil, err
	}
	logger = logger.With("service", "workbench")
	database, err := workbenchdb.Open(ctx, workbenchdb.Config{Driver: cfg.DBDriver, DSN: cfg.DatabaseURL, Path: cfg.DataPath, MaxConnections: 4})
	if err != nil {
		return nil, err
	}
	ready := false
	var registry *modules.Registry
	defer func() {
		if !ready {
			_ = registry.Close()
			_ = database.Close()
		}
	}()
	if err := database.MigrateCore(ctx); err != nil {
		return nil, err
	}
	authService, err := auth.New(ctx, database.SQL(), auth.Config{
		Mode: cfg.AuthMode, ListenAddress: cfg.ListenAddress, PublicHTTPS: cfg.PublicHTTPS(),
		InitialPassword: cfg.Password, AllowedHosts: cfg.AllowedHosts,
		AllowInsecureHTTP: cfg.AllowInsecureHTTP, CORSAllowOrigins: cfg.CORSAllowOrigins,
		PublicURL: cfg.PublicURL, OIDC: cfg.OIDC,
		Logger: logger.With("component", "auth"),
	})
	if err != nil {
		return nil, err
	}

	eventStore := events.NewStore(database.SQL())
	eventStore.SetUserDirectory(authService)
	if err := eventStore.ResetConsumers(ctx); err != nil {
		return nil, err
	}
	notificationService, err := notifications.NewService(database.SQL(), eventStore)
	if err != nil {
		return nil, err
	}
	notificationService.SetUserDirectory(authService)
	todoModule, err := todo.New(database.SQL(), eventStore, notificationService, authService)
	if err != nil {
		return nil, err
	}
	textAI := ai.NewTextService()
	ui, err := webui.New()
	if err != nil {
		return nil, err
	}
	investmentModule, err := investment.New(investment.Dependencies{
		DB: database.SQL(), Users: authService, Notifications: notificationService, Logger: logger.With("component", "investment"),
		FutuPrivateKeyFile: cfg.FutuPrivateKeyFile, Terminal: ui.InvestmentTerminal(),
	})
	if err != nil {
		return nil, err
	}

	newsModule, err := news.New(news.Dependencies{DB: database.SQL(), Users: authService, Events: eventStore, Notifications: notificationService, AI: textAI})
	if err != nil {
		return nil, err
	}
	definitions := []contracts.Module{todoModule, investmentModule, newsModule}
	registry, err = modules.InitializeWith(ctx, database, definitions, modules.Options{
		Logger: logger.With("component", "modules"),
	})
	if err != nil {
		return nil, err
	}
	builtins := bindBuiltinModules(definitions)
	open, err := openRoutes(builtins, registry)
	if err != nil {
		return nil, err
	}

	hub := notifications.NewHub()
	hub.SetUserDirectory(authService)
	consumers := append(registry.Catalog().Consumers, hub.Consumer(), hub.ModuleConsumer([]string{
		"todo.task.created", "todo.task.updated", "todo.task.completed", "todo.task.deleted",
		"news.source.changed", "news.source.deleted", "news.rule.changed", "news.rule.deleted",
		"news.article.changed", "news.article.analyzed", "news.articles.ingested", "news.digest.created", "news.settings.changed",
	}))
	enabled := func(id contracts.ModuleID) bool { return id == "core" || registry.IsEnabled(id) }
	dispatcher, err := events.NewDispatcher(database.SQL(), eventStore, consumers, enabled, logger.With("component", "events"))
	if err != nil {
		return nil, err
	}
	dispatcher.SetUserDirectory(authService)
	telegram := notifications.NewTelegram(database.SQL(), cfg.PublicURL, enabled, logger.With("component", "telegram"))
	telegram.SetUserDirectory(authService)
	telegramDispatcher, err := events.NewDispatcher(database.SQL(), eventStore, []contracts.EventConsumer{telegram.Consumer()}, enabled, logger.With("component", "telegram"))
	if err != nil {
		return nil, err
	}
	telegramDispatcher.SetUserDirectory(authService)
	mobilePushConfig.Allowed = enabled
	mobilePushConfig.RecordDelivery = notificationService.RecordDelivery
	mobilePush, err := mobilepush.New(database.SQL(), mobilePushConfig, auth.DeviceSessionID)
	if err != nil {
		return nil, err
	}
	mobilePush.SetUserDirectory(authService)
	mobileDispatcher, err := events.NewDispatcher(database.SQL(), eventStore, []contracts.EventConsumer{mobilePush.Consumer()}, enabled, logger.With("component", "mobile-push"))
	if err != nil {
		return nil, err
	}
	mobileDispatcher.SetUserDirectory(authService)
	hooks := webhooks.New(database.SQL(), cfg.WebhookAllowPrivate)
	webhookDispatcher, err := events.NewDispatcher(database.SQL(), eventStore, []contracts.EventConsumer{hooks.Consumer()}, enabled, logger.With("component", "webhooks"))
	if err != nil {
		return nil, err
	}
	webhookDispatcher.SetUserDirectory(authService)
	jobs := append(registry.Catalog().Jobs, maintenanceJob(database.SQL()))
	scheduled, err := scheduler.New(ctx, database.SQL(), jobs, enabled, logger.With("component", "scheduler"))
	if err != nil {
		return nil, err
	}
	widgets := append(slices.Clone(registry.Catalog().Widgets), notifications.SummaryWidget)
	dashboardService := dashboard.New(database.SQL(), widgets, func(module contracts.ModuleID) bool {
		return module == notifications.PlatformModule || registry.IsEnabled(module)
	})
	notificationHTTP := notifications.NewHTTPHandler(notificationService, hub)
	tools := append(slices.Clone(registry.Catalog().Tools), notificationAITools(notificationService)...)
	toolRuntime, err := ai.NewToolRuntime(database.SQL(), tools, enabled)
	if err != nil {
		_ = scheduled.Shutdown(context.Background())
		return nil, err
	}
	gateway, err := ai.NewGateway(nil, toolRuntime)
	if err != nil {
		_ = scheduled.Shutdown(context.Background())
		return nil, err
	}
	conversationService, err := conversation.NewService(database.SQL(), gateway)
	if err != nil {
		_ = scheduled.Shutdown(context.Background())
		return nil, err
	}
	conversationHTTP := conversation.NewHTTPHandler(conversationService)
	channels := notifications.NewChannels(notificationService, telegram, toolRuntime, conversationService)
	authService.SetUserDisabledHandler(func(id string) { investmentModule.RevokeUser(id); channels.RevokeUser(id) })
	authService.SetUserEnabledHandler(channels.UserEnabled)
	feishuDispatcher, err := events.NewDispatcher(database.SQL(), eventStore, []contracts.EventConsumer{channels.Consumer("feishu")}, enabled, logger.With("component", "feishu"))
	if err != nil {
		_ = scheduled.Shutdown(context.Background())
		return nil, err
	}
	wechatDispatcher, err := events.NewDispatcher(database.SQL(), eventStore, []contracts.EventConsumer{channels.Consumer("wechat")}, enabled, logger.With("component", "wechat"))
	if err != nil {
		_ = scheduled.Shutdown(context.Background())
		return nil, err
	}
	feishuDispatcher.SetUserDirectory(authService)
	wechatDispatcher.SetUserDirectory(authService)

	application := &App{
		open: open, mcp: mcp.Server{Runtime: toolRuntime}, hooks: hooks, webhookDispatcher: webhookDispatcher,
		config: cfg, logger: logger, logLevel: logLevel, database: database, registry: registry,
		eventStore: eventStore, dispatcher: dispatcher, scheduler: scheduled, auth: authService,
		channels: channels, feishuDispatcher: feishuDispatcher, wechatDispatcher: wechatDispatcher,
		telegram: telegram, telegramDispatcher: telegramDispatcher,
		mobilePush: mobilePush, mobileDispatcher: mobileDispatcher,
		builtins: builtins,
	}
	for _, d := range application.eventDispatchers() {
		if err := d.Register(ctx); err != nil {
			_ = scheduled.Shutdown(context.Background())
			return nil, err
		}
	}
	application.gateway = gateway
	application.textAI = textAI
	application.aiRuntime = ai.NewRuntime(application.config.AIRuntime, database.SQL(), application.config.AIRuntimeIdleTimeout)
	if err := application.loadSettings(ctx); err != nil {
		_ = scheduled.Shutdown(context.Background())
		return nil, err
	}
	application.handler = application.routes(dashboardService, notificationHTTP, conversationHTTP, ui)
	application.server = &http.Server{
		Addr: cfg.ListenAddress, Handler: application.handler,
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 0, IdleTimeout: 2 * time.Minute,
		ErrorLog: slog.NewLogLogger(logger.With("component", "http").Handler(), slog.LevelError),
	}
	ready = true
	logger.Debug("workspace initialized", "component", "app", "modules", len(registry.Catalog().Manifests))
	return application, nil
}

func (a *App) routes(
	dashboardService *dashboard.Service,
	notificationHTTP *notifications.HTTPHandler,
	conversationHTTP *conversation.HTTPHandler,
	ui *webui.Handler,
) http.Handler {
	router := chi.NewRouter()
	router.Use(middleware.RequestID)
	router.Use(a.requestLogger)
	router.Use(a.recoverPanic)
	router.Use(a.auth.Security)
	router.Use(a.session)
	a.auth.OAuthRoutes(router)
	registerOpen(router, a.open, notificationHTTP)
	router.Handle("/mcp", a.mcp)
	router.Get("/health/live", func(w http.ResponseWriter, _ *http.Request) {
		httpapi.Write(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	router.Get("/health/ready", func(w http.ResponseWriter, r *http.Request) {
		if err := a.database.SQL().PingContext(r.Context()); err != nil {
			httpapi.Error(w, http.StatusServiceUnavailable, "database_unavailable", "database unavailable")
			return
		}
		httpapi.Write(w, http.StatusOK, map[string]string{"status": "ready"})
	})

	router.Route("/api/auth", func(r chi.Router) {
		r.Get("/status", a.auth.StatusHandler)
		r.Get("/csrf", a.auth.CSRFTokenHandler)
		r.Post("/login", a.auth.LoginHandler)
		r.Post("/logout", a.auth.LogoutHandler)
		r.Post("/token", a.auth.TokenHandler)
		r.Post("/token/refresh", a.auth.RefreshHandler)
		r.Get("/browser-session", a.auth.BrowserSessionHandler)
		if a.config.AuthMode == auth.ModeOIDC {
			r.Get("/oidc/start", a.auth.OIDCStartHandler)
		}
	})
	if a.config.AuthMode == auth.ModeOIDC {
		router.Get(auth.OIDCCallbackPath, a.auth.OIDCCallbackHandler)
	}
	for _, binding := range a.builtins {
		if binding.routes == nil {
			continue
		}
		for _, route := range binding.routes.Routes() {
			if route.Class == contracts.RoutePublicCallback {
				router.Method(route.Method, route.Pattern, route.Handler)
			}
		}
	}

	router.Group(func(protected chi.Router) {
		protected.Use(a.auth.Require)
		protected.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasPrefix(r.URL.Path, "/api/") {
					w.Header().Set("Cache-Control", "no-store")
				}
				next.ServeHTTP(w, r)
			})
		})
		protected.Group(func(browser chi.Router) {
			browser.Use(a.auth.BrowserOnly)
			a.auth.Management(browser)
			a.hooks.Routes(browser)
		})
		protected.Get("/api/auth/sessions", a.auth.SessionsHandler)
		protected.Delete("/api/auth/sessions/{id}", a.auth.DeleteSessionHandler)
		protected.Post("/api/auth/token/revoke", a.auth.RevokeTokenHandler)
		protected.Post("/api/auth/browser-grant", a.auth.BrowserGrantHandler)
		protected.Post("/api/auth/logout-all", a.auth.LogoutAllHandler)
		if a.config.AuthMode != auth.ModeOIDC {
			protected.With(a.auth.RequireAdmin).Post("/api/auth/signing-key/rotate", a.auth.RotateSigningKeyHandler)
		}
		protected.Route("/api/admin/users", func(admin chi.Router) {
			admin.Use(a.auth.RequireAdmin)
			admin.Get("/", a.auth.ListUsersHandler)
			admin.Post("/", a.auth.CreateUserHandler)
			admin.Patch("/{id}", a.auth.UpdateUserHandler)
			admin.Post("/{id}/password", a.auth.ResetUserPasswordHandler)
		})
		protected.Get("/api/modules", a.listModules)
		protected.With(a.auth.RequireAdmin).Delete("/api/modules/external/{id}", a.unregisterExternal)
		protected.With(a.auth.RequireAdmin).Put("/api/modules/{id}/enabled", a.setModuleEnabled)
		protected.With(a.auth.RequireAdmin).Put("/api/modules/{id}/connection", a.updateExternalConnection)
		protected.With(a.auth.RequireAdmin).Post("/api/modules/{id}/refresh", a.refreshExternal)
		protected.Get("/api/modules/{id}/status", a.getModuleStatus)
		protected.With(a.auth.RequireAdmin).Get("/api/modules/{id}/config", a.getExternalConfig)
		protected.With(a.auth.RequireAdmin).Put("/api/modules/{id}/config", a.putExternalConfig)
		protected.With(a.auth.RequireAdmin).Handle("/modules/{id}/ui/*", a.registry.UIHandler())
		protected.With(a.auth.RequireAdmin).Method(http.MethodGet, "/modules/{id}/settings/*", a.registry.SettingsHandler())
		protected.With(a.auth.RequireAdmin).Method(http.MethodHead, "/modules/{id}/settings/*", a.registry.SettingsHandler())
		protected.With(a.auth.RequireAdmin).Handle("/api/modules/{id}/proxy/*", a.registry.APIProxyHandler())
		protected.Get("/api/dashboard", dashboardService.ServeHTTP)
		protected.Get("/api/dashboard/widgets", dashboardService.Catalog)
		protected.Put("/api/dashboard/layout", dashboardService.Save)
		protected.Delete("/api/dashboard/layout", dashboardService.Reset)
		a.channels.Register(protected, a.auth.RequireAdmin)
		protected.Get("/api/notifications/deliveries", notificationHTTP.Deliveries)
		protected.Get("/api/notifications", notificationHTTP.List)
		protected.Get("/api/notifications/unread-count", notificationHTTP.UnreadCount)
		protected.Put("/api/notifications/read", notificationHTTP.MarkRead)
		protected.Put("/api/notifications/read-all", notificationHTTP.MarkAllRead)
		protected.Put("/api/notifications/archive", notificationHTTP.Archive)
		protected.Get("/api/notifications/stream", notificationHTTP.Stream)
		protected.Post("/api/mobile/push-token", a.mobilePush.RegisterToken)
		protected.Put("/api/mobile/push-token", a.mobilePush.RegisterToken)
		protected.Delete("/api/mobile/push-token", a.mobilePush.DeleteToken)
		protected.Get("/api/ai/status", conversationHTTP.Status)
		protected.Get("/api/ai/usage", a.aiRuntime.Usage)
		protected.Post("/api/chat", conversationHTTP.Chat)
		protected.Post("/api/chat/stream", conversationHTTP.Stream)
		protected.Get("/api/conversations/{id}/messages", conversationHTTP.Messages)
		protected.Get("/api/conversations", conversationHTTP.List)
		protected.Patch("/api/conversations/{id}", conversationHTTP.Rename)
		protected.Delete("/api/conversations/{id}", conversationHTTP.Archive)
		protected.With(a.auth.RequireAdmin).Post("/api/system/backup", a.backup)
		protected.Get("/api/settings", a.getSettings)
		protected.With(a.auth.RequireAdmin).Get("/api/settings/telegram", a.telegram.Settings)
		protected.With(a.auth.RequireAdmin).Put("/api/settings/telegram", a.telegram.SaveSettings)
		protected.With(a.auth.RequireAdmin).Post("/api/settings/telegram/test", a.telegram.TestSettings)
		protected.Get("/api/settings/telegram/recipient", a.telegram.RecipientSettings)
		protected.Put("/api/settings/telegram/recipient", a.telegram.SaveRecipientSettings)
		protected.Post("/api/settings/telegram/recipient/test", a.telegram.TestRecipientSettings)
		protected.With(a.auth.RequireAdmin).Get("/api/settings/telegram/recipients/{userID}", a.telegram.RecipientMappingSettings)
		protected.With(a.auth.RequireAdmin).Put("/api/settings/telegram/recipients/{userID}", a.telegram.SaveRecipientMapping)
		protected.With(a.auth.RequireAdmin).Put("/api/settings/ai", a.saveAISettings)
		protected.With(a.auth.RequireAdmin).Post("/api/settings/ai/test", a.testAISettings)
		protected.With(a.auth.RequireAdmin).Post("/api/settings/ai/models", a.listAIModels)
		protected.Put("/api/settings/appearance", a.saveAppearance)
		protected.With(a.auth.RequireAdmin).Put("/api/settings/logging", a.saveLoggingSettings)
		protected.Put("/api/settings/password", a.auth.ChangePasswordHandler)
		// widgetData serves the read-only card data routes embedded by
		// GET /api/dashboard?include=data; it runs inside this authenticated request.
		widgetData := chi.NewRouter()
		widgetData.Get("/api/notifications", notificationHTTP.List)
		widgetData.Get("/api/notifications/unread-count", notificationHTTP.UnreadCount)
		for _, route := range a.registry.Catalog().Routes {
			protected.Method(route.Method, route.Pattern, a.registry.Gate(route.Module, route.Handler))
			if route.Method == http.MethodGet {
				widgetData.Method(route.Method, route.Pattern, a.registry.Gate(route.Module, route.Handler))
			}
		}
		for _, binding := range a.builtins {
			if binding.routes == nil {
				continue
			}
			for _, route := range binding.routes.Routes() {
				if route.Class == contracts.RoutePublicCallback {
					continue
				}
				protected.Method(route.Method, route.Pattern, a.registry.Gate(binding.id, route.Handler))
				if route.Method == http.MethodGet {
					widgetData.Method(route.Method, route.Pattern, a.registry.Gate(binding.id, route.Handler))
				}
			}
		}
		dashboardService.UseDataHandler(widgetData)
	})
	router.NotFound(ui.ServeHTTP)
	return router
}

func (a *App) session(next http.Handler) http.Handler {
	var policies []contracts.ModuleSessionPolicyProvider
	for _, binding := range a.builtins {
		if policy, ok := binding.module.(contracts.ModuleSessionPolicyProvider); ok {
			policies = append(policies, policy)
		}
	}
	return applySession(a.auth.LoadAndSave, a.auth.Load, next, policies...)
}

func applySession(loadAndSave, load func(http.Handler) http.Handler, next http.Handler, policies ...contracts.ModuleSessionPolicyProvider) http.Handler {
	save := loadAndSave(next)
	read := load(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for _, provider := range policies {
			policy := provider.SessionPolicy(r)
			if policy.ReadOnly {
				if policy.WrapResponse != nil {
					w = policy.WrapResponse(w)
				}
				read.ServeHTTP(w, r)
				return
			}
		}
		save.ServeHTTP(w, r)
	})
}

func bindBuiltinModules(definitions []contracts.Module) []builtinBinding {
	bindings := make([]builtinBinding, 0, len(definitions))
	for _, definition := range definitions {
		binding := builtinBinding{id: definition.Manifest().ID, module: definition}
		if routes, ok := definition.(contracts.ModuleRouteProvider); ok {
			binding.routes = routes
		}
		bindings = append(bindings, binding)
	}
	return bindings
}

func (a *App) listModules(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	items := a.registry.List()
	if !contracts.IsAdmin(r.Context()) {
		items = slices.DeleteFunc(items, func(item modules.ListedModule) bool { return item.Kind == modules.KindExternal })
	}
	httpapi.Write(w, http.StatusOK, map[string]any{"items": items})
}

func (a *App) setModuleEnabled(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if err := httpapi.Decode(w, r, &input, 4096); err != nil || input.Enabled == nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid_request", "enabled is required")
		return
	}
	id := contracts.ModuleID(r.PathValue("id"))
	if a.registry.IsExternal(id) {
		result, err := a.registry.SetExternalEnabled(r.Context(), id, *input.Enabled)
		if err != nil {
			writeModuleError(w, err)
			return
		}
		status := http.StatusOK
		if result.Pending {
			status = http.StatusAccepted
		}
		httpapi.Write(w, status, result.Module)
		return
	}
	if err := a.registry.SetEnabled(r.Context(), id, *input.Enabled); err != nil {
		writeModuleError(w, err)
		return
	}
	if *input.Enabled {
		a.eventStore.Notify()
	}
	a.logger.Info("module state changed", "component", "modules", "module", id, "enabled", *input.Enabled)
	listed, _ := a.registry.GetListed(id)
	httpapi.Write(w, http.StatusOK, listed)
}

func (a *App) updateExternalConnection(w http.ResponseWriter, r *http.Request) {
	var input modules.ConnectionInput
	if err := httpapi.Decode(w, r, &input, 8192); err != nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid_request", "连接配置格式不正确")
		return
	}
	listed, err := a.registry.UpdateConnection(r.Context(), contracts.ModuleID(r.PathValue("id")), input)
	if err != nil {
		writeModuleError(w, err)
		return
	}
	httpapi.Write(w, http.StatusOK, listed)
}

func (a *App) refreshExternal(w http.ResponseWriter, r *http.Request) {
	listed, err := a.registry.Refresh(r.Context(), contracts.ModuleID(r.PathValue("id")))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	httpapi.Write(w, http.StatusOK, listed)
}

func (a *App) getModuleStatus(w http.ResponseWriter, r *http.Request) {
	if a.registry.IsExternal(contracts.ModuleID(r.PathValue("id"))) && !contracts.IsAdmin(r.Context()) {
		httpapi.Error(w, http.StatusForbidden, "admin_required", "需要管理员权限")
		return
	}
	listed, ok := a.registry.GetListed(contracts.ModuleID(r.PathValue("id")))
	if !ok {
		httpapi.Error(w, http.StatusNotFound, "module_not_found", "模块不存在")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpapi.Write(w, http.StatusOK, listed)
}

func (a *App) getExternalConfig(w http.ResponseWriter, r *http.Request) {
	body, err := a.registry.GetConfig(r.Context(), contracts.ModuleID(r.PathValue("id")))
	if err != nil {
		writeModuleError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func (a *App) putExternalConfig(w http.ResponseWriter, r *http.Request) {
	var raw json.RawMessage
	if err := httpapi.Decode(w, r, &raw, 64<<10); err != nil {
		httpapi.Error(w, http.StatusBadRequest, "invalid_request", "配置格式不正确")
		return
	}
	body, err := a.registry.PutConfig(r.Context(), contracts.ModuleID(r.PathValue("id")), raw)
	if err != nil {
		writeModuleError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func (a *App) unregisterExternal(w http.ResponseWriter, r *http.Request) {
	if err := a.registry.Unregister(r.Context(), contracts.ModuleID(r.PathValue("id"))); err != nil {
		writeModuleError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeModuleError(w http.ResponseWriter, err error) {
	var apiErr *modules.Error
	if errors.As(err, &apiErr) {
		httpapi.Error(w, apiErr.Status, apiErr.Code, apiErr.Message)
		return
	}
	httpapi.Error(w, http.StatusInternalServerError, "internal_error", "模块操作失败")
}

func (a *App) Handler() http.Handler { return a.handler }
func (a *App) DB() *sql.DB           { return a.database.SQL() }

func maintenanceJob(db *sql.DB) contracts.JobDefinition {
	return contracts.JobDefinition{
		ID: "core.maintenance", Module: "core",
		Schedule: contracts.ScheduleSpec{Kind: contracts.ScheduleInterval, Interval: 24 * time.Hour},
		TimeZone: "UTC", Timeout: time.Minute,
		OverlapPolicy: contracts.OverlapSkip, MisfirePolicy: contracts.MisfireRunOnce,
		Retry: contracts.RetryPolicy{MaxAttempts: 3, InitialWait: time.Minute, MaxWait: 15 * time.Minute},
		Handler: func(ctx context.Context, _ contracts.JobRun) error {
			now := time.Now().UTC()
			tx, err := db.BeginTx(ctx, nil)
			if err != nil {
				return err
			}
			defer tx.Rollback()
			queries := dbsqlc.New(tx)
			if err := queries.DeleteExpiredSessionsForMaintenance(ctx, now.UnixMilli()); err != nil {
				return err
			}
			if err := queries.DeleteExpiredDeviceSessions(ctx, now.UnixMilli()); err != nil {
				return err
			}
			if err := queries.DeleteExpiredBrowserGrants(ctx, now.UnixMilli()); err != nil {
				return err
			}
			if err := queries.DeleteExpiredSigningKeys(ctx, sql.NullInt64{Int64: now.Add(-15 * time.Minute).UnixMilli(), Valid: true}); err != nil {
				return err
			}
			if err := queries.DeleteExpiredBrowserSessions(ctx, now.Add(-7*24*time.Hour).UnixMilli()); err != nil {
				return err
			}
			old := now.Add(-30 * 24 * time.Hour).UnixMilli()
			for _, prune := range []func(context.Context, int64) error{queries.PruneDeliveries, queries.PruneAccess, queries.PruneGrants, queries.PruneClients, queries.PruneHookResults} {
				if err := prune(ctx, old); err != nil {
					return err
				}
			}
			if err := queries.PruneReceipts(ctx, now.Add(-48*time.Hour).UnixMilli()); err != nil {
				return err
			}
			if err := queries.PruneActions(ctx, now.UnixMilli()); err != nil {
				return err
			}
			if err := queries.PruneCodes(ctx, now.UnixMilli()); err != nil {
				return err
			}
			if err := queries.PrunePATs(ctx, sql.NullInt64{Int64: old, Valid: true}); err != nil {
				return err
			}
			cutoff := now.Add(-90 * 24 * time.Hour).UnixMilli()
			if err := queries.DeleteOldHandledNotifications(ctx, cutoff); err != nil {
				return err
			}
			return tx.Commit()
		},
	}
}

func (a *App) backup(w http.ResponseWriter, r *http.Request) {
	if !a.database.BackupSupported() {
		httpapi.Error(w, http.StatusNotImplemented, "backup_unsupported", "PostgreSQL backups are managed by the database service")
		return
	}
	backupDir := filepath.Join(filepath.Dir(a.config.DataPath), "backups")
	name := "workbench-" + time.Now().UTC().Format("20060102T150405.000Z") + ".db"
	destination := filepath.Join(backupDir, name)
	if err := a.database.Backup(r.Context(), destination); err != nil {
		a.logger.Error("online backup failed", "component", "database", "error", err)
		httpapi.Error(w, http.StatusInternalServerError, "backup_failed", "could not create backup")
		return
	}
	a.logger.Info("online backup created", "component", "database", "file", name)
	httpapi.Write(w, http.StatusCreated, map[string]string{"file": name})
}

func (a *App) Run(ctx context.Context) error {
	defer a.aiRuntime.Close()
	runCtx, cancelRun := context.WithCancel(ctx)
	defer cancelRun()
	listener, err := net.Listen("tcp", a.config.ListenAddress)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", a.config.ListenAddress, err)
	}
	defer listener.Close()
	if err := a.scheduler.Start(runCtx); err != nil {
		_ = a.shutdownScheduler(context.Background())
		return fmt.Errorf("start scheduler: %w", err)
	}
	if a.channels != nil {
		a.channels.Start(runCtx)
		defer a.channels.Stop()
	}
	dispatchDone := make(chan error, len(a.eventDispatchers()))
	var dispatchers sync.WaitGroup
	for _, dispatcher := range a.eventDispatchers() {
		dispatchers.Add(1)
		go func() { defer dispatchers.Done(); dispatchDone <- dispatcher.Run(runCtx) }()
	}
	defer func() { cancelRun(); dispatchers.Wait() }()
	serverDone := make(chan error, 1)
	go func() {
		serverDone <- a.server.Serve(listener)
	}()
	a.logger.Info("workbench started", "component", "app", "address", listener.Addr().String(), "authMode", a.config.AuthMode, "publicURL", a.config.PublicURL)
	a.startModules(runCtx)

	select {
	case <-ctx.Done():
	case err := <-serverDone:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("serve HTTP: %w", err)
		}
	case err := <-dispatchDone:
		if err != nil {
			return fmt.Errorf("event dispatcher: %w", err)
		}
	}
	cancelRun()
	a.logger.Info("workbench stopping", "component", "app")
	a.aiRuntime.Close()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), a.config.ShutdownGrace)
	defer cancel()
	schedulerErr := a.shutdownScheduler(shutdownCtx)
	if schedulerErr != nil {
		return schedulerErr
	}
	_ = a.registry.Close()
	serverErr := a.server.Shutdown(shutdownCtx)
	if serverErr == nil && schedulerErr == nil {
		a.logger.Info("workbench stopped", "component", "app")
	}
	return errors.Join(serverErr, schedulerErr)
}

func (a *App) eventDispatchers() []*events.Dispatcher {
	all := []*events.Dispatcher{a.dispatcher, a.telegramDispatcher, a.feishuDispatcher, a.wechatDispatcher, a.mobileDispatcher, a.webhookDispatcher}
	result := make([]*events.Dispatcher, 0, len(all))
	for _, dispatcher := range all {
		if dispatcher != nil {
			result = append(result, dispatcher)
		}
	}
	return result
}

func (a *App) startModules(ctx context.Context) {
	for _, binding := range a.builtins {
		if startup, ok := binding.module.(contracts.ModuleStartup); ok {
			startup.OnStarted(ctx)
		}
	}
}

func (a *App) shutdownScheduler(ctx context.Context) error {
	return a.scheduler.Shutdown(ctx)
}

func (a *App) Close() error {
	var result error
	a.closeOnce.Do(func() {
		a.aiRuntime.Close()
		if a.channels != nil {
			a.channels.Stop()
		}
		if err := a.shutdownScheduler(context.Background()); err != nil {
			result = err
			return
		}
		result = errors.Join(a.registry.Close(), a.database.Close())
	})
	return result
}

// uniqueHosts drops empty and repeated host names (case-insensitive), keeping the first spelling and order.
func uniqueHosts(hosts []string) []string {
	seen := make(map[string]bool, len(hosts))
	result := make([]string, 0, len(hosts))
	for _, host := range hosts {
		host = strings.TrimSpace(host)
		key := strings.ToLower(host)
		if host == "" || seen[key] {
			continue
		}
		seen[key] = true
		result = append(result, host)
	}
	return result
}
