import { useCallback, useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronUp, LogOut, Shield, UserRound } from "lucide-react";
import { toast } from "sonner";
import { apiValidated } from "../shared/api";
import { useAuth } from "../shared/auth";
import { cn } from "../shared/cn";
import { logoutResponseSchema } from "../shared/schema";
import { focusMenuItem, handleMenuKeys, settingsIcon, useOutsideDismiss } from "./navigation";

export function UserMenu({
  placement = "up",
  compact = false,
}: {
  placement?: "up" | "down";
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pointer = useRef(false);
  const id = useId();
  const close = useCallback(() => setOpen(false), []);
  useOutsideDismiss(open, root, close);
  const location = useLocation();
  const onSettings = location.pathname === "/settings";
  const onAdminSettings = location.pathname === "/admin/settings";
  const auth = useAuth();
  const [leaving, setLeaving] = useState(false);
  const SettingsIcon = settingsIcon;
  const displayName = auth.user?.displayName || auth.user?.username || "账户";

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
    <div
      ref={root}
      className="workspace-user"
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className={cn(
          compact ? "workspace-icon-btn" : "workspace-nav-btn",
          "focus-ring",
          (onSettings || onAdminSettings) && "is-active",
        )}
        aria-label={`账户菜单 · ${displayName}`}
        title={compact ? displayName : undefined}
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
            if (next && !fromPointer) requestAnimationFrame(() => focusMenuItem(menu.current, "first"));
            return next;
          });
        }}
        onKeyDown={(event) => {
          pointer.current = false;
          if (open && event.key === "Escape") {
            event.preventDefault();
            closeAndFocus();
            return;
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => focusMenuItem(menu.current, event.key === "ArrowUp" ? "last" : "first"));
        }}
      >
        <span className="workspace-nav-icon" aria-hidden="true">
          <UserRound size={16} />
        </span>
        {!compact && (
          <>
            <span className="workspace-nav-label">{displayName}</span>
            <ChevronUp size={14} className="workspace-user-caret" aria-hidden="true" />
          </>
        )}
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label="账户菜单"
          className={cn("workspace-popover", placement === "up" ? "is-up" : "is-down", compact && placement === "up" && "is-side")}
          onKeyDown={(event) => handleMenuKeys(event, menu.current, closeAndFocus)}
        >
          <Link
            to="/settings"
            role="menuitem"
            tabIndex={-1}
            className={cn("workspace-popover-item focus-ring", onSettings && "is-active")}
            aria-current={onSettings ? "page" : undefined}
            onClick={() => setOpen(false)}
          >
            <SettingsIcon size={15} aria-hidden="true" />
            <span>个人设置</span>
          </Link>
          {auth.user?.role === "admin" && (
            <Link
              to="/admin/settings"
              role="menuitem"
              tabIndex={-1}
              className={cn("workspace-popover-item focus-ring", onAdminSettings && "is-active")}
              aria-current={onAdminSettings ? "page" : undefined}
              onClick={() => setOpen(false)}
            >
              <Shield size={15} aria-hidden="true" />
              <span>后台设置</span>
            </Link>
          )}
          {auth.mode !== "local" && (
            <>
              <div className="workspace-popover-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={leaving}
                className="workspace-popover-item focus-ring"
                onClick={logout}
              >
                <LogOut size={15} aria-hidden="true" />
                <span>退出登录</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
