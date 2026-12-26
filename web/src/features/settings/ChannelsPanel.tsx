import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check, ChevronDown, ChevronRight, Copy, Link2, MessageSquare, QrCode, RefreshCw, Send, Unlink, X,
} from "lucide-react";
import { toast } from "sonner";
import { encode } from "uqr";
import { api, apiValidated } from "../../shared/api";
import { formatDateTime, formatRelative } from "../../shared/format";
import { savedSchema } from "../../shared/schema";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/States";
import { Switch } from "../../components/ui/Switch";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { useSaveTelegramRecipient, useTelegramRecipient, useTestTelegramRecipient } from "./queries";
import {
  channelBindCodeSchema,
  channelsOverviewSchema,
  notificationDeliveriesSchema,
  telegramTestSchema,
  wechatQRSchema,
  wechatQRStatusSchema,
  type ChannelStatus,
} from "./schema";

type ChannelID = "telegram" | "feishu" | "wechat";

const CHANNEL_NAME: Record<ChannelID | "mobile_push", string> = {
  telegram: "Telegram",
  feishu: "飞书",
  wechat: "微信",
  mobile_push: "移动推送",
};

function statusBadge(id: ChannelID, state: ChannelStatus): { label: string; tone: "info" | "warning" | "neutral" } {
  if (!state.configured) return { label: "未绑定", tone: "neutral" };
  if (id === "wechat") {
    if (!state.enabled) return { label: "已停用", tone: "neutral" };
    return state.pushReady ? { label: "已就绪", tone: "info" } : { label: "待激活", tone: "warning" };
  }
  if (state.verified) return { label: "已绑定", tone: "info" };
  return { label: "仅推送", tone: "neutral" };
}

