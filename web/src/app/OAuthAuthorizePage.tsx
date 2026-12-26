import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Aperture, Check, Shield } from "lucide-react";
import { useLocation } from "react-router-dom";
import { Badge } from "../components/ui/Badge";
import { Button, ButtonLink } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/States";
import { apiValidated } from "../shared/api";
import { cn } from "../shared/cn";
import {
  oauthAuthorizeDecisionSchema,
  oauthAuthorizePreviewSchema,
  SCOPE_LABEL,
  type OpenScope,
} from "../features/settings/schema";
import { OAUTH_AUTHORIZE_SEARCH_KEY } from "../shared/oauth";

function consumeSavedSearch(currentSearch: string): string {
  if (currentSearch) {
    try {
      sessionStorage.removeItem(OAUTH_AUTHORIZE_SEARCH_KEY);
    } catch {
      // Ignore storage failures.
    }
    return currentSearch;
  }
  try {
    const saved = sessionStorage.getItem(OAUTH_AUTHORIZE_SEARCH_KEY) ?? "";
    if (saved) sessionStorage.removeItem(OAUTH_AUTHORIZE_SEARCH_KEY);
    return saved;
  } catch {
    return "";
  }
}

function redirectHost(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return uri;
  }
}

function resourceTag(resource: string): string {
  if (resource.endsWith("/mcp")) return "MCP";
  if (resource.endsWith("/api/v1")) return "REST API";
  return resource;
}

export function OAuthAuthorizePage() {
  const location = useLocation();
  const [search] = useState(() => consumeSavedSearch(location.search));
  const [selected, setSelected] = useState<OpenScope[] | null>(null);

  const preview = useQuery({
    queryKey: ["oauth", "authorize", search],
    enabled: Boolean(search),
    retry: false,
    queryFn: () => apiValidated(`/api/oauth/authorize${search}`, oauthAuthorizePreviewSchema),
  });

  const decide = useMutation({
    mutationFn: (decision: "approve" | "deny") =>
      apiValidated("/api/oauth/authorize", oauthAuthorizeDecisionSchema, {
        method: "POST",
        body: JSON.stringify({
          requestId: preview.data?.requestId,
          decision,
          ...(decision === "approve" && selected ? { scopes: selected } : {}),
        }),
      }),
    onSuccess: (result) => {
      window.location.assign(result.redirectUrl);
    },
  });

  const data = preview.data;
  const activeScopes = selected ?? data?.scopes ?? [];

  function toggleScope(scope: OpenScope) {
    setSelected((current) => {
      const base = current ?? data?.scopes ?? [];
      return base.includes(scope) ? base.filter((item) => item !== scope) : [...base, scope];
    });
  }

  return (
    <main className="login-page">
      <Card className="login-card">
        <div className="login-brand">
          <div className="brand-mark">
            <Aperture size={22} />
          </div>
          <span>Workbench</span>
        </div>
        <h1>授权访问</h1>

        {!search && (
          <div className="mt-4 space-y-4">
            <Notice tone="danger" title="授权请求无效" />
            <ButtonLink to="/" variant="secondary" className="w-full">
              返回总览
            </ButtonLink>
          </div>
        )}

        {Boolean(search) && preview.isPending && (
          <div className="mt-6 space-y-3">
            <Skeleton className="h-12" />
            <Skeleton className="h-24" />
          </div>
        )}

        {Boolean(search) && preview.isError && (
          <div className="mt-4 space-y-4">
            <Notice tone="danger" title="无法验证授权请求">
              {preview.error.message}
            </Notice>
            <ButtonLink to="/" variant="secondary" className="w-full">
              返回总览
            </ButtonLink>
          </div>
        )}

        {data && (
          <div className="mt-5 space-y-5">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--card-border)] p-3">
              <div className="min-w-0">
                <div className="truncate font-medium text-[var(--heading)]">{data.clientName}</div>
                <div className="truncate text-xs text-[var(--muted)]">{redirectHost(data.redirectUri)}</div>
              </div>
              <Badge tone="info">{resourceTag(data.resource)}</Badge>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
                <Shield size={13} aria-hidden="true" />
                请求权限
              </div>
              <div className="space-y-1.5" role="group" aria-label="授权权限">
                {data.scopes.map((scope) => {
                  const checked = activeScopes.includes(scope);
                  return (
                    <button
                      key={scope}
                      type="button"
                      className={cn(
                        "focus-ring flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                        checked
                          ? "border-[var(--heading)] bg-[var(--soft)] text-[var(--heading)]"
                          : "border-[var(--card-border)] text-[var(--muted)]",
                      )}
                      aria-pressed={checked}
                      disabled={decide.isPending}
                      onClick={() => toggleScope(scope)}
                    >
                      <span>{SCOPE_LABEL[scope]}</span>
                      <span className="flex items-center gap-2">
                        <code className="text-xs opacity-70">{scope}</code>
                        {checked && <Check size={14} aria-hidden="true" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {decide.isError && (
              <Notice tone="danger" title="授权失败">
                {decide.error.message}
              </Notice>
            )}

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={decide.isPending}
                onClick={() => decide.mutate("deny")}
              >
                拒绝
              </Button>
              <Button
                type="button"
                disabled={decide.isPending || activeScopes.length === 0}
                onClick={() => decide.mutate("approve")}
              >
                {decide.isPending ? "授权中…" : "允许"}
              </Button>
            </div>
          </div>
        )}
      </Card>
    </main>
  );
}
