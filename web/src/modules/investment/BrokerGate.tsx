import type { ReactNode } from "react";
import { Button, ButtonLink } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import type { PortfolioPositions } from "./schema";
import { SCHWAB_LOGIN_PATH } from "./schwabLogin";

export function BrokerGate({
  status,
  message,
  onRetry,
  children,
}: {
  status: PortfolioPositions["status"];
  message?: string;
  onRetry: () => void;
  children: ReactNode;
}) {
  if (status === "error")
    return (
      <Notice
        tone="danger"
        title="券商数据加载失败"
        action={
          <Button variant="secondary" size="sm" onClick={onRetry}>
            重试
          </Button>
        }
      >
        {message}
      </Notice>
    );
  if (status === "reauth")
    return (
      <Notice
        tone="warning"
        title="Schwab 授权已失效"
        action={
          <ButtonLink to={SCHWAB_LOGIN_PATH} reloadDocument variant="secondary" size="sm">
            重新授权
          </ButtonLink>
        }
      />
    );
  if (status === "unconfigured")
    return (
      <Card>
        <EmptyState
          title="未连接券商"
          action={
            <ButtonLink to="/settings?tab=modules&module=investment" variant="secondary" size="sm">
              连接券商
            </ButtonLink>
          }
        />
      </Card>
    );
  return (
    <>
      {message && <Notice tone="warning" title={message} className="mb-3" />}
      {children}
    </>
  );
}