export function ChannelsPanel() {
  const client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [bindState, setBindState] = useState<{ channel: "telegram" | "feishu"; code: string; expiresAt: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [qrState, setQrState] = useState<{ sessionId: string; qrContent: string } | null>(null);
  const [showDeliveries, setShowDeliveries] = useState(false);

  const overview = useQuery({
    queryKey: ["settings", "channels"],
    queryFn: () => apiValidated("/api/settings/channels", channelsOverviewSchema),
    refetchInterval: 15_000,
  });
  const telegram = useTelegramRecipient();
  const deliveries = useQuery({
    queryKey: ["notifications", "deliveries"],
    enabled: showDeliveries,
    queryFn: () => apiValidated("/api/notifications/deliveries?limit=30", notificationDeliveriesSchema),
  });

  const qrPoll = useQuery({
    queryKey: ["settings", "channels", "wechat", "qr", qrState?.sessionId],
    enabled: Boolean(qrState?.sessionId),
    queryFn: async () => {
      const result = await apiValidated(
        `/api/settings/channels/wechat/qr/${encodeURIComponent(qrState!.sessionId)}`,
        wechatQRStatusSchema,
      );
      if (result.status === "confirmed") {
        setQrState(null);
        toast.success("微信已绑定");
        void client.invalidateQueries({ queryKey: ["settings", "channels"] });
      }
      return result;
    },
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "confirmed" || status === "expired" ? false : 2000;
    },
  });

  const invalidate = async () => {
    await client.invalidateQueries({ queryKey: ["settings", "channels"] });
    await client.invalidateQueries({ queryKey: ["settings", "telegram"] });
  };

  const toggleTelegram = useSaveTelegramRecipient();
  const testTelegram = useTestTelegramRecipient();

  const toggleChannel = useMutation({
    mutationFn: ({ channel, enabled }: { channel: "feishu" | "wechat"; enabled: boolean }) =>
      apiValidated(channel === "feishu" ? "/api/settings/feishu/recipient" : "/api/settings/channels/wechat", savedSchema, {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: async () => {
      await invalidate();
      toast.success("接收设置已保存");
    },
    onError: (error) => toast.error(error.message),
  });

  const testChannel = useMutation({
    mutationFn: (channel: "feishu" | "wechat") =>
      apiValidated(
        channel === "feishu" ? "/api/settings/feishu/recipient/test" : "/api/settings/channels/wechat/test",
        telegramTestSchema,
        { method: "POST", body: "{}" },
      ),
    onSuccess: async () => {
      toast.success("测试消息已发送");
      await client.invalidateQueries({ queryKey: ["notifications", "deliveries"] });
    },
    onError: (error) => toast.error(error.message),
  });

  const issueCode = useMutation({
    mutationFn: (channel: "telegram" | "feishu") =>
      apiValidated(`/api/settings/channels/${channel}/bind-code`, channelBindCodeSchema, { method: "POST", body: "{}" }),
    onSuccess: (result, channel) => {
      setBindState({ channel, ...result });
      setCopiedCode(false);
    },
    onError: (error) => toast.error(error.message),
  });

  const startWechatQR = useMutation({
    mutationFn: () => apiValidated("/api/settings/channels/wechat/qr", wechatQRSchema, { method: "POST", body: "{}" }),
    onSuccess: (result) => setQrState(result),
    onError: (error) => toast.error(error.message),
  });

  const unbind = useMutation({
    mutationFn: (channel: ChannelID) => api(`/api/settings/channels/${channel}`, { method: "DELETE" }),
    onSuccess: async (_data, channel) => {
      if (bindState?.channel === channel) setBindState(null);
      if (channel === "wechat") setQrState(null);
      await invalidate();
      toast.success("已解除绑定");
    },
    onError: (error) => toast.error(error.message),
  });

  const unbindConfirm = useConfirmDelete<ChannelID>({
    title: "解除渠道绑定",
    description: (channel) => `确定解除 ${CHANNEL_NAME[channel]} 绑定吗？`,
    onConfirm: (channel) => unbind.mutateAsync(channel),
    fallbackFocus: () => heading.current,
  });

  async function copyBindCommand() {
    if (!bindState) return;
    try {
      await navigator.clipboard.writeText(`/bind ${bindState.code}`);
      setCopiedCode(true);
      toast.success("已复制");
    } catch {
      toast.error("复制失败");
    }
  }

  if (overview.isPending) return <Skeleton className="h-48" />;
  if (overview.isError) {
    return (
      <Notice tone="danger" title="通知渠道加载失败" action={<Button onClick={() => overview.refetch()}>重试</Button>}>
        {overview.error.message}
      </Notice>
    );
  }

  const data = overview.data;
  const tgError = telegram.data?.status.lastError ?? "";

  return (
    <div className="studio-form space-y-4">
      <h3 ref={heading} tabIndex={-1} className="sr-only">
        通知渠道
      </h3>

      {bindState && (
        <div className="rounded-xl border border-[var(--card-border)] bg-[var(--soft)] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge tone="info">{CHANNEL_NAME[bindState.channel]}</Badge>
              <span className="text-xs text-[var(--muted)]">
                有效至 {formatDateTime(bindState.expiresAt, { seconds: false })}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button type="button" size="sm" variant="secondary" onClick={copyBindCommand}>
                {copiedCode ? <Check size={14} /> : <Copy size={14} />}
                {copiedCode ? "已复制" : "复制"}
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="关闭绑定码"
                onClick={() => setBindState(null)}
              >
                <X size={15} />
              </Button>
            </div>
          </div>
          <code className="block break-all text-xs text-[var(--heading)]">/bind {bindState.code}</code>
        </div>
      )}

      {qrState && (
        <div className="rounded-xl border border-[var(--card-border)] bg-[var(--soft)] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge tone="info">微信 ClawBot</Badge>
              <Badge tone={qrPoll.data?.status === "expired" ? "warning" : "neutral"}>
                {qrPoll.data?.status === "scaned"
                  ? "已扫码"
                  : qrPoll.data?.status === "expired"
                    ? "已过期"
                    : "等待扫码"}
              </Badge>
            </div>
            <div className="flex items-center gap-1">
              {qrPoll.data?.status === "expired" && (
                <Button type="button" size="sm" variant="secondary" disabled={startWechatQR.isPending} onClick={() => startWechatQR.mutate()}>
                  刷新
                </Button>
              )}
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="关闭二维码"
                onClick={() => setQrState(null)}
              >
                <X size={15} />
              </Button>
            </div>
          </div>
          <div className="flex justify-center">
            <QRCodeView value={qrState.qrContent} />
          </div>
        </div>
      )}

      <div>
        {(["telegram", "feishu", "wechat"] as const).map((id) => {
          const state = data[id];
          const badge = statusBadge(id, state);
          const busy =
            toggleChannel.isPending ||
            toggleTelegram.isPending ||
            testChannel.isPending ||
            testTelegram.isPending ||
            issueCode.isPending ||
            startWechatQR.isPending;

          return (
            <div key={id} className="module-row">
              <div className="flex min-w-0 items-center gap-3">
                <span className="icon-tile" aria-hidden="true">
                  {id === "wechat" ? <QrCode size={16} /> : <MessageSquare size={16} />}
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-[var(--heading)]">{CHANNEL_NAME[id]}</span>
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                    {id === "telegram" && telegram.data?.chatId && (
                      <code className="text-xs text-[var(--muted)]">{telegram.data.chatId}</code>
                    )}
                  </div>
                  {id === "wechat" && state.configured && state.enabled && !state.pushReady && (
                    <div className="mt-1 text-xs text-[var(--muted)]">向机器人发送任意消息后启用推送</div>
                  )}
                  {id === "telegram" && tgError && (
                    <div className="mt-1 text-xs text-[var(--danger)]">{tgError}</div>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {state.configured && (
                  <Switch
                    label={`接收 ${CHANNEL_NAME[id]} 提醒`}
                    checked={state.enabled}
                    disabled={busy}
                    onChange={(enabled) => {
                      if (id === "telegram") {
                        toggleTelegram.mutate(
                          { enabled },
                          {
                            onSuccess: () => {
                              void invalidate();
                              toast.success("接收设置已保存");
                            },
                            onError: (error) => toast.error(error.message),
                          },
                        );
                      } else {
                        toggleChannel.mutate({ channel: id, enabled });
                      }
                    }}
                  />
                )}
                {state.pushReady && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`测试 ${CHANNEL_NAME[id]}`}
                    onClick={() => {
                      if (id === "telegram") {
                        testTelegram.mutate(undefined, {
                          onSuccess: () => {
                            toast.success("测试消息已发送");
                            void client.invalidateQueries({ queryKey: ["notifications", "deliveries"] });
                          },
                          onError: (error) => toast.error(error.message),
                        });
                      } else {
                        testChannel.mutate(id);
                      }
                    }}
                  >
                    <Send size={15} />
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    if (id === "wechat") startWechatQR.mutate();
                    else issueCode.mutate(id);
                  }}
                >
                  {id === "wechat" ? (
                    <>
                      <QrCode size={14} />
                      {state.configured ? "重新扫码" : "扫码绑定"}
                    </>
                  ) : (
                    <>
                      <Link2 size={14} />
                      {state.verified ? "重新绑定" : "绑定"}
                    </>
                  )}
                </Button>
                {state.configured && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="text-[var(--muted)] hover:text-[var(--danger)] focus-visible:text-[var(--danger)]"
                    aria-label={`解除 ${CHANNEL_NAME[id]} 绑定`}
                    onClick={(event) => unbindConfirm.request(id, event.currentTarget)}
                  >
                    <Unlink size={15} />
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-t border-[var(--hair)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            className="focus-ring inline-flex items-center gap-1.5 text-sm font-medium text-[var(--heading)]"
            aria-expanded={showDeliveries}
            onClick={() => setShowDeliveries((value) => !value)}
          >
            {showDeliveries ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            投递记录
          </button>
          {showDeliveries && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="刷新投递记录"
              disabled={deliveries.isFetching}
              onClick={() => deliveries.refetch()}
            >
              <RefreshCw size={14} />
            </Button>
          )}
        </div>
        {showDeliveries && (
          <div className="mt-3">
            {deliveries.isPending ? (
              <Skeleton className="h-20" />
            ) : deliveries.isError ? (
              <Notice tone="danger" title="投递记录加载失败">
                {deliveries.error.message}
              </Notice>
            ) : deliveries.data.items.length === 0 ? (
              <EmptyState title="暂无投递记录" />
            ) : (
              <ul className="divide-y divide-[var(--hair)] text-xs">
                {deliveries.data.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge tone={item.status === "delivered" ? "info" : "warning"}>
                        {item.status === "delivered" ? "已送达" : item.status === "failed" ? "失败" : "未送达"}
                      </Badge>
                      <Badge tone="neutral">{CHANNEL_NAME[item.channel]}</Badge>
                      {item.error && <span className="break-words text-[var(--muted)]">{item.error}</span>}
                    </div>
                    <time
                      className="text-[var(--muted)]"
                      dateTime={item.attemptedAt}
                      title={formatDateTime(item.attemptedAt)}
                    >
                      {formatRelative(item.attemptedAt)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog {...unbindConfirm.dialogProps} confirmLabel="确认解绑" busyLabel="解绑中…" />
    </div>
  );
}

function QRCodeView({ value }: { value: string }) {
  const isImage = value.startsWith("data:image/");
  const path = useMemo(() => {
    if (isImage) return null;
    const qr = encode(value);
    const cells: string[] = [];
    for (let y = 0; y < qr.size; y += 1) {
      for (let x = 0; x < qr.size; x += 1) {
        if (qr.data[y]?.[x]) cells.push(`M${x + 2} ${y + 2}h1v1h-1z`);
      }
    }
    return { size: qr.size + 4, d: cells.join("") };
  }, [isImage, value]);

  if (isImage) {
    return <img src={value} alt="微信绑定二维码" width={180} height={180} className="rounded-lg bg-white p-1" />;
  }
  if (!path) return null;
  return (
    <svg
      role="img"
      aria-label="微信绑定二维码"
      width={180}
      height={180}
      viewBox={`0 0 ${path.size} ${path.size}`}
      className="rounded-lg bg-white p-1"
    >
      <rect width={path.size} height={path.size} fill="#ffffff" />
      <path d={path.d} fill="#000000" />
    </svg>
  );
}
