import type { ReactNode } from "react";
import { cn } from "../../shared/cn";

/**
 * Unified 48px workspace header bar. Keeps a concise title on the left (visually hidden when
 * `srOnly` is set) and optional tabs/filters/actions aligned on one horizontal line.
 */
export function PageHeader({
  title,
  leading,
  action,
  srOnly = false,
  className,
}: {
  title: string;
  leading?: ReactNode;
  action?: ReactNode;
  srOnly?: boolean;
  className?: string;
}) {
  if (srOnly && !leading && !action) {
    return (
      <header className="page-toolbar-empty">
        <h1 className="sr-only">{title}</h1>
      </header>
    );
  }
  return (
    <header className={cn("page-bar", className)}>
      <div className="page-bar-left">
        <h1 className={srOnly ? "sr-only" : "page-bar-title"}>{title}</h1>
        {leading}
      </div>
      {action && <div className="page-bar-actions">{action}</div>}
    </header>
  );
}
