import { Component, Suspense, useCallback, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ChevronRight, LayoutGrid } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../shared/api";
import { dashboardSchema, widgetCatalogSchema, type ConfigurableWidget, type Widget } from "../../shared/schema";
import { DashboardSignalsContext, WidgetHeaderSlotContext, type OverviewSummary } from "../../shared/dashboard";
import { widgetMetaRegistry, widgetRegistry } from "../../modules/registry";
import { Badge } from "../../components/ui/Badge";
import { Button, ButtonLink } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Checkbox } from "../../components/ui/Checkbox";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { PageHeader } from "../../components/ui/PageHeader";
import { Select } from "../../components/ui/Select";
import { Sheet } from "../../components/ui/Sheet";
import { Skeleton } from "../../components/ui/States";
import { NotificationsOverview } from "../notifications/NotificationsSummary";

// The platform notifications card renders only as a 今日概况 tile, never as a full card.
const TILE_ONLY = "notifications.summary";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const todayLabel = (date = new Date()) => `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${WEEKDAYS[date.getDay()]}`;
const summaryRank = (id: string) => widgetMetaRegistry[id]?.summaryOrder ?? Number.POSITIVE_INFINITY;
const sameSymbols = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, index) => value === b[index]);

export default function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const editing = params.get("edit") === "1";
  function setEditing(next: boolean) {
    setParams(
      (current) => {
        const value = new URLSearchParams(current);
        if (next) value.set("edit", "1");
        else value.delete("edit");
        return value;
      },
      { replace: true },
    );
  }
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: async () => dashboardSchema.parse(await api("/api/dashboard?include=data")) });
  const catalog = useQuery({
    queryKey: ["dashboard", "catalog"],
    queryFn: async () => widgetCatalogSchema.parse(await api("/api/dashboard/widgets")),
    enabled: editing,
  });
  const [heldSymbols, setHeld] = useState<readonly string[]>([]);
  const setHeldSymbols = useCallback(
    (symbols: readonly string[]) => setHeld((current) => (sameSymbols(current, symbols) ? current : [...symbols])),
    [],
  );
  const [summaries, setSummaries] = useState<Record<string, OverviewSummary>>({});
  const setSummary = useCallback((id: string, summary: OverviewSummary | null) => {
    setSummaries((current) => {
      if (!summary) {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      }
      return JSON.stringify(current[id]) === JSON.stringify(summary) ? current : { ...current, [id]: summary };
    });
  }, []);
  const signals = useMemo(
    () => ({ heldSymbols, setHeldSymbols, summaries, setSummary }),
    [heldSymbols, setHeldSymbols, summaries, setSummary],
  );
  const configured = dashboard.data?.widgets ?? [];
  const showNotifications = configured.some((widget) => widget.widgetKind === TILE_ONLY);
  const widgets = configured.filter((widget) => widget.widgetKind !== TILE_ONLY);
  const actions = widgets.flatMap((widget) => widgetMetaRegistry[widget.widgetKind]?.emptyAction ?? []);
  const tiles = Object.entries(summaries).sort(([a], [b]) => summaryRank(a) - summaryRank(b));

  return (
    <div className="page page-constrained overview-page">
      <PageHeader
        title="总览"
        leading={<span className="overview-date">{todayLabel()}</span>}
        action={
          <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
            <LayoutGrid size={14} />
            配置卡片
          </Button>
        }
      />

      {dashboard.isPending && (
        <div className="dashboard-grid" aria-busy="true">
          <Skeleton className="dashboard-skeleton widget-large h-44" />
          <Skeleton className="dashboard-skeleton widget-small h-44" />
        </div>
      )}
      {dashboard.isError && (
        <Notice tone="danger" title="总览加载失败">
          {dashboard.error.message}
        </Notice>
      )}
      {dashboard.data && configured.length === 0 && (
        <Card>
          <EmptyState title="暂无卡片" />
        </Card>
      )}

      <DashboardSignalsContext.Provider value={signals}>
        {showNotifications && <NotificationsOverview />}
        {tiles.length > 0 && (
          <ul className="overview-tiles" aria-label="今日概况">
            {tiles.map(([id, summary]) => (
              <SummaryTile key={id} id={id} summary={summary} />
            ))}
          </ul>
        )}
        {widgets.length > 0 && (
          <div className="dashboard-grid">
            {widgets.map((widget) => (
              <DashboardCard key={widget.id} widget={widget} />
            ))}
          </div>
        )}
        {configured.length > 0 && !editing && tiles.length === 0 && (
          <Card className="dashboard-all-empty">
            <EmptyState
              title="暂无内容"
              action={
                actions.length > 0 && (
                  <div className="flex flex-wrap justify-center gap-2">
                    {actions.map((action, index) => (
                      <ButtonLink key={action.to} to={action.to} size="sm" variant={index === 0 ? "primary" : "secondary"}>
                        {action.label}
                      </ButtonLink>
                    ))}
                  </div>
                )
              }
            />
          </Card>
        )}
      </DashboardSignalsContext.Provider>

      <Sheet
        open={editing}
        onOpenChange={setEditing}
        title="配置卡片"
        width="sm"
      >
        {catalog.isPending ? (
          <Skeleton className="h-40" />
        ) : catalog.isError ? (
          <Notice tone="danger" title="配置加载失败">
            {catalog.error.message}
          </Notice>
        ) : catalog.data ? (
          <LayoutEditor key={JSON.stringify(catalog.data.widgets)} widgets={catalog.data.widgets} onSaved={() => setEditing(false)} />
        ) : null}
      </Sheet>
    </div>
  );
}

