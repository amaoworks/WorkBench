import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Radio, Save } from "lucide-react";
import { toast } from "sonner";
import { apiValidated } from "../../shared/api";
import { useIsAdmin } from "../../shared/auth";
import { savedSchema } from "../../shared/schema";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/States";
import { Switch } from "../../components/ui/Switch";
import {
  feishuAdminSchema,
  feishuMappingSchema,
  telegramTestSchema,
  type FeishuAdmin,
  type FeishuMapping,
} from "./schema";

const DOMAIN_OPTIONS = [
  { value: "https://open.feishu.cn", label: "飞书中国 (open.feishu.cn)" },
  { value: "https://open.larksuite.com", label: "Lark (open.larksuite.com)" },
] as const;

export function FeishuPanel() {
  const isAdmin = useIsAdmin();
  const settings = useQuery({
    queryKey: ["settings", "feishu", "admin"],
    enabled: isAdmin,
    queryFn: () => apiValidated("/api/settings/feishu", feishuAdminSchema),
    refetchInterval: 30_000,
  });
  if (!isAdmin) return null;
  if (settings.isPending) return <Skeleton className="h-40" />;
  if (settings.isError) return <Notice tone="danger" title="飞书服务加载失败">{settings.error.message}</Notice>;
  return <FeishuAdminForm key={`${settings.data.enabled}:${settings.data.appId}:${settings.data.domain}:${settings.data.hasAppSecret}`} value={settings.data} />;
}

function FeishuAdminForm({ value }: { value: FeishuAdmin }) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(value.enabled);
  const [domain, setDomain] = useState(value.domain || "https://open.feishu.cn");
  const [appId, setAppId] = useState(value.appId);
  const [appSecret, setAppSecret] = useState("");
  const [clearAppSecret, setClearAppSecret] = useState(false);

  const payload = () => ({ enabled, domain, appId: appId.trim(), appSecret, clearAppSecret });
  const save = useMutation({
    mutationFn: () => apiValidated("/api/settings/feishu", savedSchema, { method: "PUT", body: JSON.stringify(payload()) }),
    onSuccess: async () => {
      setAppSecret("");
      setClearAppSecret(false);
      toast.success("飞书服务已保存");
      await client.invalidateQueries({ queryKey: ["settings", "feishu"] });
      await client.invalidateQueries({ queryKey: ["settings", "channels"] });
    },
    onError: (error) => toast.error(error.message),
  });
  const test = useMutation({
    mutationFn: () => apiValidated("/api/settings/feishu/test", telegramTestSchema, { method: "POST", body: JSON.stringify(payload()) }),
    onSuccess: () => toast.success("飞书认证通过"),
    onError: (error) => toast.error(error.message),
  });

  const busy = save.isPending || test.isPending;
  const dirty = enabled !== value.enabled || domain !== value.domain || appId !== value.appId || appSecret !== "" || clearAppSecret;
  const hasSecret = (value.hasAppSecret && !clearAppSecret) || appSecret.trim() !== "";

  return (
    <form className="studio-form" onSubmit={(event) => { event.preventDefault(); if (!busy) save.mutate(); }}>
      <div className="control-heading"><h3>飞书服务</h3><Badge>全部用户</Badge></div>
      <fieldset className="form-fields" disabled={busy}>
        <div className="settings-line">
          <span>启用飞书服务</span>
          <Switch label="启用飞书服务" checked={enabled} onChange={setEnabled} />
        </div>
        <Field label="服务区域">
          <Select value={domain} onValueChange={setDomain} options={DOMAIN_OPTIONS} />
        </Field>
        <Field label="App ID">
          <input value={appId} maxLength={128} onChange={(event) => setAppId(event.target.value)} placeholder="cli_..." />
        </Field>
        <Field label="App Secret" meta={<Badge tone="info">{value.hasAppSecret && !clearAppSecret ? "已保存" : "未设置"}</Badge>}>
          <input
            type="password"
            autoComplete="new-password"
            value={appSecret}
            maxLength={512}
            onChange={(event) => { setAppSecret(event.target.value); setClearAppSecret(false); }}
            placeholder={value.hasAppSecret && !clearAppSecret ? "留空保持不变" : "输入 App Secret"}
          />
        </Field>
        {value.hasAppSecret && (
          <div className="settings-line">
            <span>清除密钥并停用</span>
            <Switch label="清除密钥并停用" checked={clearAppSecret} onChange={(checked) => {
              setClearAppSecret(checked);
              if (checked) { setAppSecret(""); setEnabled(false); }
            }} />
          </div>
        )}
      </fieldset>
      <div className="form-actions">
        <Button type="button" variant="secondary" disabled={busy || !appId.trim() || !hasSecret} onClick={() => test.mutate()}>
          <Radio size={15} />{test.isPending ? "测试中…" : "测试连接"}
        </Button>
        <Button disabled={busy || !dirty}><Save size={15} />{save.isPending ? "保存中…" : "保存"}</Button>
      </div>
    </form>
  );
}

export function FeishuRecipientMapping({ userId }: { userId: string }) {
  const query = useQuery({
    queryKey: ["settings", "feishu", "recipients", userId],
    queryFn: () => apiValidated(`/api/settings/feishu/recipients/${encodeURIComponent(userId)}`, feishuMappingSchema),
  });
  if (query.isPending) return <Skeleton className="h-32" />;
  if (query.isError) return <Notice tone="danger" title="飞书接收目标加载失败">{query.error.message}</Notice>;
  return <FeishuMappingForm key={`${query.data.enabled}:${query.data.openId}:${query.data.configured}`} value={query.data} userId={userId} />;
}

function FeishuMappingForm({ value, userId }: { value: FeishuMapping; userId: string }) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(value.enabled);
  const [openId, setOpenId] = useState(value.openId);
  const save = useMutation({
    mutationFn: () => apiValidated(`/api/settings/feishu/recipients/${encodeURIComponent(userId)}`, savedSchema, {
      method: "PUT",
      body: JSON.stringify({ enabled, openId: openId.trim() }),
    }),
    onSuccess: async () => {
      toast.success("飞书接收目标已保存");
      await client.invalidateQueries({ queryKey: ["settings", "feishu"] });
      await client.invalidateQueries({ queryKey: ["settings", "channels"] });
    },
    onError: (error) => toast.error(error.message),
  });
  const dirty = enabled !== value.enabled || openId !== value.openId;
  return (
    <form className="studio-form space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <div className="control-heading"><h3>飞书接收目标</h3></div>
      <fieldset className="form-fields" disabled={save.isPending}>
        <Field label="Open ID">
          <input value={openId} maxLength={128} onChange={(event) => setOpenId(event.target.value)} placeholder="ou_..." />
        </Field>
        <div className="settings-line">
          <span>接收提醒</span>
          <Switch label="接收飞书提醒" checked={enabled} onChange={setEnabled} />
        </div>
      </fieldset>
      <div className="form-actions">
        <Button disabled={save.isPending || !dirty}>{save.isPending ? "保存中…" : "保存"}</Button>
      </div>
    </form>
  );
}
