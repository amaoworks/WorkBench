import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { Aperture, ChevronDown, LogOut, Menu, Shield, Sparkles, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "../shared/cn";
import { aiShortcut } from "../shared/keyboard";
import { matchesLocation, settingsIcon, type NavEntry } from "./navigation";
import { apiValidated } from "../shared/api";
import { logoutResponseSchema } from "../shared/schema";
import { useAuth } from "../shared/auth";
import type { ModuleMenuItem } from "../modules/registry";

export function TopNav({
  entries,
  onOpenAI,
}: {
  entries: NavEntry[];
  onOpenAI: () => void;
}) {
  return (
    <header className="workspace-topbar">
      <div className="workspace-topbar-inner">
        <MobileNav entries={entries} />
        <Link to="/" className="workspace-logo focus-ring" aria-label="Workbench 总览">
          <span className="brand-mark">
            <Aperture size={21} strokeWidth={1.6} />
          </span>
          <span className="workspace-logo-text">Workbench</span>
        </Link>
        <nav className="workspace-nav" aria-label="主导航">
          <ul>
            {entries.map((entry) => (
              <li key={entry.key}>
                {entry.status ? <NavPlaceholder entry={entry} /> : <NavDropdown entry={entry} />}
              </li>
            ))}
          </ul>
        </nav>
        <div className="workspace-topbar-actions">
          <button
            type="button"
            className="workspace-ai-pill focus-ring"
            aria-label="打开 AI"
            onClick={onOpenAI}
            aria-keyshortcuts={aiShortcut.ariaKeyShortcuts}
          >
            <Sparkles size={16} />
            <span>问 AI</span>
            <kbd className="workspace-kbd">{aiShortcut.label}</kbd>
          </button>
          <UserMenu />
        </div>
      </div>
    </header>
  );
}

function useDismiss(open: boolean, root: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open, root, close]);
}

function focusItem(menu: HTMLElement | null, index: number | "first" | "last") {
  const items = Array.from(menu?.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemradio']") ?? []);
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement as HTMLElement);
  const next = index === "first" ? 0 : index === "last" ? items.length - 1 : (current + index + items.length) % items.length;
  items[next]?.focus();
}

function menuKeys(event: ReactKeyboardEvent, menu: HTMLElement | null, close: () => void) {
  if (event.key === "ArrowDown") focusItem(menu, 1);
  else if (event.key === "ArrowUp") focusItem(menu, -1);
  else if (event.key === "Home") focusItem(menu, "first");
  else if (event.key === "End") focusItem(menu, "last");
  else if (event.key === "Escape") close();
  else return;
  event.preventDefault();
  event.stopPropagation();
}

/** An enabled module that is not serving yet: grey, with a pulsing dot; a click only explains the state. */
function NavPlaceholder({ entry, drawer = false }: { entry: NavEntry; drawer?: boolean }) {
  if (entry.status === "skeleton")
    return <span className={cn(drawer ? "workspace-drawer-link" : "workspace-nav-link", "is-placeholder is-skeleton")} aria-hidden="true" />;
  const Icon = entry.icon;
  return (
    <button
      type="button"
      className={cn(drawer ? "workspace-drawer-link" : "workspace-nav-link", "is-placeholder focus-ring")}
      data-status={entry.status}
      aria-disabled="true"
      title={entry.statusText}
      aria-label={`${entry.label}（${entry.status === "error" ? "运行异常" : "启动中"}）`}
      onClick={() => {
        if (entry.status === "error") toast.error(entry.statusText ?? `${entry.label}运行异常`);
        else toast(entry.statusText ?? `${entry.label}启动中`);
      }}
    >
      {drawer && <Icon size={18} />}
      <span className={drawer ? "flex-1 text-left" : undefined}>{entry.label}</span>
      <span className="workspace-nav-pending" aria-hidden="true" />
    </button>
  );
}

/** Top-level link with a hover/click/keyboard dropdown. Touch: the first tap opens the menu, the second follows the link. */
function NavDropdown({ entry }: { entry: NavEntry }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pointer = useRef("mouse");
  const leaveTimer = useRef<number | undefined>(undefined);
  const id = useId();
  const location = useLocation();
  const hasMenu = entry.menu.length > 0;
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, root, close);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  function closeAndFocus() {
    setOpen(false);
    trigger.current?.focus();
  }
  return (
    <div
      ref={root}
      className="workspace-nav-item"
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse" || !hasMenu) return;
        window.clearTimeout(leaveTimer.current);
        setOpen(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        leaveTimer.current = window.setTimeout(() => setOpen(false), 140);
      }}
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <NavLink
        ref={trigger}
        to={entry.to}
        end={entry.to === "/"}
        className={({ isActive }) => cn("workspace-nav-link focus-ring", isActive && "is-active", open && "is-open")}
        aria-haspopup={hasMenu ? "menu" : undefined}
        aria-expanded={hasMenu ? open : undefined}
        aria-controls={hasMenu && open ? id : undefined}
        aria-label={entry.badge ? `${entry.label}，${entry.badge} 条未读` : undefined}
        onPointerDown={(event) => {
          pointer.current = event.pointerType;
        }}
        onClick={(event) => {
          if (hasMenu && (pointer.current === "touch" || pointer.current === "pen") && !open) {
            event.preventDefault();
            setOpen(true);
            return;
          }
          setOpen(false);
        }}
        onKeyDown={(event) => {
          pointer.current = "keyboard";
          if (!hasMenu) return;
          if (event.key === "ArrowDown" || ((event.key === " " || event.key === "Enter") && event.altKey)) {
            event.preventDefault();
            setOpen(true);
            requestAnimationFrame(() => focusItem(menu.current, "first"));
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            setOpen(false);
          }
        }}
      >
        <span>{entry.label}</span>
        {entry.badge ? <span className="nav-badge">{entry.badge > 99 ? "99+" : entry.badge}</span> : null}
        {hasMenu && <ChevronDown size={14} className="workspace-nav-caret" aria-hidden="true" />}
      </NavLink>
      {hasMenu && open && (
        <div
          ref={menu} id={id} role="menu" aria-label={entry.label} className="workspace-menu"
          onKeyDown={(event) => menuKeys(event, menu.current, closeAndFocus)}
        >
          {entry.menu.map((item) => (
            <MenuLink key={item.to} item={item} active={matchesLocation(item.to, location.pathname, location.search)} onSelect={() => setOpen(false)} />
          ))}
        </div>
      )}
    </div>
  );
}

