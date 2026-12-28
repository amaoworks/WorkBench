import { Link, NavLink, useLocation } from "react-router-dom";
import { Aperture, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { cn } from "../shared/cn";
import { aiShortcut } from "../shared/keyboard";
import { matchesLocation, type NavEntry } from "./navigation";
import { UserMenu } from "./UserMenu";

export function MobileTopBar({
  title,
  activeEntry,
  aiOpen,
  aiBusy,
  onOpenAI,
}: {
  title: string;
  activeEntry?: NavEntry;
  aiOpen: boolean;
  aiBusy: boolean;
  onOpenAI: () => void;
}) {
  const location = useLocation();
  const subItems = activeEntry && !activeEntry.status ? activeEntry.menu : [];

  return (
    <div className="workspace-mobile-chrome">
      <header className="workspace-mobile-header">
        <Link to="/" className="workspace-mobile-brand focus-ring" aria-label="Workbench 总览">
          <span className="brand-mark">
            <Aperture size={15} strokeWidth={1.8} />
          </span>
          <span className="workspace-mobile-title">{title}</span>
        </Link>
        <div className="workspace-mobile-actions">
          <button
            type="button"
            className={cn("workspace-icon-btn workspace-ai-btn focus-ring", aiOpen && "is-active")}
            aria-label={aiBusy && !aiOpen ? "打开 AI（回复生成中）" : "打开 AI"}
            aria-expanded={aiOpen}
            aria-keyshortcuts={aiShortcut.ariaKeyShortcuts}
            onClick={onOpenAI}
          >
            <Sparkles size={16} />
            {!aiOpen && aiBusy && <span className="workspace-ai-dot is-collapsed" aria-hidden="true" />}
          </button>
          <UserMenu placement="down" compact />
        </div>
      </header>
      {subItems.length > 0 && (
        <nav className="workspace-mobile-subnav" aria-label={`${activeEntry?.label ?? ""}子导航`}>
          {subItems.map((item) => {
            const active = matchesLocation(item.to, location.pathname, location.search);
            return (
              <Link
                key={item.to}
                to={item.to}
                className={cn("workspace-mobile-sublink focus-ring", active && "is-active")}
                aria-current={active ? "page" : undefined}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}

export function MobileBottomNav({ entries }: { entries: NavEntry[] }) {
  const location = useLocation();

  return (
    <nav className="workspace-bottomnav" aria-label="主导航">
      <ul>
        {entries.map((entry) => {
          const Icon = entry.icon;
          if (entry.status === "skeleton") {
            return (
              <li key={entry.key}>
                <span className="workspace-bottomnav-item is-skeleton" aria-hidden="true" />
              </li>
            );
          }
          if (entry.status) {
            return (
              <li key={entry.key}>
                <button
                  type="button"
                  className="workspace-bottomnav-item is-placeholder focus-ring"
                  data-status={entry.status}
                  aria-disabled="true"
                  aria-label={`${entry.label}（${entry.status === "error" ? "运行异常" : "启动中"}）`}
                  onClick={() => {
                    if (entry.status === "error") toast.error(entry.statusText ?? `${entry.label}运行异常`);
                    else toast(entry.statusText ?? `${entry.label}启动中`);
                  }}
                >
                  <span className="workspace-bottomnav-icon" aria-hidden="true">
                    <Icon size={18} />
                    <span className="workspace-nav-pending" />
                  </span>
                  <span className="workspace-bottomnav-label">{entry.label}</span>
                </button>
              </li>
            );
          }
          const sectionActive =
            entry.to === "/"
              ? location.pathname === "/"
              : location.pathname === entry.to || location.pathname.startsWith(`${entry.to}/`);
          return (
            <li key={entry.key}>
              <NavLink
                to={entry.to}
                end={entry.to === "/"}
                className={cn("workspace-bottomnav-item focus-ring", sectionActive && "is-active")}
                aria-label={entry.badge ? `${entry.label}，${entry.badge} 条未读` : entry.label}
              >
                <span className="workspace-bottomnav-icon" aria-hidden="true">
                  <Icon size={18} />
                  {entry.badge ? (
                    <span className="nav-badge is-bottom">{entry.badge > 99 ? "99+" : entry.badge}</span>
                  ) : null}
                </span>
                <span className="workspace-bottomnav-label">{entry.label}</span>
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
