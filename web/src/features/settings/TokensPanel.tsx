import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronRight, Copy, KeyRound, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/States";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { api, apiValidated } from "../../shared/api";
import { cn } from "../../shared/cn";
import { formatDateTime, formatRelative } from "../../shared/format";
import {
  SCOPE_LABEL,
  SCOPE_OPTIONS,
  tokenAccessLogSchema,
  tokenCreatedSchema,
  tokensSchema,
  type OpenScope,
  type PersonalToken,
} from "./schema";

const EXPIRY_OPTIONS = [
  { value: "never", label: "永不过期" },
  { value: "30", label: "30 天" },
  { value: "90", label: "90 天" },
  { value: "365", label: "1 年" },
] as const;

export function TokensPanel() {
  const client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<OpenScope[]>(["todo:read", "notifications:write"]);
  const [expiry, setExpiry] = useState("90");
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showLog, setShowLog] = useState(false);

  const tokens = useQuery({
    queryKey: ["settings", "tokens"],
    queryFn: () => apiValidated("/api/settings/tokens", tokensSchema),
  });
  const logs = useQuery({
    queryKey: ["settings", "tokens", "access-log"],
    enabled: showLog,
    queryFn: () => apiValidated("/api/settings/tokens/access-log?limit=30", tokenAccessLogSchema),
  });

  const create = useMutation({
    mutationFn: () => {
      const expiresAt =
        expiry === "never" ? null : new Date(Date.now() + Number(expiry) * 86_400_000).toISOString();
      return apiValidated("/api/settings/tokens", tokenCreatedSchema, {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), scopes: selectedScopes, expiresAt }),
      });
    },
    onSuccess: async (result) => {
      setIssuedToken(result.token);
      setCopied(false);
      setCreating(false);
      setName("");
      await client.invalidateQueries({ queryKey: ["settings", "tokens"] });
      toast.success("令牌已创建");
    },
    onError: (error) => toast.error(error.message),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/settings/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["settings", "tokens"] });
      toast.success("令牌已撤销");
    },
    onError: (error) => toast.error(error.message),
  });

  const deletion = useConfirmDelete<PersonalToken>({
    title: "撤销令牌",
    description: (token) => `确定撤销“${token.name}”吗？`,
    onConfirm: (token) => revoke.mutateAsync(token.id),
    fallbackFocus: () => heading.current,
  });

  function toggleScope(scope: OpenScope) {
    setSelectedScopes((current) =>
      current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope],
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || selectedScopes.length === 0 || create.isPending) return;
    create.mutate();
  }

  async function copyToken() {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken);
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
          访问令牌
        </h3>
        <Button type="button" size="sm" variant="secondary" onClick={() => setCreating((value) => !value)}>
          <Plus size={14} />
          新建令牌
        </Button>
      </div>

      {issuedToken && (
        <div className="rounded-xl border border-[var(--card-border)] bg-[var(--soft)] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <Badge tone="warning">仅显示一次</Badge>
            <div className="flex items-center gap-1">
              <Button type="button" size="sm" variant="secondary" onClick={copyToken}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? "已复制" : "复制"}
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="关闭令牌展示"
                onClick={() => setIssuedToken(null)}
              >
                <X size={15} />
              </Button>
            </div>
          </div>
          <code className="block break-all text-xs text-[var(--heading)]">{issuedToken}</code>
        </div>
      )}

      {creating && (
        <form onSubmit={submit} className="space-y-4 rounded-xl border border-[var(--card-border)] p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="名称">
              <input
                autoFocus
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="如 NAS 通知"
              />
            </Field>
            <Field label="有效期">
              <Select value={expiry} onValueChange={setExpiry} options={EXPIRY_OPTIONS} />
            </Field>
          </div>
          <Field label="权限">
            <div className="chip-row" role="group" aria-label="令牌权限">
              {SCOPE_OPTIONS.map((item) => {
                const active = selectedScopes.includes(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={cn("chip focus-ring", active && "is-active")}
                    aria-pressed={active}
                    onClick={() => toggleScope(item.value)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => setCreating(false)}>
              取消
            </Button>
            <Button size="sm" disabled={create.isPending || !name.trim() || selectedScopes.length === 0}>
              {create.isPending ? "创建中…" : "创建"}
            </Button>
          </div>
        </form>
      )}

      {tokens.isPending ? (
        <Skeleton className="h-20" />
      ) : tokens.isError ? (
        <Notice tone="danger" title="令牌加载失败" action={<Button onClick={() => tokens.refetch()}>重试</Button>}>
          {tokens.error.message}
        </Notice>
      ) : tokens.data.items.length === 0 ? (
        <EmptyState title="暂无访问令牌" />
      ) : (
        <div>
          {tokens.data.items.map((item) => (
            <div key={item.id} className="module-row">
              <div className="flex min-w-0 items-center gap-3">
                <span className="icon-tile" aria-hidden="true">
                  <KeyRound size={16} />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="break-words text-sm font-medium text-[var(--heading)]">{item.name}</span>
                    {item.scopes.map((scope) => (
                      <Badge key={scope} tone="neutral">
                        {SCOPE_LABEL[scope]}
                      </Badge>
                    ))}
                  </div>
                  <div className="mt-1 text-xs text-[var(--muted)]">
                    {[
                      item.lastUsedAt ? `最近使用 ${formatRelative(item.lastUsedAt)}` : "尚未使用",
                      item.expiresAt ? `到期 ${formatDateTime(item.expiresAt, { seconds: false })}` : "永不过期",
                    ].join(" · ")}
                  </div>
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-[var(--muted)] hover:text-[var(--danger)] focus-visible:text-[var(--danger)]"
                aria-label={`撤销 ${item.name}`}
                onClick={(event) => deletion.request(item, event.currentTarget)}
              >
                <Trash2 size={16} />
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="border-t border-[var(--hair)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            className="focus-ring inline-flex items-center gap-1.5 text-sm font-medium text-[var(--heading)]"
            aria-expanded={showLog}
            onClick={() => setShowLog((value) => !value)}
          >
            {showLog ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            调用审计
          </button>
          {showLog && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="刷新调用审计"
              disabled={logs.isFetching}
              onClick={() => logs.refetch()}
            >
              <RefreshCw size={14} />
            </Button>
          )}
        </div>
        {showLog && (
          <div className="mt-3">
            {logs.isPending ? (
              <Skeleton className="h-20" />
            ) : logs.isError ? (
              <Notice tone="danger" title="审计记录加载失败">
                {logs.error.message}
              </Notice>
            ) : logs.data.items.length === 0 ? (
              <EmptyState title="暂无调用记录" />
            ) : (
              <ul className="divide-y divide-[var(--hair)] text-xs">
                {logs.data.items.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge tone={entry.status >= 400 ? "warning" : "info"}>{entry.status}</Badge>
                      <span className="font-mono font-medium text-[var(--heading)]">{entry.method}</span>
                      <span className="break-all font-mono text-[var(--muted)]">{entry.routePattern}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[var(--muted)]">
                      <Badge tone="neutral">{entry.principalKind === "pat" ? "PAT" : "OAuth"}</Badge>
                      <time dateTime={entry.createdAt} title={formatDateTime(entry.createdAt)}>
                        {formatRelative(entry.createdAt)}
                      </time>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog {...deletion.dialogProps} confirmLabel="确认撤销" busyLabel="撤销中…" />
    </div>
  );
}
