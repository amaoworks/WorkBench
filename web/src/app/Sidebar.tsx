import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Aperture, ChevronDown, PanelLeftClose, PanelLeftOpen, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { cn } from "../shared/cn";
import { aiShortcut } from "../shared/keyboard";
import { handleMenuKeys, matchesLocation, useOutsideDismiss, type NavEntry } from "./navigation";
import { UserMenu } from "./UserMenu";

export function Sidebar({
  entries,
  collapsed,
  onToggleCollapse,
  onOpenAI,
}: {
  entries: NavEntry[];
  collapsed: boolean;
  onToggleCollapse: () => void;
  onOpenAI: () => void;
}) {
  return (
    <aside className={cn("workspace-sidebar", collapsed && "is-collapsed")} aria-label="侧边栏">
      <div className="workspace-sidebar-head">
        {!collapsed && (
          <Link to="/" className="workspace-brand focus-ring" aria-label="Workbench 总览">
            <span className="brand-mark">
              <Aperture size={15} strokeWidth={1.8} />
            </span>
            <span className="workspace-brand-text">Workbench</span>
          </Link>
        )}
        <button
          type="button"
          className="workspace-icon-btn focus-ring"
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          title={collapsed ? "展开侧栏" : "收起侧栏"}
          onClick={onToggleCollapse}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </div>

      <nav className="workspace-sidebar-nav" aria-label="主导航">
        <ul>
          {entries.map((entry) => (
            <li key={entry.key}>
              {entry.status ? (
                <SidebarPlaceholder entry={entry} collapsed={collapsed} />
              ) : entry.menu.length > 0 ? (
                <SidebarGroupItem entry={entry} collapsed={collapsed} />
              ) : (
                <SidebarPlainItem entry={entry} collapsed={collapsed} />
              )}
            </li>
          ))}
        </ul>
      </nav>

      <div className="workspace-sidebar-foot">
        <button
          type="button"
          className={cn(collapsed ? "workspace-icon-btn" : "workspace-nav-btn", "workspace-ai-btn focus-ring")}
          aria-label="打开 AI"
          title={collapsed ? `问 AI (${aiShortcut.label})` : undefined}
          aria-keyshortcuts={aiShortcut.ariaKeyShortcuts}
          onClick={onOpenAI}
        >
          <span className="workspace-nav-icon" aria-hidden="true">
            <Sparkles size={16} />
          </span>
          {!collapsed && (
            <>
              <span className="workspace-nav-label">问 AI</span>
              <kbd className="workspace-kbd">{aiShortcut.label}</kbd>
            </>
          )}
        </button>
        <UserMenu placement="up" compact={collapsed} />
      </div>
    </aside>
  );
}

function SidebarPlainItem({ entry, collapsed }: { entry: NavEntry; collapsed: boolean }) {
  const Icon = entry.icon;
  return (
    <NavLink
      to={entry.to}
      end={entry.to === "/"}
      className={({ isActive }) => cn("workspace-nav-item-link focus-ring", isActive && "is-active", collapsed && "is-collapsed")}
      title={collapsed ? entry.label : undefined}
      aria-label={entry.badge ? `${entry.label}，${entry.badge} 条未读` : collapsed ? entry.label : undefined}
    >
      <span className="workspace-nav-icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      {!collapsed && <span className="workspace-nav-label">{entry.label}</span>}
      {entry.badge ? (
        <span className={cn("nav-badge", collapsed && "is-dot")}>{entry.badge > 99 ? "99+" : entry.badge}</span>
      ) : null}
    </NavLink>
  );
}

function SidebarPlaceholder({ entry, collapsed }: { entry: NavEntry; collapsed: boolean }) {
  if (entry.status === "skeleton") {
    return <span className={cn("workspace-nav-item-link is-placeholder is-skeleton", collapsed && "is-collapsed")} aria-hidden="true" />;
  }
  const Icon = entry.icon;
  return (
    <button
      type="button"
      className={cn("workspace-nav-item-link is-placeholder focus-ring", collapsed && "is-collapsed")}
      data-status={entry.status}
      aria-disabled="true"
      title={entry.statusText}
      aria-label={`${entry.label}（${entry.status === "error" ? "运行异常" : "启动中"}）`}
      onClick={() => {
        if (entry.status === "error") toast.error(entry.statusText ?? `${entry.label}运行异常`);
        else toast(entry.statusText ?? `${entry.label}启动中`);
      }}
    >
      <span className="workspace-nav-icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      {!collapsed && <span className="workspace-nav-label">{entry.label}</span>}
      <span className="workspace-nav-pending" aria-hidden="true" />
    </button>
  );
}

