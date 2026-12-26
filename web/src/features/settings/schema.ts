import { z } from "zod";

export const appearanceSchema = z.object({
  theme: z.enum(["light", "dark", "system"]),
  motion: z.enum(["full", "reduced"]),
  palette: z.enum(["default", "claude"]).default("default"),
});
export const aiApiSchema = z.enum(["openai-responses", "openai-completions", "anthropic-messages", "google-generative-ai"]);
export type AIAPI = z.infer<typeof aiApiSchema>;
export const aiModelIdSchema = z.string().trim().min(1).max(200);
export const aiModelsSchema = z.object({ models: z.array(aiModelIdSchema) });
export const aiSettingsSchema = z.object({
  api: aiApiSchema.default("openai-responses"),
  enabled: z.boolean(), model: z.string(), models: z.array(aiModelIdSchema).max(50), baseUrl: z.string(), hasApiKey: z.boolean(),
});
const aiUsageTotalsShape = {
  requests: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().optional(),
};
export const aiUsageTotalsSchema = z.object(aiUsageTotalsShape);
export const aiUsageModelSchema = z.object({ api: aiApiSchema, model: z.string(), ...aiUsageTotalsShape });
export const aiUsageFeatureSchema = z.object({ feature: z.string(), ...aiUsageTotalsShape });
export const aiUsageSchema = z.object({
  days: z.number().int().positive(),
  totals: aiUsageTotalsSchema,
  byModel: z.array(aiUsageModelSchema),
  byFeature: z.array(aiUsageFeatureSchema),
});
export type AIUsageSummary = z.infer<typeof aiUsageSchema>;
export const loggingSettingsSchema = z.object({ level: z.enum(["debug", "info", "warn", "error"]) });
export const settingsSchema = z.object({
  ai: aiSettingsSchema.optional(), appearance: appearanceSchema, logging: loggingSettingsSchema.optional(),
  deployment: z.object({ listenAddress: z.string(), dataPath: z.string(), databaseDriver: z.enum(["sqlite", "postgres"]), backupSupported: z.boolean(), authMode: z.enum(["local", "password", "oidc"]), publicUrl: z.string(), allowedHosts: z.array(z.string()).nullable() }).optional()
});
export const aiTestSchema = z.object({ latencyMs: z.number() });
export const telegramSettingsSchema = z.object({
  enabled: z.boolean(), chatId: z.string(), hasBotToken: z.boolean(), failedDeliveries: z.number().int(),
  status: z.object({ lastAttemptAt: z.string().nullable(), lastSuccessAt: z.string().nullable(), lastError: z.string() })
});
export const telegramRecipientSchema = z.object({
  enabled: z.boolean(), chatId: z.string(), configured: z.boolean(), hasBotToken: z.boolean(),
  status: z.object({ lastAttemptAt: z.string().nullable(), lastSuccessAt: z.string().nullable(), lastError: z.string() }),
});
export type TelegramRecipient = z.infer<typeof telegramRecipientSchema>;
export const telegramTestSchema = z.object({ ok: z.boolean() });
export type TelegramSettings = z.infer<typeof telegramSettingsSchema>;
export const channelStatusSchema = z.object({
  enabled: z.boolean(),
  configured: z.boolean(),
  verified: z.boolean(),
  pushReady: z.boolean(),
});
export const channelsOverviewSchema = z.object({
  telegram: channelStatusSchema,
  feishu: channelStatusSchema,
  wechat: channelStatusSchema,
});
export const channelBindCodeSchema = z.object({
  code: z.string().min(1),
  expiresAt: z.iso.datetime({ offset: true }),
});
export const feishuAdminSchema = z.object({
  enabled: z.boolean(),
  appId: z.string(),
  domain: z.string(),
  hasAppSecret: z.boolean(),
});
export const feishuMappingSchema = channelStatusSchema.extend({ openId: z.string() });
export const wechatQRSchema = z.object({ sessionId: z.string().min(1), qrContent: z.string().min(1) });
export const wechatQRStatusSchema = z.object({ status: z.enum(["wait", "scaned", "confirmed", "expired"]) });
export const notificationDeliverySchema = z.object({
  id: z.string().min(1),
  notificationId: z.string().min(1),
  channel: z.enum(["telegram", "feishu", "wechat", "mobile_push"]),
  status: z.enum(["delivered", "failed", "permanent_failure"]),
  error: z.string(),
  attemptedAt: z.iso.datetime({ offset: true }),
  deliveredAt: z.iso.datetime({ offset: true }).nullable(),
});
export const notificationDeliveriesSchema = z.object({
  items: z.array(notificationDeliverySchema),
  nextCursor: z.string().optional(),
});
export type ChannelStatus = z.infer<typeof channelStatusSchema>;
export type ChannelsOverview = z.infer<typeof channelsOverviewSchema>;
export type FeishuAdmin = z.infer<typeof feishuAdminSchema>;
export type FeishuMapping = z.infer<typeof feishuMappingSchema>;
export type NotificationDelivery = z.infer<typeof notificationDeliverySchema>;
export const backupSchema = z.object({ file: z.string() });
export const managedUserSchema = z.object({
  id: z.string().min(1), username: z.string().min(1), displayName: z.string(),
  role: z.enum(["admin", "user"]), status: z.enum(["active", "disabled"]),
  mustChangePassword: z.boolean(), createdAt: z.iso.datetime({ offset: true }), updatedAt: z.iso.datetime({ offset: true }),
});
export const managedUsersSchema = z.object({ items: z.array(managedUserSchema) });
export const createdUserSchema = z.object({ user: managedUserSchema, initialPassword: z.string().min(1) });
export const updatedUserSchema = z.object({ user: managedUserSchema });
export const resetUserPasswordSchema = z.object({ initialPassword: z.string().min(1) });
export type ManagedUser = z.infer<typeof managedUserSchema>;
const sessionTimestampSchema = z.iso.datetime({ offset: true });
export const deviceSessionSchema = z.object({
  id: z.string().min(1),
  deviceName: z.string().min(1),
  platform: z.enum(["web", "ios", "android", "other"]),
  createdAt: sessionTimestampSchema,
  lastSeenAt: sessionTimestampSchema,
  expiresAt: sessionTimestampSchema,
  current: z.boolean(),
});
export const deviceSessionsSchema = z.object({ items: z.array(deviceSessionSchema) });
export const revokedSessionSchema = z.object({ revoked: z.literal(true) });
export const logoutAllSchema = z.object({ reauthenticate: z.literal(true) });
export const openScopeSchema = z.enum([
  "todo:read",
  "todo:write",
  "notifications:read",
  "notifications:write",
  "news:read",
  "investment:read",
]);
export type OpenScope = z.infer<typeof openScopeSchema>;
export const SCOPE_OPTIONS: readonly { value: OpenScope; label: string }[] = [
  { value: "todo:read", label: "读取待办" },
  { value: "todo:write", label: "修改待办" },
  { value: "notifications:read", label: "读取通知" },
  { value: "notifications:write", label: "推送通知" },
  { value: "news:read", label: "读取资讯" },
  { value: "investment:read", label: "读取投资" },
];
export const SCOPE_LABEL: Record<OpenScope, string> = Object.fromEntries(
  SCOPE_OPTIONS.map((item) => [item.value, item.label]),
) as Record<OpenScope, string>;
export const personalTokenSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scopes: z.array(openScopeSchema),
  createdAt: sessionTimestampSchema,
  expiresAt: sessionTimestampSchema.nullable(),
  lastUsedAt: sessionTimestampSchema.nullable(),
});
export const tokensSchema = z.object({ items: z.array(personalTokenSchema) });
export const tokenCreatedSchema = z.object({ id: z.string().min(1), token: z.string().min(1) });
export const tokenAccessLogItemSchema = z.object({
  id: z.string().min(1),
  method: z.string().min(1),
  routePattern: z.string().min(1),
  scope: z.string(),
  principalKind: z.enum(["pat", "oauth"]),
  tokenId: z.string(),
  clientId: z.string(),
  status: z.number().int(),
  createdAt: sessionTimestampSchema,
});
export const tokenAccessLogSchema = z.object({
  items: z.array(tokenAccessLogItemSchema),
  nextCursor: z.string().optional(),
});
export const webhookSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().min(1),
  enabled: z.boolean(),
  topics: z.array(z.string().min(1)),
  createdAt: sessionTimestampSchema,
  lastDeliveredAt: sessionTimestampSchema.nullable(),
  lastStatus: z.number().int(),
  lastError: z.string(),
});
export const webhooksSchema = z.object({ items: z.array(webhookSchema) });
export const webhookCreatedSchema = z.object({ id: z.string().min(1), secret: z.string().min(1) });
export const webhookTestSchema = z.object({ ok: z.boolean(), status: z.number().int(), error: z.string() });
export const oauthGrantSchema = z.object({
  id: z.string().min(1),
  clientId: z.string().min(1),
  clientName: z.string().min(1),
  resource: z.string().min(1),
  scopes: z.array(openScopeSchema),
  createdAt: sessionTimestampSchema,
  expiresAt: sessionTimestampSchema,
  lastUsedAt: sessionTimestampSchema.nullable(),
});
export const oauthGrantsSchema = z.object({ items: z.array(oauthGrantSchema) });
export const oauthAuthorizePreviewSchema = z.object({
  requestId: z.string().min(1),
  clientId: z.string().min(1),
  clientName: z.string().min(1),
  redirectUri: z.string().min(1),
  resource: z.string().min(1),
  scopes: z.array(openScopeSchema),
  expiresAt: sessionTimestampSchema,
});
export const oauthAuthorizeDecisionSchema = z.object({ redirectUrl: z.string().min(1) });
export type PersonalToken = z.infer<typeof personalTokenSchema>;
export type TokenAccessLogItem = z.infer<typeof tokenAccessLogItemSchema>;
export type WebhookItem = z.infer<typeof webhookSchema>;
export type OAuthGrant = z.infer<typeof oauthGrantSchema>;
export type OAuthAuthorizePreview = z.infer<typeof oauthAuthorizePreviewSchema>;
export type DeviceSession = z.infer<typeof deviceSessionSchema>;
export type Appearance = z.infer<typeof appearanceSchema>;
export type AISettings = z.infer<typeof aiSettingsSchema>;
export type LoggingSettings = z.infer<typeof loggingSettingsSchema>;
export type Settings = z.infer<typeof settingsSchema>;
