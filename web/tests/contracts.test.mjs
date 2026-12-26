import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import * as shared from "../src/shared/schema.ts";
import * as settings from "../src/features/settings/schema.ts";
import * as ai from "../src/features/ai/schema.ts";
import * as todo from "../src/modules/todo/schema.ts";
import * as investment from "../src/modules/investment/schema.ts";
import * as news from "../src/modules/news/schema.ts";

const schemas = {
  authStatus: shared.authStatusSchema, loginResponse: shared.loginResponseSchema, modules: shared.modulesResponseSchema,
  managedUsers: settings.managedUsersSchema, createdUser: settings.createdUserSchema,
  updatedUser: settings.updatedUserSchema, resetUserPassword: settings.resetUserPasswordSchema,
  telegramRecipient: settings.telegramRecipientSchema,
  channelsOverview: settings.channelsOverviewSchema, channelBindCode: settings.channelBindCodeSchema,
  feishuAdmin: settings.feishuAdminSchema, channelStatus: settings.channelStatusSchema,
  feishuMapping: settings.feishuMappingSchema, wechatQR: settings.wechatQRSchema,
  wechatQRStatus: settings.wechatQRStatusSchema, notificationDeliveries: settings.notificationDeliveriesSchema,
  module: shared.moduleSchema, dashboard: shared.dashboardSchema, widgets: shared.widgetCatalogSchema,
  notifications: shared.notificationsPageSchema, unreadCount: shared.unreadCountSchema,
  aiStatus: shared.aiStatusSchema, aiModels: settings.aiModelsSchema, aiUsage: settings.aiUsageSchema, error: shared.apiErrorSchema, saved: shared.savedSchema,
  settings: settings.settingsSchema, appearance: settings.appearanceSchema, logging: settings.loggingSettingsSchema,
  deviceSessions: settings.deviceSessionsSchema,
  tokens: settings.tokensSchema, tokenCreated: settings.tokenCreatedSchema,
  tokenAccessLog: settings.tokenAccessLogSchema,
  webhooks: settings.webhooksSchema, webhookCreated: settings.webhookCreatedSchema,
  webhookTest: settings.webhookTestSchema,
  oauthGrants: settings.oauthGrantsSchema,
  oauthAuthorizePreview: settings.oauthAuthorizePreviewSchema,
  oauthAuthorizeDecision: settings.oauthAuthorizeDecisionSchema,
  conversations: ai.conversationsPageSchema, conversationMessages: ai.conversationMessagesPageSchema,
  backup: settings.backupSchema, task: todo.taskSchema, tasks: todo.tasksResponseSchema,
  summary: todo.summarySchema, todoToday: todo.todoTodaySchema, taskCounts: todo.taskCountsSchema,
  reminder: todo.reminderSchema, reminders: todo.remindersResponseSchema,
  taskComplete: todo.taskCompleteSchema, completions: todo.completionsResponseSchema,
  wallosImport: todo.wallosImportSchema,
  schwab: investment.schwabSettingsSchema, marketDataStatus: investment.marketDataStatusSchema, futu: investment.futuSettingsSchema, overnight: investment.overnightSettingsSchema,
  investmentSnapshot: investment.overviewSnapshotSchema, investmentQuotes: investment.overviewQuotesSchema, investmentAlerts: investment.overviewAlertsSchema,
  investmentPositions: investment.positionsResponseSchema, investmentOrders: investment.ordersResponseSchema,
  investmentNetworth: investment.netWorthHistorySchema,
  investmentPreferences: investment.investmentViewPreferencesSchema, investmentPreferenceSaved: investment.investmentPreferenceSavedSchema,
  telegram: settings.telegramSettingsSchema, priceMonitor: investment.priceMonitorSchema, priceRule: investment.priceRuleSchema, priceHistory: investment.priceHistorySchema,
  newsSources: news.sourcesResponseSchema, newsSource: news.sourceSchema,
  newsRefreshSource: news.refreshSourceSchema, newsRefreshAll: news.refreshAllSchema,
  newsRules: news.rulesResponseSchema, newsRule: news.ruleSchema,
  newsArticles: news.articlesResponseSchema, newsArticle: news.articleSchema,
  newsSettings: news.settingsSchema, newsStats: news.statsSchema,
  newsDigests: news.digestsResponseSchema, newsDigest: news.digestSchema,
  newsBrief: news.newsBriefSchema
};

const temporary = mkdtempSync(join(tmpdir(), "workbench-contracts-"));
let samples;
try {
  const output = join(temporary, "responses.json");
  execFileSync(process.env.GO_BIN || "go", ["test", "./internal/app", "-run", "^TestFrontendContracts$", "-count=1"], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    env: { ...process.env, WORKBENCH_CONTRACT_OUTPUT: output },
    timeout: 120_000, stdio: "inherit"
  });
  samples = JSON.parse(readFileSync(output, "utf8"));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}

test("every declared contract has a real backend response", () => {
  assert.deepEqual(new Set(samples.map((sample) => sample.schema)), new Set(Object.keys(schemas)));
});

