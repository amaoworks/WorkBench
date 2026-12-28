import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "../../components/ui/Badge";
import { Button, ButtonLink } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { disconnectSchwab, refreshSchwabToken, useRefreshInvestment } from "./queries";
import { SCHWAB_LOGIN_PATH } from "./schwabLogin";
import type { SchwabSettings as Settings } from "./schema";
import { formatDateTime } from "../../shared/format";
import { MaskedInput } from "./MaskedInput";

export type SchwabDraft = { appKey: string; appSecret: string; callbackUrl: string };

export function SchwabAppSection({
  initial,
  value,
  onChange,
  dirty,
  error,
}: {
  initial: Settings;
  value: SchwabDraft;
  onChange: (patch: Partial<SchwabDraft>) => void;
  dirty: boolean;
  error?: string;
}) {
  return (
    <section className="space-y-4" aria-labelledby="schwab-settings-title">
      <h3 id="schwab-settings-title" className="font-medium">
        Charles Schwab
      </h3>
      {error && (
        <Notice tone="danger" title="Schwab 设置未保存">
          {error}
        </Notice>
      )}
      <Field label="App Key">
        <MaskedInput revealLabel="App Key" required={dirty} value={value.appKey} onChange={(event) => onChange({ appKey: event.target.value })} />
      </Field>
      <Field label="App Secret" meta={initial.hasAppSecret ? <Badge tone="info">已保存</Badge> : <Badge tone="neutral">未设置</Badge>}>
        <input
          type="password"
          autoComplete="new-password"
          value={value.appSecret}
          onChange={(event) => onChange({ appSecret: event.target.value })}
          placeholder={initial.hasAppSecret ? "留空保持不变" : undefined}
        />
      </Field>
      <Field label="OAuth 回调地址">
        <input
          type="url"
          required={dirty}
          value={value.callbackUrl}
          onChange={(event) => onChange({ callbackUrl: event.target.value })}
          placeholder="https://workbench.example.com/oauth/schwab"
        />
      </Field>
      {dirty && initial.configured && (
        <Notice tone="warning" title="共享应用变更">
          保存后需重新授权
        </Notice>
      )}
      {initial.callbackUrl && !initial.callbackUrl.startsWith("https://") && (
        <Notice tone="danger" title="回调地址须为 HTTPS" />
      )}
    </section>
  );
}

export function SchwabConnectionSection({ initial, canManageApp }: { initial: Settings; canManageApp: boolean }) {
  const refresh = useRefreshInvestment();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const disconnect = useMutation({
    mutationFn: disconnectSchwab,
    onSuccess: async () => {
      await refresh();
      setConfirmDisconnect(false);
      toast.success("已断开 Schwab");
    },
    onError: (failure) => {
      setConfirmDisconnect(false);
      toast.error(failure.message);
    },
  });
  const token = useMutation({
    mutationFn: refreshSchwabToken,
    onSuccess: async () => {
      await refresh();
      toast.success("访问令牌已刷新");
    },
    onError: async (failure) => {
      await refresh();
      toast.error(failure.message);
    },
  });
  const busy = disconnect.isPending || token.isPending;
  return (
    <section className="space-y-4" aria-labelledby="schwab-connection-title">
      <h3 id="schwab-connection-title" className="font-medium">
        Charles Schwab
      </h3>
      {initial.connected && (
        <Badge tone="info">
          已连接{initial.tokenExpiresAt ? ` · 令牌到期 ${formatDateTime(initial.tokenExpiresAt)}` : ""}
        </Badge>
      )}
      {initial.reauthorizationRequired && (
        <Notice tone="warning" title="Schwab 授权已失效" />
      )}
      {!initial.configured && (
        <Notice
          title="Schwab 应用未配置"
          action={
            canManageApp ? (
              <ButtonLink to="/admin/settings?tab=modules&module=investment" variant="secondary" size="sm">
                后台设置
              </ButtonLink>
            ) : undefined
          }
        >
          {canManageApp ? null : "需管理员配置"}
        </Notice>
      )}
      {!initial.connected && !initial.reauthorizationRequired && initial.configured && (
        <Notice title="未连接 Schwab" />
      )}
      {initial.lastError && !initial.reauthorizationRequired && (
        <Notice tone="danger" title="Schwab 连接异常">
          {initial.lastError}
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={initial.reauthorizationRequired ? "primary" : "secondary"}
          disabled={busy || !initial.configured}
          onClick={() => {
            window.location.href = SCHWAB_LOGIN_PATH;
          }}
        >
          {initial.reauthorizationRequired ? "重新授权" : "登录 Schwab"}
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={busy || !initial.connected} onClick={() => token.mutate()}>
          {token.isPending ? "刷新中…" : "刷新令牌"}
        </Button>
        <Button
          ref={disconnectButton}
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy || !initial.connected}
          onClick={() => setConfirmDisconnect(true)}
        >
          断开
        </Button>
      </div>
      <ConfirmDialog
        open={confirmDisconnect}
        title="断开 Schwab？"
        description="断开后账户与交易将暂停。"
        busy={disconnect.isPending}
        confirmLabel="断开"
        busyLabel="断开中…"
        onCancel={() => setConfirmDisconnect(false)}
        onConfirm={() => disconnect.mutate()}
        onClosed={() => disconnectButton.current?.focus()}
      />
    </section>
  );
}
