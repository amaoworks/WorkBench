import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { useAIWorkspace } from "../../shared/aiWorkspace";
import { cn } from "../../shared/cn";
import { aiShortcut } from "../../shared/keyboard";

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
  const ai = useAIWorkspace();
  const showAI = Boolean(ai && !ai.mobile);

  if (srOnly && !leading && !action && !showAI) {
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
      {(action || showAI) && (
        <div className="page-bar-actions">
          {action}
          {showAI && ai && (
            <>
              {action && <span className="page-bar-sep" aria-hidden="true" />}
              <button
                type="button"
                className={cn("page-bar-ai focus-ring", ai.open && "is-active")}
                title={`${ai.open ? "收起 AI" : "打开 AI"} (${aiShortcut.label})`}
                aria-label={
                  ai.open ? "收起 AI 工作区" : ai.busy ? "打开 AI 工作区（回复生成中）" : "打开 AI 工作区"
                }
                aria-expanded={ai.open}
                aria-keyshortcuts={aiShortcut.ariaKeyShortcuts}
                onClick={ai.toggle}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>AI</span>
                {!ai.open && ai.busy && <span className="workspace-ai-dot" aria-hidden="true" />}
              </button>
            </>
          )}
        </div>
      )}
    </header>
  );
}
