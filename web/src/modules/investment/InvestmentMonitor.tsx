import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "../../components/ui/Badge";
import { Button, ButtonLink } from "../../components/ui/Button";
import { Card, CardHeader } from "../../components/ui/Card";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Dialog } from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { PageHeader } from "../../components/ui/PageHeader";
import { Skeleton } from "../../components/ui/States";
import { Switch } from "../../components/ui/Switch";
import { useConfirmDelete } from "../../components/ui/useConfirmDelete";
import { useTelegramRecipient } from "../../features/settings/queries";
import { cn } from "../../shared/cn";
import { formatDateTime } from "../../shared/format";
import { moduleQueryKey } from "../../shared/queryKeys";
import { deletePriceRule, savePriceRule, useMarketDataStatus, usePriceHistory, usePriceMonitor } from "./queries";
import type { PriceRule, PriceRuleInput } from "./schema";

const states = {
  idle: "",
  waiting: "等待检查",
  monitoring: "运行中",
  closed: "非交易时段",
  error: "异常",
  stale: "已中断",
};
const time = (value: string | null) => (value ? formatDateTime(value, { seconds: false }) : "—");
const percent = (value: number | null) => (value === null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`);
const price = (value: number | null) =>
  value === null ? "—" : value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const signClass = (value: number | null) => (value === null ? undefined : value > 0 ? "pnl-up" : value < 0 ? "pnl-down" : undefined);

export function InvestmentMonitor() {
  const monitor = usePriceMonitor();
  const market = useMarketDataStatus();
  const needsAuth = Boolean(market.data && (!market.data.schwabConnected || market.data.reauthorizationRequired));
  const history = usePriceHistory();
  const telegram = useTelegramRecipient();
  const client = useQueryClient();
  const [editing, setEditing] = useState<PriceRule | "new" | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const refresh = () => client.invalidateQueries({ queryKey: moduleQueryKey("investment") });

  const toggle = useMutation({
    mutationFn: savePriceRule,
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: deletePriceRule,
    onSuccess: async () => {
      await refresh();
      toast.success("监控规则已删除");
    },
    onError: (error) => toast.error(error.message),
  });
  const deletion = useConfirmDelete<PriceRule>({
    title: "删除监控规则",
    description: (target) => `删除 ${target.symbol} 规则？`,
    onConfirm: (target) => remove.mutateAsync(target.id),
    fallbackFocus: () => addButton.current,
  });

  const data = monitor.data;
  const statusTone =
    needsAuth
      ? "warning"
      : data?.status === "error" || data?.status === "stale"
        ? "danger"
        : data?.status === "monitoring"
          ? "info"
          : "neutral";

  return (
    <div className="space-y-3" aria-label="价格监控">
      <PageHeader
        title="价格监控"
        leading={
          !monitor.isPending && data && (needsAuth || data.status !== "idle") ? (
            <Badge tone={statusTone}>{needsAuth ? "待授权" : states[data.status]}</Badge>
          ) : undefined
        }
        action={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={monitor.isFetching}
              title={data?.checkedAt ? `最近检查 ${time(data.checkedAt)}` : undefined}
              onClick={() => {
                void refresh();
              }}
            >
              <RefreshCw size={14} />
              刷新
            </Button>
            <Button ref={addButton} size="sm" onClick={() => setEditing("new")}>
              <Plus size={14} />
              添加规则
            </Button>
          </>
        }
      />

      {needsAuth && (
        <Notice
          tone="warning"
          title="监控待授权"
          action={
            <ButtonLink size="sm" variant="secondary" to="/settings?tab=modules&module=investment">
              连接 Schwab
            </ButtonLink>
          }
        />
      )}
      {(monitor.isError || data?.lastError) && (
        <Notice tone="danger" title="监控状态异常">
          {monitor.error?.message || data?.lastError}
        </Notice>
      )}
      {telegram.data?.enabled && telegram.data.status.lastError && (
        <Notice tone="danger" title="Telegram 推送异常">
          {telegram.data.status.lastError}
        </Notice>
      )}

      <Card className="data-table-card">
        <CardHeader title="监控规则" />
        {monitor.isPending && <Skeleton className="m-3 h-24" />}
        {data?.items.length === 0 && <EmptyState title="暂无监控规则" />}
        {data && data.items.length > 0 && (
          <div className="data-table-scroll" tabIndex={0} aria-label="监控规则表格">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">标的</th>
                  <th scope="col">条件</th>
                  <th scope="col" className="num">现价</th>
                  <th scope="col" className="num">涨跌幅</th>
                  <th scope="col" className="num">昨收</th>
                  <th scope="col">行情时间</th>
                  <th scope="col">状态</th>
                  <th scope="col" className="num">操作</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((rule) => (
                  <tr key={rule.id}>
                    <th scope="row">
                      <Link className="symbol-link focus-ring" to={`/investment?symbol=${encodeURIComponent(rule.symbol)}`}>
                        {rule.symbol}
                      </Link>
                      {rule.enabled && rule.lastError && (
                        <span className="data-table-sub text-[var(--danger)]" title={rule.lastError}>
                          {rule.lastError}
                        </span>
                      )}
                    </th>
                    <td>
                      <Badge tone={rule.direction === "up" ? "danger" : "success"}>
                        {rule.direction === "up" ? "上涨" : "下跌"} {rule.thresholdPercent}%
                      </Badge>
                    </td>
                    <td className="num">{price(rule.price)}</td>
                    <td className={cn("num", signClass(rule.changePercent))}>{percent(rule.changePercent)}</td>
                    <td className="num">{price(rule.previousClose)}</td>
                    <td className="text-[var(--muted)]">{time(rule.quoteAt)}</td>
                    <td>
                      <Switch
                        label={`启用 ${rule.symbol}`}
                        checked={rule.enabled}
                        disabled={toggle.isPending}
                        onChange={(enabled) =>
                          toggle.mutate({
                            id: rule.id,
                            symbol: rule.symbol,
                            direction: rule.direction,
                            thresholdPercent: rule.thresholdPercent,
                            enabled,
                          })
                        }
                      />
                    </td>
                    <td className="num">
                      <div className="inline-flex items-center gap-0.5">
                        <Button size="icon" variant="ghost" aria-label={`编辑 ${rule.symbol}`} onClick={() => setEditing(rule)}>
                          <Pencil size={14} />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`删除 ${rule.symbol}`}
                          onClick={(event) => deletion.request(rule, event.currentTarget)}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="触发记录" />
        {history.isPending && <Skeleton className="m-3 h-20" />}
        {history.isError && (
          <Notice className="m-3" tone="danger" title="触发记录读取失败">
            {history.error.message}
          </Notice>
        )}
        {history.data?.pages[0]?.items.length === 0 && <EmptyState title="暂无触发记录" />}
        {history.data && history.data.pages[0]?.items.length ? (
          <div className="divide-y divide-[var(--hair)] hover-rows">
            {history.data.pages
              .flatMap((page) => page.items)
              .map((item) => (
                <div key={item.id} className="trow">
                  <div className="nm">
                    <b>
                      {item.symbol} {item.direction === "up" ? "上涨" : "下跌"} {item.thresholdPercent}%
                    </b>
                    <small>
                      实际 {percent(item.changePercent)} · {price(item.price)} USD
                    </small>
                  </div>
                  <div className="rt">
                    <span>{time(item.triggeredAt)}</span>
                  </div>
                </div>
              ))}
          </div>
        ) : null}
        {history.hasNextPage && (
          <div className="flex justify-center border-t border-[var(--hair)] p-3">
            <Button
              variant="secondary"
              size="sm"
              disabled={history.isFetchingNextPage}
              onClick={() => {
                void history.fetchNextPage();
              }}
            >
              {history.isFetchingNextPage ? "加载中…" : "加载更多"}
            </Button>
          </div>
        )}
      </Card>

      <Dialog
        open={editing !== null}
        title={editing === "new" ? "添加监控规则" : "编辑监控规则"}
        size="sm"
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        onCloseAutoFocus={() => addButton.current?.focus()}
      >
        {editing !== null && (
          <RuleForm
            key={typeof editing === "string" ? editing : editing.id}
            rule={editing === "new" ? undefined : editing}
            onClose={() => setEditing(null)}
            onSaved={refresh}
          />
        )}
      </Dialog>

      <ConfirmDialog {...deletion.dialogProps} />
    </div>
  );
}

function RuleForm({ rule, onClose, onSaved }: { rule?: PriceRule; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const [symbol, setSymbol] = useState(rule?.symbol ?? "");
  const [direction, setDirection] = useState<PriceRuleInput["direction"]>(rule?.direction ?? "up");
  const [threshold, setThreshold] = useState(String(rule?.thresholdPercent ?? 3));
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const save = useMutation({
    mutationFn: () => savePriceRule({ id: rule?.id, symbol, direction, thresholdPercent: Number(threshold), enabled }),
    onSuccess: async () => {
      await onSaved();
      onClose();
      toast.success("监控规则已保存");
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <fieldset className="form-fields" disabled={save.isPending}>
        <Field label="标的代码">
          <input
            autoFocus
            value={symbol}
            maxLength={15}
            required
            placeholder="AAPL"
            onChange={(event) => setSymbol(event.target.value.toUpperCase())}
          />
        </Field>
        <div className="field-pair">
          <div className="studio-field">
            <span className="studio-field-label">方向</span>
            <div className="flex gap-1.5" role="group" aria-label="涨跌方向">
              <Button
                type="button"
                size="sm"
                className="flex-1"
                variant={direction === "up" ? "primary" : "secondary"}
                aria-pressed={direction === "up"}
                onClick={() => setDirection("up")}
              >
                上涨
              </Button>
              <Button
                type="button"
                size="sm"
                className="flex-1"
                variant={direction === "down" ? "primary" : "secondary"}
                aria-pressed={direction === "down"}
                onClick={() => setDirection("down")}
              >
                下跌
              </Button>
            </div>
          </div>
          <Field label="阈值 %">
            <input
              type="number"
              min="0.01"
              max={direction === "down" ? 100 : 1000}
              step="0.01"
              required
              value={threshold}
              onChange={(event) => setThreshold(event.target.value)}
            />
          </Field>
        </div>
        <label className="inline-switch">
          <Switch label="启用监控规则" checked={enabled} onChange={setEnabled} />
          <span aria-hidden="true">启用</span>
        </label>
      </fieldset>
      <div className="settings-dialog-footer">
        <Button type="button" variant="secondary" size="sm" disabled={save.isPending} onClick={onClose}>
          取消
        </Button>
        <Button size="sm" disabled={save.isPending}>
          {save.isPending ? "保存中…" : "保存"}
        </Button>
      </div>
    </form>
  );
}
