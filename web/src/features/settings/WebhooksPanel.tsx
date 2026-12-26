import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Pencil, Plus, RotateCw, Send, Trash2, Webhook, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/States";
import { Switch } from "../../components/ui/Switch";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { api, apiValidated } from "../../shared/api";
import { cn } from "../../shared/cn";
import { formatRelative } from "../../shared/format";
import {
  webhookCreatedSchema,
  webhooksSchema,
  webhookTestSchema,
  type WebhookItem,
} from "./schema";

const TOPIC_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "todo.task.created", label: "待办创建" },
  { value: "todo.task.updated", label: "待办更新" },
  { value: "todo.task.completed", label: "待办完成" },
  { value: "todo.task.deleted", label: "待办删除" },
  { value: "core.notification.created", label: "通知创建" },
  { value: "core.notification.updated", label: "通知更新" },
  { value: "core.notification.archived", label: "通知归档" },
  { value: "news.articles.ingested", label: "资讯抓取" },
  { value: "news.article.changed", label: "资讯变更" },
  { value: "news.article.analyzed", label: "资讯分析" },
  { value: "news.digest.created", label: "简报生成" },
];

const TOPIC_LABEL = new Map<string, string>(TOPIC_OPTIONS.map((item) => [item.value, item.label]));

type WebhookDraft = {
  id?: string;
  name: string;
  url: string;
  enabled: boolean;
  topics: string[];
};

const emptyDraft = (): WebhookDraft => ({
  name: "",
  url: "",
  enabled: true,
  topics: ["todo.task.completed", "core.notification.created"],
});