function SidebarGroupItem({ entry, collapsed }: { entry: NavEntry; collapsed: boolean }) {
  const location = useLocation();
  const inSection = location.pathname === entry.to || location.pathname.startsWith(`${entry.to}/`);
  const [expanded, setExpanded] = useState(inSection);
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const [prevInSection, setPrevInSection] = useState(inSection);
  if (inSection !== prevInSection) {
    setPrevInSection(inSection);
    if (inSection) setExpanded(true);
  }

  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const pointer = useRef("mouse");
  const menuId = useId();
  const closeFlyout = useCallback(() => setFlyoutOpen(false), []);
  useOutsideDismiss(flyoutOpen, root, closeFlyout);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  const Icon = entry.icon;

  if (collapsed) {
    return (
      <div
        ref={root}
        className="workspace-flyout-host"
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          window.clearTimeout(leaveTimer.current);
          setFlyoutOpen(true);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== "mouse") return;
          leaveTimer.current = window.setTimeout(() => setFlyoutOpen(false), 140);
        }}
        onBlur={(event) => {
          if (!root.current?.contains(event.relatedTarget as Node | null)) setFlyoutOpen(false);
        }}
      >
        <Link
          ref={trigger}
          to={entry.to}
          className={cn("workspace-nav-item-link is-collapsed focus-ring", (inSection || flyoutOpen) && "is-active")}
          title={entry.label}
          aria-label={entry.label}
          aria-haspopup="menu"
          aria-expanded={flyoutOpen}
          aria-controls={flyoutOpen ? menuId : undefined}
          onPointerDown={(event) => {
            pointer.current = event.pointerType;
          }}
          onClick={(event) => {
            if ((pointer.current === "touch" || pointer.current === "pen") && !flyoutOpen) {
              event.preventDefault();
              setFlyoutOpen(true);
              return;
            }
            setFlyoutOpen(false);
          }}
          onKeyDown={(event) => {
            pointer.current = "keyboard";
            if (event.key === "ArrowRight" || event.key === "ArrowDown" || ((event.key === " " || event.key === "Enter") && event.altKey)) {
              event.preventDefault();
              setFlyoutOpen(true);
              requestAnimationFrame(() => menu.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus());
            } else if (event.key === "Escape" && flyoutOpen) {
              event.preventDefault();
              setFlyoutOpen(false);
            }
          }}
        >
          <span className="workspace-nav-icon" aria-hidden="true">
            <Icon size={16} />
          </span>
        </Link>
        {flyoutOpen && (
          <div
            ref={menu}
            id={menuId}
            role="menu"
            aria-label={entry.label}
            className="workspace-popover is-flyout"
            onKeyDown={(event) =>
              handleMenuKeys(event, menu.current, () => {
                setFlyoutOpen(false);
                trigger.current?.focus();
              })
            }
          >
            <div className="workspace-popover-title">{entry.label}</div>
            {entry.menu.map((item) => {
              const SubIcon = item.icon;
              const active = matchesLocation(item.to, location.pathname, location.search);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  role="menuitem"
                  tabIndex={-1}
                  className={cn("workspace-popover-item focus-ring", active && "is-active")}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setFlyoutOpen(false)}
                >
                  {SubIcon && <SubIcon size={15} aria-hidden="true" />}
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="workspace-nav-group">
      <div className="workspace-nav-group-row">
        <Link
          to={entry.to}
          className={cn("workspace-nav-item-link flex-1 focus-ring", inSection && "is-section-active")}
        >
          <span className="workspace-nav-icon" aria-hidden="true">
            <Icon size={16} />
          </span>
          <span className="workspace-nav-label">{entry.label}</span>
        </Link>
        <button
          type="button"
          className="workspace-nav-chevron focus-ring"
          aria-label={expanded ? `收起${entry.label}` : `展开${entry.label}`}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronDown size={14} className={cn("transition-transform", expanded && "rotate-180")} aria-hidden="true" />
        </button>
      </div>
      {expanded && (
        <ul className="workspace-subnav" aria-label={entry.label}>
          {entry.menu.map((item) => {
            const SubIcon = item.icon;
            const active = matchesLocation(item.to, location.pathname, location.search);
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  className={cn("workspace-subnav-link focus-ring", active && "is-active")}
                  aria-current={active ? "page" : undefined}
                >
                  {SubIcon && <SubIcon size={14} aria-hidden="true" />}
                  <span>{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