for (const sample of samples) {
  test(`${sample.name}: HTTP ${sample.status} matches the production schema`, () => {
    assert.ok(schemas[sample.schema], `unknown contract ${sample.schema}`);
    const result = schemas[sample.schema].safeParse(sample.body);
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  });
}

// Mutate actual responses so the test also proves that nested fields, optional
// populated fields and array entries are checked, not just the envelope.
function scalarPaths(value, prefix = []) {
  if (value === null || typeof value !== "object") return [prefix];
  return Object.entries(value).flatMap(([key, child]) => scalarPaths(child, [...prefix, key]));
}
for (const sample of samples) {
  test(`${sample.name}: detects field type drift`, () => {
    const schema = schemas[sample.schema];
    const parsed = schema.parse(sample.body);
    // Embedded widget data is opaque to the dashboard schema; it is checked per widget below.
    const opaque = (path) => sample.schema === "dashboard" && path[0] === "widgets" && path[2] === "data";
    for (const path of scalarPaths(parsed).filter((path) => !opaque(path))) {
      const damaged = structuredClone(parsed);
      let parent = damaged;
      for (const key of path.slice(0, -1)) parent = parent[key];
      parent[path.at(-1)] = { incompatible: true };
      assert.equal(schema.safeParse(damaged).success, false, `accepted changed ${path.join(".")}`);
    }
  });
}

for (const [name, path] of [
  ["module.enabled", ["observedEnabled"]],
  ["settings", ["logging", "level"]],
  ["auth.device-sessions", ["items", 0, "deviceName"]],
  ["ai.conversations", ["items", 0, "title"]],
  ["ai.messages", ["messages", 0, "content"]],
  ["ai.models", ["models", 0]],
  ["task.created", ["id"]],
  ["schwab", ["reauthorizationRequired"]],
  ["futu", ["keyFileConfigured"]],
  ["tasks.paginated", ["items", 0, "title"]]
]) {
  test(`${name}: detects missing ${path.join(".")}`, () => {
    const sample = samples.find((item) => item.name === name);
    const damaged = structuredClone(sample.body);
    let parent = damaged;
    for (const key of path.slice(0, -1)) parent = parent[key];
    delete parent[path.at(-1)];
    assert.equal(schemas[sample.schema].safeParse(damaged).success, false);
  });
}

test("new session and conversation fixtures exercise populated pagination", () => {
  const sessions = samples.find((sample) => sample.name === "auth.device-sessions").body;
  const conversations = samples.find((sample) => sample.name === "ai.conversations").body;
  const messages = samples.find((sample) => sample.name === "ai.messages").body;
  assert.ok(sessions.items.length > 0);
  assert.ok(conversations.items.length > 0 && conversations.nextCursor);
  assert.ok(messages.messages.length > 0 && messages.nextCursor);
});

const widgetDataSchemas = {
  "investment.snapshot": investment.overviewSnapshotSchema, "investment.quotes": investment.overviewQuotesSchema,
  "investment.alerts": investment.overviewAlertsSchema, "todo.today": todo.todoTodaySchema, "news.brief": news.newsBriefSchema,
  "notifications.summary": shared.unreadCountSchema
};
test("dashboard include=data embeds each widget's own contract", () => {
  const widgets = samples.find((sample) => sample.name === "dashboard.data").body.widgets;
  assert.ok(widgets.some((widget) => widget.data !== undefined), "no widget data embedded");
  for (const widget of widgets) {
    if (widget.data === undefined) continue;
    const schema = widgetDataSchemas[widget.widgetKind];
    assert.ok(schema, `no schema for ${widget.widgetKind}`);
    const result = schema.safeParse(widget.data);
    assert.equal(result.success, true, `${widget.id}: ${JSON.stringify(result.error?.issues)}`);
  }
});

test("market data contracts distinguish no provider from shared Futu without Schwab authorization", () => {
  const none = samples.find((sample) => sample.name === "market-data.none").body;
  const futu = samples.find((sample) => sample.name === "market-data.futu").body;
  assert.equal(none.provider, "none");
  assert.equal(futu.provider, "futu");
  assert.equal(futu.schwabConnected, false);
  assert.equal(futu.overnightEnabled, false);
  const quotes = samples.find((sample) => sample.name === "overview.quotes.futu-empty").body;
  assert.equal(quotes.provider, "futu");
  assert.deepEqual(quotes.items, []);
});

test("rejects unsupported types, enums and module contract versions", () => {
  const module = samples.find((sample) => sample.name === "module.enabled").body;
  assert.equal(shared.moduleSchema.safeParse({ ...module, contractVersion: 2 }).success, false);
  assert.equal(settings.loggingSettingsSchema.safeParse({ level: "trace" }).success, false);
  const futu = samples.find((sample) => sample.name === "futu").body;
  assert.equal(investment.futuSettingsSchema.safeParse({ ...futu, realtime: "LV1" }).success, false);
});
