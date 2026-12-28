import { useEffect, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { ModuleMenuItem } from "../modules/registry";

export type NavEntry = {
  key: string;
  label: string;
  to: string;
  icon: ComponentType<{ size?: number }>;
  badge?: number;
  /** Sub-navigation entries; empty for a plain link. Only modules that declare `menu` get one. */
  menu: ModuleMenuItem[];
  /**
   * Unset for a usable entry. `starting`/`error`: the module is enabled but not serving, so the slot stays as a grey
   * placeholder. `loading`: last known module before the first /api/modules response. `skeleton`: no cache yet.
   */
  status?: "starting" | "error" | "loading" | "skeleton";
  statusText?: string;
};

export const settingsIcon = SlidersHorizontal;

/** True when the current location satisfies the path and every query parameter of `to`. */
export function matchesLocation(to: string, pathname: string, search: string) {
  const target = new URL(to, "http://workbench.local");
  if (target.pathname !== pathname) return false;
  const current = new URLSearchParams(search);
  const wanted = [...target.searchParams.entries()];
  if (wanted.length === 0) return [...current.keys()].every((key) => !["view", "tab", "filter", "edit", "new"].includes(key));
  return wanted.every(([key, value]) => current.get(key) === value);
}

export function focusMenuItem(menu: HTMLElement | null, index: number | "first" | "last") {
  const items = Array.from(menu?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? []);
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement as HTMLElement);
  const next = index === "first" ? 0 : index === "last" ? items.length - 1 : (current + index + items.length) % items.length;
  items[next]?.focus();
}

export function handleMenuKeys(event: ReactKeyboardEvent, menu: HTMLElement | null, close: () => void) {
  if (event.key === "ArrowDown") focusMenuItem(menu, 1);
  else if (event.key === "ArrowUp") focusMenuItem(menu, -1);
  else if (event.key === "Home") focusMenuItem(menu, "first");
  else if (event.key === "End") focusMenuItem(menu, "last");
  else if (event.key === "Escape") close();
  else return;
  event.preventDefault();
  event.stopPropagation();
}

export function useOutsideDismiss(open: boolean, root: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open, root, close]);
}
