import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/States";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { api, apiValidated } from "../../shared/api";
import { formatDateTime, formatRelative } from "../../shared/format";
import { oauthGrantsSchema, SCOPE_LABEL, type OAuthGrant } from "./schema";

function resourceLabel(resource: string) {
  if (resource.endsWith("/mcp")) return "MCP";
  if (resource.endsWith("/api/v1")) return "REST API";
  return resource;
}

export function OAuthGrantsPanel() {
  const client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState(false);
  const mcpUrl = `${window.location.origin}/mcp`;

  const grants = useQuery({
    queryKey: ["settings", "oauth", "grants"],
    queryFn: () => apiValidated("/api/oauth/grants", oauthGrantsSchema),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/oauth/grants/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["settings", "oauth", "grants"] });
      toast.success("授权已撤销");
    },
    onError: (error) => toast.error(error.message),
  });

  const deletion = useConfirmDelete<OAuthGrant>({
    title: "撤销授权",
    description: (grant) => `确定撤销“${grant.clientName}”的访问授权吗？`,
    onConfirm: (grant) => revoke.mutateAsync(grant.id),
    fallbackFocus: () => heading.current,
  });

  async function copyMCP() {
    try {
      await navigator.clipboard.writeText(mcpUrl);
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
          授权应用
        </h3>
        <Button type="button" size="sm" variant="secondary" onClick={copyMCP} title={mcpUrl}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          MCP 地址
        </Button>
      </div>

      {grants.isPending ? (
        <Skeleton className="h-20" />
      ) : grants.isError ? (
        <Notice tone="danger" title="授权应用加载失败" action={<Button onClick={() => grants.refetch()}>重试</Button>}>
          {grants.error.message}
        </Notice>
      ) : grants.data.items.length === 0 ? (
        <EmptyState title="暂无授权应用" />
      ) : (
        <div>
          {grants.data.items.map((item) => (
            <div key={item.id} className="module-row">
              <div className="flex min-w-0 items-center gap-3">
                <span className="icon-tile" aria-hidden="true">
                  <Link2 size={16} />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="break-words text-sm font-medium text-[var(--heading)]">{item.clientName}</span>
                    <Badge tone="info">{resourceLabel(item.resource)}</Badge>
                    {item.scopes.map((scope) => (
                      <Badge key={scope} tone="neutral">
                        {SCOPE_LABEL[scope]}
                      </Badge>
                    ))}
                  </div>
                  <div className="mt-1 text-xs text-[var(--muted)]">
                    {[
                      item.lastUsedAt ? `最近使用 ${formatRelative(item.lastUsedAt)}` : "尚未使用",
                      `到期 ${formatDateTime(item.expiresAt, { seconds: false })}`,
                    ].join(" · ")}
                  </div>
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-[var(--muted)] hover:text-[var(--danger)] focus-visible:text-[var(--danger)]"
                aria-label={`撤销 ${item.clientName}`}
                onClick={(event) => deletion.request(item, event.currentTarget)}
              >
                <Trash2 size={16} />
              </Button>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog {...deletion.dialogProps} confirmLabel="确认撤销" busyLabel="撤销中…" />
    </div>
  );
}