function MenuLink({ item, active, onSelect }: { item: ModuleMenuItem; active: boolean; onSelect: () => void }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.to} role="menuitem" tabIndex={-1} className={cn("workspace-menu-item focus-ring", active && "is-active")}
      aria-current={active ? "page" : undefined} onClick={onSelect}
    >
      {Icon && (
        <span className="workspace-menu-icon" aria-hidden="true">
          <Icon size={18} />
        </span>
      )}
      <span className="min-w-0">
        <span className="workspace-menu-label">{item.label}</span>
        {item.description && <span className="workspace-menu-desc">{item.description}</span>}
      </span>
    </Link>
  );
}

// Personal preferences and platform administration have separate destinations.
function UserMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pointer = useRef(false);
  const id = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, root, close);
  const location = useLocation();
  const onSettings = location.pathname === "/settings";
  const onAdminSettings = location.pathname === "/admin/settings";
  const auth = useAuth();
  const [leaving, setLeaving] = useState(false);
  async function logout() {
    setLeaving(true);
    try {
      const result = await apiValidated("/api/auth/logout", logoutResponseSchema, { method: "POST", body: "{}" });
      window.location.assign(result.logoutUrl ?? "/");
    } catch (error) {
      setLeaving(false);
      toast.error(error instanceof Error ? error.message : "退出失败");
    }
  }
  function closeAndFocus() {
    setOpen(false);
    button.current?.focus();
  }
  return (
    <div ref={root} className="workspace-user" onBlur={(event) => {
      if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
    }}>
      <button
        ref={button}
        type="button"
        className={cn("workspace-avatar focus-ring", (onSettings || onAdminSettings) && "is-active")}
        aria-label={`账户菜单 · ${auth.user?.displayName || auth.user?.username || "账户"}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onPointerDown={() => {
          pointer.current = true;
        }}
        onClick={() => {
          const fromPointer = pointer.current;
          pointer.current = false;
          setOpen((value) => {
            const next = !value;
            if (next && !fromPointer) requestAnimationFrame(() => focusItem(menu.current, "first"));
            return next;
          });
        }}
        onKeyDown={(event) => {
          pointer.current = false;
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => focusItem(menu.current, "first"));
        }}
      >
        <UserRound size={18} />
      </button>
      {open && (
        <div
          ref={menu} id={id} role="menu" aria-label="账户菜单" className="workspace-menu workspace-user-menu"
          onKeyDown={(event) => menuKeys(event, menu.current, closeAndFocus)}
        >
          <MenuLink item={{ label: "个人设置", to: "/settings", icon: settingsIcon }} active={onSettings} onSelect={() => setOpen(false)} />
          {auth.user?.role === "admin" && (
            <MenuLink
              item={{ label: "后台设置", to: "/admin/settings", icon: Shield }} active={onAdminSettings} onSelect={() => setOpen(false)}
            />
          )}
          {auth.mode !== "local" && (
            <>
              <div className="workspace-menu-sep" role="separator" />
              <button
                type="button" role="menuitem" tabIndex={-1} disabled={leaving}
                className="workspace-menu-item is-compact focus-ring" onClick={logout}
              >
                <span className="workspace-menu-icon" aria-hidden="true">
                  <LogOut size={17} />
                </span>
                <span className="workspace-menu-label flex-1">退出登录</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Narrow screens: a drawer listing every entry with its submenu expanded. */
function MobileNav({ entries }: { entries: NavEntry[] }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="workspace-burger focus-ring" aria-label="打开导航">
          <Menu size={20} />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="ai-overlay z-40" />
        <Dialog.Content className="workspace-drawer z-50" aria-describedby={undefined}>
          <div className="workspace-drawer-head">
            <Dialog.Title className="font-semibold">Workbench</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="workspace-burger focus-ring" aria-label="关闭导航">
                <X size={20} />
              </button>
            </Dialog.Close>
          </div>
          <nav aria-label="主导航" className="workspace-drawer-body">
            {entries.map((entry) => entry.status ? (
              <section key={entry.key}>
                <NavPlaceholder entry={entry} drawer />
              </section>
            ) : (
              <section key={entry.key}>
                <NavLink
                  to={entry.to} end={entry.to === "/"}
                  className={({ isActive }) => cn("workspace-drawer-link focus-ring", isActive && "is-active")}
                  onClick={() => setOpen(false)}
                >
                  <entry.icon size={18} />
                  <span className="flex-1">{entry.label}</span>
                  {entry.badge ? <span className="nav-badge">{entry.badge}</span> : null}
                </NavLink>
                {entry.menu.length > 0 && (
                  <ul>
                    {entry.menu.map((item) => (
                      <li key={item.to}>
                        <Link
                          to={item.to}
                          className={cn("workspace-drawer-sublink focus-ring", matchesLocation(item.to, location.pathname, location.search) && "is-active")}
                          onClick={() => setOpen(false)}
                        >
                          {item.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </nav>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
