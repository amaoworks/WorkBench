import { isAIShortcut } from "../shared/keyboard";
import { AIWorkspaceContext, type AIPageContext } from "../shared/aiWorkspace";
import { cn } from "../shared/cn";
import { unreadCountSchema, type WorkbenchModule } from "../shared/schema";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Bell, CheckSquare2, LayoutDashboard } from "lucide-react";
import { Route, Routes, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiValidated } from "../shared/api";
import { ThemeContext } from "../shared/theme";
import { useCurrentUser, useIsAdmin, userStorageKey } from "../shared/auth";
import { Button, ButtonLink } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/States";
import { useModules } from "../shared/modules";
import { AIPanel } from "../features/ai/AIPanel";
import { useNotificationStream } from "../features/notifications/useNotificationStream";
import { useSettings } from "../features/settings/queries";
import { Sidebar } from "./Sidebar";
import { MobileBottomNav, MobileTopBar } from "./MobileNav";
import { matchesLocation, type NavEntry } from "./navigation";
import { pageRegistry, iconRegistry, menuRegistry, subpageRegistry } from "../modules/registry";
import { ExternalPage } from "./ExternalPage";

const DashboardPage = lazy(() => import("../features/dashboard/DashboardPage"));
const NotificationsPage = lazy(() => import("../features/notifications/NotificationsPage"));
const SettingsPage = lazy(() => import("../features/settings/SettingsPage"));
const AdminSettingsPage = lazy(() => import("../features/settings/AdminSettingsPage"));

const available = (item: WorkbenchModule) =>
  item.enabled && (item.kind === "external" || (item.observedEnabled === true && !item.pending && !item.lastError));
/** Enabled but not serving yet: shown as a grey placeholder instead of disappearing from the nav. */
const moduleNavStatus = (item: WorkbenchModule): NavEntry["status"] =>
  available(item) ? undefined : item.lastError ? "error" : "starting";

type CachedNav = { pageKey: string; label: string; route: string; icon: string; moduleId: string; order: number };
function readNavCache(key: string): CachedNav[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!Array.isArray(value)) return null;
    return value.filter(
      (item): item is CachedNav =>
        typeof item === "object" &&
        item !== null &&
        ["pageKey", "label", "route", "icon", "moduleId"].every((k) => typeof (item as Record<string, unknown>)[k] === "string"),
    );
  } catch {
    return null;
  }
}
function writeNavCache(key: string, items: CachedNav[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    /* Private mode or a full quota only loses the first-paint hint. */
  }
}
const AI_DEFAULT_WIDTH = 380;
const AI_MIN_WIDTH = 320;
const AI_MAX_WIDTH = 680;
const MAIN_MIN_WIDTH = 360;
const MOBILE_BREAKPOINT = 960;