function SummaryTile({ id, summary }: { id: string; summary: OverviewSummary }) {
  const Icon = widgetMetaRegistry[id]?.icon;
  return (
    <li>
      <Link to={summary.to} className="overview-tile focus-ring">
        <span className="overview-tile-head">
          {Icon && (
            <span className="overview-tile-icon" aria-hidden="true">
              <Icon size={14} />
            </span>
          )}
          <span className="flex-1">{summary.title}</span>
          <ChevronRight size={14} className="muted-icon" aria-hidden="true" />
        </span>
        <span className="overview-tile-value">
          <b>{summary.value}</b>
          <span>{summary.unit}</span>
        </span>
        {summary.detail && <span className="overview-tile-detail">{summary.detail}</span>}
      </Link>
    </li>
  );
}

function DashboardCard({ widget }: { widget: Widget }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const Renderer = widgetRegistry[widget.widgetKind];
  const Icon = widgetMetaRegistry[widget.widgetKind]?.icon;
  return (
    <section className={`dashboard-widget widget-${widget.size}`} aria-label={widget.title}>
      <header className="dashboard-widget-head">
        <h2>
          {Icon && <Icon size={14} />}
          {widget.title}
        </h2>
        <div className="dashboard-widget-meta" ref={setSlot} />
      </header>
      <div className="widget-body">
        <WidgetHeaderSlotContext.Provider value={slot}>
          <WidgetBoundary title={widget.title}>
            <Suspense fallback={<Skeleton className="h-32" />}>
              {Renderer ? (
                <Renderer widget={widget} />
              ) : (
                <Notice tone="warning" title="组件不可用">
                  {widget.widgetKind}
                </Notice>
              )}
            </Suspense>
          </WidgetBoundary>
        </WidgetHeaderSlotContext.Provider>
      </div>
    </section>
  );
}

const SIZE_OPTIONS = [
  { value: "small", label: "小" },
  { value: "medium", label: "中" },
  { value: "large", label: "大" },
];

function LayoutEditor({ widgets, onSaved }: { widgets: ConfigurableWidget[]; onSaved: () => void }) {
  const [items, setItems] = useState(widgets);
  const client = useQueryClient();
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const save = useMutation({
    mutationFn: () =>
      api("/api/dashboard/layout", {
        method: "PUT",
        body: JSON.stringify({ items: items.map((item, order) => ({ id: item.id, visible: item.visible, size: item.size, order })) }),
      }),
    onSuccess: async () => {
      await refresh();
      toast.success("总览配置已保存");
      onSaved();
    },
    onError: (err) => toast.error(err.message),
  });
  const reset = useMutation({
    mutationFn: () => api("/api/dashboard/layout", { method: "DELETE", body: "{}" }),
    onSuccess: async () => {
      await refresh();
      toast.success("已恢复默认");
      onSaved();
    },
    onError: (err) => toast.error(err.message),
  });
  const busy = save.isPending || reset.isPending;
  function move(index: number, delta: number) {
    setItems((current) => {
      const next = [...current];
      const item = next.splice(index, 1)[0];
      if (item) next.splice(index + delta, 0, item);
      return next;
    });
  }
  return (
    <fieldset disabled={busy} className="space-y-4">
      <legend className="sr-only">总览卡片</legend>
      <div>
        {items.map((item, index) => (
          <div key={item.id} className="layout-row">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Checkbox
                checked={item.visible}
                onChange={(visible) => setItems(items.map((value) => (value.id === item.id ? { ...value, visible } : value)))}
              >
                {item.title}
              </Checkbox>
              {!item.enabled && <Badge>已停用</Badge>}
            </div>
            {item.widgetKind === TILE_ONLY ? (
              <span className="layout-size-tile">概况</span>
            ) : (
              <Select
                className="layout-size"
                aria-label={`${item.title}尺寸`}
                value={item.size}
                options={SIZE_OPTIONS}
                onValueChange={(size) =>
                  setItems(items.map((value) => (value.id === item.id ? { ...value, size: size as ConfigurableWidget["size"] } : value)))
                }
              />
            )}
            <div className="flex items-center">
              <Button variant="ghost" size="icon" disabled={index === 0} aria-label={`${item.title}上移`} onClick={() => move(index, -1)}>
                <ArrowUp size={14} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                disabled={index === items.length - 1}
                aria-label={`${item.title}下移`}
                onClick={() => move(index, 1)}
              >
                <ArrowDown size={14} />
              </Button>
            </div>
          </div>
        ))}
      </div>
      <div className="settings-dialog-footer">
        <Button variant="ghost" size="sm" type="button" className="mr-auto" onClick={() => reset.mutate()} disabled={busy}>
          恢复默认
        </Button>
        <Button size="sm" variant="secondary" type="button" onClick={onSaved} disabled={busy}>
          取消
        </Button>
        <Button size="sm" type="button" onClick={() => save.mutate()} disabled={busy}>
          {save.isPending ? "保存中…" : "保存"}
        </Button>
      </div>
    </fieldset>
  );
}

class WidgetBoundary extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <Notice tone="danger" title={`${this.props.title}显示失败`} />
    ) : (
      this.props.children
    );
  }
}
