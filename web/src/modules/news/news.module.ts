import { lazy } from "react";
import { Newspaper } from "lucide-react";
import type { ModuleUI } from "../registry";

export default {
  id: "news",
  settings: lazy(() => import("./NewsSettings")),
  pages: { "news.list": lazy(() => import("./NewsPage")) },
  widgets: { "news.brief": lazy(() => import("./NewsBriefWidget")) },
  widgetMeta: { "news.brief": { icon: Newspaper, summaryOrder: 2, emptyAction: { label: "添加订阅源", to: "/news?tab=sources&new=1" } } },
  icons: { newspaper: Newspaper },
} satisfies ModuleUI;