function readCollapsed(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function writeCollapsed(key: string, collapsed: boolean) {
  try {
    localStorage.setItem(key, collapsed ? "1" : "0");
  } catch {
    /* Ignore storage errors. */
  }
}
function readAIWidth(key: string): number {
  try {
    const raw = Number(localStorage.getItem(key));
    if (Number.isFinite(raw) && raw >= AI_MIN_WIDTH && raw <= AI_MAX_WIDTH) return Math.round(raw);
  } catch {
    /* Ignore storage errors. */
  }
  return AI_DEFAULT_WIDTH;
}
function writeAIWidth(key: string, width: number) {
  try {
    localStorage.setItem(key, String(Math.round(width)));
  } catch {
    /* Ignore storage errors. */
  }
}

export function Layout() {
  const user = useCurrentUser();
  const navCacheKey = userStorageKey(user.id, `nav.${user.role}.v1`);
  const sidebarKey = userStorageKey(user.id, "sidebar.collapsed.v1");
  const aiWidthKey = userStorageKey(user.id, "ai.width.v1");
  const modules = useModules();
  const [aiOpen, setAIOpen] = useState(false);
  const [aiBusy, setAIBusy] = useState(false);
  const [aiFullscreen, setAIFullscreen] = useState(false);
  const [pageOverride, setPageContext] = useState<AIPageContext>();
  const aiOpener = useRef<HTMLElement | null>(null);
  const [aiWidth, setAIWidth] = useState(() => readAIWidth(aiWidthKey));
  const [aiResizing, setAIResizing] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1280));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readCollapsed(sidebarKey));
  const settings = useSettings();
  const location = useLocation();
  const isMobile = viewportWidth <= MOBILE_BREAKPOINT;

  const [prevPathname, setPrevPathname] = useState(location.pathname);
  if (location.pathname !== prevPathname) {
    setPrevPathname(location.pathname);
    if (aiFullscreen) setAIFullscreen(false);
  }
  if ((isMobile || !aiOpen) && aiFullscreen) {
    setAIFullscreen(false);
  }

  const sidebarWidth = sidebarCollapsed ? 56 : 216;
  const maxAIWidth = Math.max(
    AI_MIN_WIDTH,
    Math.min(AI_MAX_WIDTH, Math.floor(viewportWidth * 0.55), viewportWidth - sidebarWidth - MAIN_MIN_WIDTH),
  );
  const effectiveAIWidth = Math.min(Math.max(aiWidth, AI_MIN_WIDTH), maxAIWidth);

  const dragRef = useRef<{ startX: number; startWidth: number; latestWidth: number } | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!aiResizing) return;
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const next = Math.min(Math.max(Math.round(drag.startWidth + (drag.startX - event.clientX)), AI_MIN_WIDTH), maxAIWidth);
      drag.latestWidth = next;
      setAIWidth(next);
    };
    const finish = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      setAIResizing(false);
      if (drag) writeAIWidth(aiWidthKey, drag.latestWidth);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [aiResizing, aiWidthKey, maxAIWidth]);

  const startAIResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || isMobile || aiFullscreen) return;
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Fallback to window listeners. */
      }
      dragRef.current = { startX: event.clientX, startWidth: effectiveAIWidth, latestWidth: effectiveAIWidth };
      setAIResizing(true);
    },
    [aiFullscreen, effectiveAIWidth, isMobile],
  );

  const stepAIWidth = useCallback(
    (delta: number) => {
      setAIWidth((current) => {
        const next = Math.min(Math.max(Math.min(current, maxAIWidth) + delta, AI_MIN_WIDTH), maxAIWidth);
        writeAIWidth(aiWidthKey, next);
        return next;
      });
    },
    [aiWidthKey, maxAIWidth],
  );

  const resetAIWidth = useCallback(() => {
    const next = Math.min(AI_DEFAULT_WIDTH, maxAIWidth);
    setAIWidth(next);
    writeAIWidth(aiWidthKey, next);
  }, [aiWidthKey, maxAIWidth]);

  const toggleAI = useCallback(() => {
    if (!aiOpen) {
      const active = document.activeElement;
      aiOpener.current = active instanceof HTMLIFrameElement
        ? active.contentDocument?.querySelector<HTMLElement>(":focus") ?? active
        : active instanceof HTMLElement ? active : null;
    }
    setAIOpen((value) => !value);
  }, [aiOpen]);

  useLayoutEffect(() => {
    if (aiOpen || !aiOpener.current) return;
    const opener = aiOpener.current;
    aiOpener.current = null;
    if (opener !== document.body && opener.isConnected && opener.getClientRects().length && !opener.closest("[inert]")) {
      opener.focus();
      return;
    }
    const button = document.querySelector<HTMLElement>(isMobile ? ".workspace-ai-btn" : ".page-bar-ai");
    const frame = document.querySelector<HTMLIFrameElement>("iframe[data-ai-host]");
    (button ?? frame?.contentDocument?.querySelector<HTMLElement>("[data-ai-trigger]") ?? frame)?.focus();
  }, [aiOpen, isMobile]);

  function toggleSidebar() {
    setSidebarCollapsed((value) => {
      const next = !value;
      writeCollapsed(sidebarKey, next);
      return next;
    });
  }

  const theme = settings.data?.appearance.theme ?? "system";
  const motion = settings.data?.appearance.motion ?? "full";
  const palette = settings.data?.appearance.palette ?? "default";
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const dark = theme === "dark" || (theme === "system" && systemDark);
  useNotificationStream();
  const unread = useQuery({
    queryKey: ["notifications", "count"],
    refetchInterval: 300_000, refetchOnWindowFocus: true,
    queryFn: () => apiValidated("/api/notifications/unread-count", unreadCountSchema),
  });
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.classList.contains("dark") === dark) return;
    root.classList.add("theme-switching");
    root.classList.toggle("dark", dark);
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("theme-switching")));
    return () => {
      cancelAnimationFrame(frame);
      root.classList.remove("theme-switching");
    };
  }, [dark]);
  useEffect(() => {
    document.documentElement.dataset.motion = motion;
  }, [motion]);
  useEffect(() => {
    document.documentElement.dataset.palette = palette;
  }, [palette]);
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (aiFullscreen && event.key === "Escape") {
        event.preventDefault();
        setAIFullscreen(false);
        return;
      }
      if (!isAIShortcut(event)) return;
      event.preventDefault();
      toggleAI();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("workbench:toggle-ai", toggleAI);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("workbench:toggle-ai", toggleAI);
    };
  }, [aiFullscreen, toggleAI]);

  const [navCache] = useState(() => readNavCache(navCacheKey));
  const moduleNav = useMemo(
    () =>
      modules.data?.items
        .filter((item) => item.enabled)
        .flatMap((item) =>
          item.navigation.map((nav) => ({
            ...nav,
            icon: item.icon,
            moduleId: item.id,
            moduleName: item.name,
            status: moduleNavStatus(item),
            error: item.lastError,
          })),
        )
        .sort((a, b) => a.order - b.order) ?? [],
    [modules.data],
  );
  const navigation = useMemo(() => moduleNav.filter((item) => !item.status), [moduleNav]);
  useEffect(() => {
    if (!modules.data) return;
    writeNavCache(
      navCacheKey,
      moduleNav.map(({ pageKey, label, route, icon, moduleId, order }) => ({ pageKey, label, route, icon, moduleId, order })),
    );
  }, [modules.data, moduleNav, navCacheKey]);

  const entries = useMemo<NavEntry[]>(() => {
    const moduleEntries: NavEntry[] = modules.data
      ? moduleNav.map((item) => ({
          key: item.pageKey,
          label: item.label,
          to: item.route,
          icon: iconRegistry[item.icon] ?? CheckSquare2,
          menu: item.status ? [] : (menuRegistry[item.moduleId] ?? []),
          status: item.status,
          statusText:
            item.status === "error"
              ? `${item.moduleName}运行异常${item.error ? `：${item.error}` : ""}`
              : item.status
                ? `${item.moduleName}正在启动`
                : undefined,
        }))
      : navCache && navCache.length > 0
        ? navCache.map((item) => ({
            key: item.pageKey,
            label: item.label,
            to: item.route,
            icon: iconRegistry[item.icon] ?? CheckSquare2,
            menu: [],
            status: "loading" as const,
            statusText: "正在读取业务…",
          }))
        : [1, 2, 3].map((index) => ({ key: `skeleton-${index}`, label: "", to: "/", icon: CheckSquare2, menu: [], status: "skeleton" as const }));
    return [
      { key: "overview", label: "总览", to: "/", icon: LayoutDashboard, menu: [] },
      ...moduleEntries,
      { key: "notifications", label: "通知", to: "/notifications", icon: Bell, badge: unread.data?.count, menu: [] },
    ];
  }, [modules.data, moduleNav, navCache, unread.data?.count]);

  const activeEntry = useMemo(
    () =>
      entries
        .filter((item) => !item.status)
        .reverse()
        .find((item) => (item.to === "/" ? location.pathname === "/" : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`))),
    [entries, location.pathname],
  );
  const context =
    location.pathname === "/settings"
      ? "个人设置"
      : location.pathname === "/admin/settings"
        ? "后台设置"
        : pageContext(activeEntry, location.pathname, location.search);
  const mobileTitle =
    location.pathname === "/settings"
      ? "个人设置"
      : location.pathname === "/admin/settings"
        ? "后台设置"
        : activeEntry?.label ?? "Workbench";
  const hasMobileSubnav = Boolean(activeEntry && !activeEntry.status && activeEntry.menu.length > 0);

  const aiWorkspace = useMemo(
    () => ({
      open: aiOpen,
      busy: aiBusy,
      fullscreen: aiFullscreen,
      mobile: isMobile,
      toggle: toggleAI,
      setPageContext,
    }),
    [aiOpen, aiBusy, aiFullscreen, isMobile, toggleAI],
  );

  return (
    <ThemeContext.Provider value={dark ? "dark" : "light"}>
      <AIWorkspaceContext.Provider value={aiWorkspace}>
        <div
          className={cn(
            "workbench-shell",
            aiOpen && !isMobile && "has-ai-pane",
            aiOpen && !isMobile && aiFullscreen && "is-ai-fullscreen",
            aiResizing && "is-ai-resizing",
          )}
          data-sidebar-collapsed={sidebarCollapsed ? "true" : undefined}
          data-has-mobile-subnav={hasMobileSubnav ? "true" : undefined}
          style={!isMobile ? ({ "--ai-pane-w": `${effectiveAIWidth}px` } as CSSProperties) : undefined}
        >
          <Sidebar entries={entries} collapsed={sidebarCollapsed} onToggleCollapse={toggleSidebar} />
          <div className="workspace-content" inert={aiOpen && !isMobile && aiFullscreen}>
            <MobileTopBar
              title={mobileTitle}
              activeEntry={activeEntry}
              aiOpen={aiOpen}
              aiBusy={aiBusy}
              onOpenAI={toggleAI}
            />
            <div className="workspace-body">
              <main className="workspace-main">
                <Suspense fallback={<PageSkeleton />}>
                  <Routes>
                    <Route index element={<DashboardPage />} />
                    <Route path="notifications" element={<NotificationsPage />} />
                    <Route path="settings" element={<SettingsPage />} />
                    <Route path="admin/settings" element={<AdminSettingsPage />} />
                    {navigation.map((item) => {
                      const Page = pageRegistry[item.pageKey];
                      return Page ? <Route key={item.pageKey} path={item.route.replace(/^\//, "")} element={<Page />} /> : null;
                    })}
                    {navigation.flatMap((item) =>
                      Object.entries(subpageRegistry[item.moduleId] ?? {}).map(([path, Page]) => (
                        <Route key={`${item.pageKey}/${path}`} path={`${item.route.replace(/^\/|\/$/g, "")}/${path}`} element={<Page />} />
                      )),
                    )}
                    <Route path="apps/:moduleId/:pageName" element={<ExternalPage />} />
                    <Route path="*" element={<RouteFallback modules={modules} />} />
                  </Routes>
                </Suspense>
              </main>
            </div>
            <MobileBottomNav entries={entries} />
          </div>
          <AIPanel
            open={aiOpen}
            mobile={isMobile}
            fullscreen={aiFullscreen}
            width={effectiveAIWidth}
            minWidth={AI_MIN_WIDTH}
            maxWidth={maxAIWidth}
            resizing={aiResizing}
            onClose={() => setAIOpen(false)}
            onToggleFullscreen={() => setAIFullscreen((value) => !value)}
            onResizeStart={startAIResize}
            onWidthStep={stepAIWidth}
            onWidthReset={resetAIWidth}
            onBusyChange={setAIBusy}
            context={pageOverride ?? (context ? { route: location.pathname + location.search, label: context } : undefined)}
          />
        </div>
      </AIWorkspaceContext.Provider>
    </ThemeContext.Provider>
  );
}

function pageContext(entry: NavEntry | undefined, pathname: string, search: string) {
  if (!entry) return undefined;
  const sub = entry.menu.find((item) => matchesLocation(item.to, pathname, search));
  return sub && sub.label !== entry.label ? `${entry.label} · ${sub.label}` : entry.label;
}

function PageSkeleton() {
  return (
    <div className="space-y-4 p-5" aria-busy="true" aria-label="页面加载中">
      <Skeleton className="h-8 w-44" />
      <Skeleton className="h-64" />
    </div>
  );
}

function RouteFallback({ modules }: { modules: ReturnType<typeof useModules> }) {
  const { pathname } = useLocation();
  const isAdmin = useIsAdmin();
  if (modules.isPending) return <PageSkeleton />;
  if (modules.isError)
    return (
      <div className="p-5">
        <Notice tone="danger" title="业务列表加载失败" action={<Button variant="secondary" size="sm" onClick={() => modules.refetch()}>重试</Button>}>
          {modules.error.message}
        </Notice>
      </div>
    );
  const owner = modules.data.items.find((item) =>
    item.navigation.some((nav) => pathname === nav.route || pathname.startsWith(`${nav.route.replace(/\/$/, "")}/`)),
  );
  const settingsLink = isAdmin ? (
    <ButtonLink variant="secondary" size="sm" to="/admin/settings?tab=modules">业务管理</ButtonLink>
  ) : undefined;
  if (owner && !owner.enabled)
    return (
      <div className="p-5">
        <Notice title={`${owner.name}未启用`} action={settingsLink}>
          {isAdmin ? null : "需管理员启用"}
        </Notice>
      </div>
    );
  if (owner?.lastError)
    return (
      <div className="p-5">
        <Notice tone="danger" title={`${owner.name}运行异常`} action={settingsLink}>
          {isAdmin ? owner.lastError : "需管理员检查"}
        </Notice>
      </div>
    );
  if (owner && (owner.pending || (owner.kind === "builtin" && owner.observedEnabled !== true)))
    return (
      <div className="space-y-4 p-5" aria-busy="true">
        <Notice title={`${owner.name}正在启动`} />
        <Skeleton className="h-64" />
      </div>
    );
  if (owner)
    return (
      <div className="p-5">
        <Notice tone="warning" title="页面暂不可用" action={settingsLink} />
      </div>
    );
  return (
    <div className="py-20 text-center">
      <h1 className="text-lg font-semibold text-[var(--heading)]">页面不存在</h1>
      <ButtonLink className="mt-5" variant="secondary" size="sm" to="/">
        返回总览
      </ButtonLink>
    </div>
  );
}
