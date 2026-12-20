import type { ComponentType, LazyExoticComponent } from "react";
import { Bell } from "lucide-react";
import type { Widget } from "../shared/schema";

/** One entry in a module's top-navigation dropdown. `to` is an in-app path, optionally with a query string. */
export type ModuleMenuItem = {
  label: string;
  to: string;
  description?: string;
  icon?: ComponentType<{ size?: number }>;
};

export type WidgetMeta = {
  icon?: ComponentType<{ size?: number }>;
  summaryOrder?: number;
  emptyAction?: Pick<ModuleMenuItem, "to" | "label">;
};

export type ModuleUI = {
  id: string;
  /** Current user's business preferences and connections. */
  settings?: LazyExoticComponent<ComponentType<{ enabled: boolean }>>;
  /** Shared business configuration, mounted only in administrator settings. */
  adminSettings?: LazyExoticComponent<ComponentType<{ enabled: boolean }>>;
  pages: Record<string, LazyExoticComponent<ComponentType>>;
  widgets: Record<string, LazyExoticComponent<ComponentType<{ widget: Widget }>>>;
  /** Icon and 今日概况 order for this module's widgets. */
  widgetMeta?: Record<string, WidgetMeta>;
  icons?: Record<string, ComponentType<{ size?: number }>>;
  /** Dropdown entries under the module's top-navigation item. Omitted: the item is a plain link. */
  menu?: ModuleMenuItem[];
  /**
   * Extra pages mounted below the module's navigation route, keyed by relative path (`positions` →
   * `/investment/positions`). They render only while the module's navigation route is available.
   */
  subpages?: Record<string, LazyExoticComponent<ComponentType>>;
};

const definitions = import.meta.glob<{ default: ModuleUI }>("./*/*.module.ts", { eager: true });
export const pageRegistry: ModuleUI["pages"] = {};
export const widgetRegistry: ModuleUI["widgets"] = {};
export const widgetMetaRegistry: Record<string, WidgetMeta> = {
  "notifications.summary": { icon: Bell, summaryOrder: 1 },
};
export const iconRegistry: NonNullable<ModuleUI["icons"]> = {};
export const settingsRegistry: Record<string, NonNullable<ModuleUI["settings"]>> = {};
export const adminSettingsRegistry: Record<string, NonNullable<ModuleUI["adminSettings"]>> = {};
export const menuRegistry: Record<string, ModuleMenuItem[]> = {};
export const subpageRegistry: Record<string, NonNullable<ModuleUI["subpages"]>> = {};
const ids = new Set<string>();
for (const { default: module } of Object.values(definitions)) {
  if (ids.has(module.id)) throw new Error(`重复的业务模块：${module.id}`);
  ids.add(module.id);
  if (module.settings) settingsRegistry[module.id] = module.settings;
  if (module.adminSettings) adminSettingsRegistry[module.id] = module.adminSettings;
  if (module.menu?.length) menuRegistry[module.id] = module.menu;
  if (module.subpages) {
    for (const path of Object.keys(module.subpages)) {
      if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(path)) throw new Error(`无效的业务子页面路径：${module.id}/${path}`);
    }
    subpageRegistry[module.id] = module.subpages;
  }
  for (const [key, meta] of Object.entries(module.widgetMeta ?? {})) {
    if (!key.startsWith(`${module.id}.`) || key in widgetMetaRegistry) throw new Error(`无效或重复的卡片元信息：${key}`);
    widgetMetaRegistry[key] = meta;
  }
  for (const [target, entries] of [[pageRegistry, module.pages], [widgetRegistry, module.widgets]] as const) {
    for (const key of Object.keys(entries)) {
      if (!key.startsWith(`${module.id}.`) || key in target) throw new Error(`无效或重复的业务界面标识：${key}`);
    }
    Object.assign(target, entries);
  }
  for (const [key, icon] of Object.entries(module.icons ?? {})) {
    if (key in iconRegistry) throw new Error(`重复的图标标识：${key}`);
    iconRegistry[key] = icon;
  }
}
