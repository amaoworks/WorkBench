import type { KeyboardEvent, ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn } from "../../shared/cn";

export type TabItem<T extends string = string> = {
  id: T;
  label: ReactNode;
  count?: number;
  hasMore?: boolean;
  to?: string;
  disabled?: boolean;
};

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  variant = "segmented",
  className,
}: {
  items: readonly TabItem<T>[];
  value: T;
  onChange?: (value: T) => void;
  label: string;
  variant?: "segmented" | "underline";
  className?: string;
}) {
  const isLinks = items.some((item) => item.to !== undefined);
  const Container = isLinks ? "nav" : "div";

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const nodes = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[role='tab']:not([disabled]), a.ui-tab:not([aria-disabled='true'])"),
    );
    if (nodes.length === 0) return;
    const current = nodes.indexOf(document.activeElement as HTMLElement);
    if (current < 0) return;
    const nextIndex =
      event.key === "ArrowRight"
        ? (current + 1) % nodes.length
        : event.key === "ArrowLeft"
          ? (current - 1 + nodes.length) % nodes.length
          : event.key === "Home"
            ? 0
            : nodes.length - 1;
    const target = nodes[nextIndex];
    if (!target) return;
    event.preventDefault();
    target.focus();
    const nextId = target.dataset.tab as T | undefined;
    if (!isLinks && nextId && nextId !== value) onChange?.(nextId);
  }

  return (
    <Container
      className={cn("ui-tabs", variant === "underline" && "ui-tabs-underline", className)}
      role={isLinks ? undefined : "tablist"}
      aria-label={label}
      onKeyDown={handleKeyDown}
    >
      {items.map((item) => {
        const active = item.id === value;
        const content = (
          <>
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 && (
              <span className="ui-tab-count">{item.count}{item.hasMore && "+"}</span>
            )}
          </>
        );
        if (item.to !== undefined) {
          return (
            <Link
              key={item.id}
              to={item.to}
              data-tab={item.id}
              className={cn("ui-tab focus-ring", active && "is-active")}
              aria-current={active ? "page" : undefined}
              aria-disabled={item.disabled || undefined}
            >
              {content}
            </Link>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-tab={item.id}
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            disabled={item.disabled}
            className={cn("ui-tab focus-ring", active && "is-active")}
            onClick={() => onChange?.(item.id)}
          >
            {content}
          </button>
        );
      })}
    </Container>
  );
}