export function WebhooksPanel() {
  const client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState<WebhookDraft | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const hooks = useQuery({
    queryKey: ["settings", "webhooks"],
    queryFn: () => apiValidated("/api/settings/webhooks", webhooksSchema),
  });

  const save = useMutation({
    mutationFn: async (value: WebhookDraft) => {
      const payload = JSON.stringify({
        name: value.name.trim(),
        url: value.url.trim(),
        enabled: value.enabled,
        topics: value.topics,
      });
      if (value.id) {
        await api(`/api/settings/webhooks/${encodeURIComponent(value.id)}`, { method: "PUT", body: payload });
        return null;
      }
      return apiValidated("/api/settings/webhooks", webhookCreatedSchema, { method: "POST", body: payload });
    },
    onSuccess: async (created) => {
      setDraft(null);
      if (created) {
        setSecret(created.secret);
        setCopied(false);
      }
      await client.invalidateQueries({ queryKey: ["settings", "webhooks"] });
      toast.success(created ? "Webhook 已创建" : "Webhook 已保存");
    },
    onError: (error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/settings/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["settings", "webhooks"] });
      toast.success("Webhook 已删除");
    },
    onError: (error) => toast.error(error.message),
  });

  const rotate = useMutation({
    mutationFn: (id: string) =>
      apiValidated(`/api/settings/webhooks/${encodeURIComponent(id)}/rotate-secret`, webhookCreatedSchema, {
        method: "POST",
        body: "{}",
      }),
    onSuccess: (result) => {
      setSecret(result.secret);
      setCopied(false);
      toast.success("密钥已轮换");
    },
    onError: (error) => toast.error(error.message),
  });

  const test = useMutation({
    mutationFn: (id: string) =>
      apiValidated(`/api/settings/webhooks/${encodeURIComponent(id)}/test`, webhookTestSchema, {
        method: "POST",
        body: "{}",
      }),
    onSuccess: (result) => {
      if (result.ok) toast.success(`HTTP ${result.status}`);
      else toast.error(result.error || `HTTP ${result.status}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const deletion = useConfirmDelete<WebhookItem>({
    title: "删除 Webhook",
    description: (item) => `确定删除“${item.name}”吗？`,
    onConfirm: (item) => remove.mutateAsync(item.id),
    fallbackFocus: () => heading.current,
  });

  const rotation = useConfirmDelete<WebhookItem>({
    title: "轮换签名密钥",
    description: (item) => `“${item.name}”的旧密钥将立即失效。`,
    onConfirm: async (item) => {
      await rotate.mutateAsync(item.id);
    },
    fallbackFocus: () => heading.current,
  });

  function toggleTopic(topic: string) {
    setDraft((current) => {
      if (!current) return current;
      const next = current.topics.includes(topic)
        ? current.topics.filter((item) => item !== topic)
        : [...current.topics, topic];
      return { ...current, topics: next };
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || !draft.name.trim() || !draft.url.trim() || draft.topics.length === 0 || save.isPending) return;
    save.mutate(draft);
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      toast.success("已复制");
    } catch {
      toast.error("复制失败");
    }
  }

  return (
    <div className="studio-form space-y-4">
      <div className="control-heading">
        <h3 ref={heading} tabIndex={-1}>
          Webhook
        </h3>
        <Button type="button" size="sm" variant="secondary" onClick={() => setDraft((cur) => (cur ? null : emptyDraft()))}>
          <Plus size={14} />
          添加
        </Button>
      </div>

      {secret && (
        <div className="rounded-xl border border-[var(--card-border)] bg-[var(--soft)] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <Badge tone="warning">签名密钥 · 仅显示一次</Badge>
            <div className="flex items-center gap-1">
              <Button type="button" size="sm" variant="secondary" onClick={copySecret}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? "已复制" : "复制"}
              </Button>
              <Button type="button" size="icon" variant="ghost" aria-label="关闭密钥展示" onClick={() => setSecret(null)}>
                <X size={15} />
              </Button>
            </div>
          </div>
          <code className="block break-all text-xs text-[var(--heading)]">{secret}</code>
        </div>
      )}

      {draft && (
        <form onSubmit={submit} className="space-y-4 rounded-xl border border-[var(--card-border)] p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="名称">
              <input
                autoFocus
                required
                maxLength={120}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="如 Home Assistant"
              />
            </Field>
            <Field label="回调地址">
              <input
                type="url"
                required
                value={draft.url}
                onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                placeholder="https://example.com/webhook"
              />
            </Field>
          </div>
          <label className="inline-switch">
            <Switch
              label="启用 Webhook"
              checked={draft.enabled}
              onChange={(enabled) => setDraft({ ...draft, enabled })}
            />
            <span aria-hidden="true">启用</span>
          </label>
          <Field label="订阅事件">
            <div className="chip-row" role="group" aria-label="订阅事件">
              {TOPIC_OPTIONS.map((item) => {
                const active = draft.topics.includes(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={cn("chip focus-ring", active && "is-active")}
                    aria-pressed={active}
                    onClick={() => toggleTopic(item.value)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button size="sm" disabled={save.isPending || !draft.name.trim() || !draft.url.trim() || draft.topics.length === 0}>
              {save.isPending ? "保存中…" : "保存"}
            </Button>
          </div>
        </form>
      )}

      {hooks.isPending ? (
        <Skeleton className="h-20" />
      ) : hooks.isError ? (
        <Notice tone="danger" title="Webhook 加载失败" action={<Button onClick={() => hooks.refetch()}>重试</Button>}>
          {hooks.error.message}
        </Notice>
      ) : hooks.data.items.length === 0 ? (
        <EmptyState title="暂无 Webhook" />
      ) : (
        <div>
          {hooks.data.items.map((item) => (
            <div key={item.id} className="module-row">
              <div className="flex min-w-0 items-center gap-3">
                <span className="icon-tile" aria-hidden="true">
                  <Webhook size={16} />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="break-words text-sm font-medium text-[var(--heading)]">{item.name}</span>
                    <Badge tone={item.enabled ? "info" : "neutral"}>{item.enabled ? "已启用" : "已停用"}</Badge>
                    {item.lastError ? (
                      <Badge tone="warning">{item.lastError}</Badge>
                    ) : (
                      item.lastStatus > 0 && <Badge tone="neutral">HTTP {item.lastStatus}</Badge>
                    )}
                  </div>
                  <div className="mt-1 truncate text-xs text-[var(--muted)]">{item.url}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-[var(--muted)]">
                    {item.topics.map((topic) => (
                      <Badge key={topic} tone="neutral">
                        {TOPIC_LABEL.get(topic) ?? topic}
                      </Badge>
                    ))}
                    {item.lastDeliveredAt && <span>· {formatRelative(item.lastDeliveredAt)}</span>}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={test.isPending}
                  aria-label={`测试 ${item.name}`}
                  onClick={() => test.mutate(item.id)}
                >
                  <Send size={15} />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={rotate.isPending}
                  aria-label={`轮换密钥 ${item.name}`}
                  onClick={(event) => rotation.request(item, event.currentTarget)}
                >
                  <RotateCw size={15} />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`编辑 ${item.name}`}
                  onClick={() =>
                    setDraft({ id: item.id, name: item.name, url: item.url, enabled: item.enabled, topics: item.topics })
                  }
                >
                  <Pencil size={15} />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="text-[var(--muted)] hover:text-[var(--danger)] focus-visible:text-[var(--danger)]"
                  aria-label={`删除 ${item.name}`}
                  onClick={(event) => deletion.request(item, event.currentTarget)}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog {...deletion.dialogProps} />
      <ConfirmDialog {...rotation.dialogProps} confirmLabel="确认轮换" busyLabel="轮换中…" />
    </div>
  );
}
