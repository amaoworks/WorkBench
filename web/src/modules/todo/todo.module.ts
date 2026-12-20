import { lazy } from "react";
import { CheckSquare2 } from "lucide-react";
import type { ModuleUI } from "../registry";

export default {
  id: "todo",
  settings: lazy(() => import("./WallosSettings")),
  pages: { "todo.list": lazy(() => import("./TodoPage")) },
  widgets: { "todo.today": lazy(() => import("./TodoTodayWidget")) },
  widgetMeta: { "todo.today": { icon: CheckSquare2, summaryOrder: 0, emptyAction: { label: "添加待办", to: "/todo?new=1" } } },
  icons: { "check-square": CheckSquare2 },
} satisfies ModuleUI;
