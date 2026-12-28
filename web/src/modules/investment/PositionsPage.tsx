import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, RefreshCw } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { PageHeader } from "../../components/ui/PageHeader";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/States";
import { cn } from "../../shared/cn";
import { formatDateTime, formatSignedPct, formatSignedUSD, formatUSD } from "../../shared/format";
import { BrokerGate } from "./BrokerGate";
import { usePositions } from "./queries";

const ALL = "all";
const signClass = (value: number | null) => (value === null ? undefined : value > 0 ? "pnl-up" : value < 0 ? "pnl-down" : undefined);
const qty = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const sum = (values: (number | null)[]) =>
  values.some((value) => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);
const usd = (value: number | null) => (value === null ? "—" : formatUSD(value));
const signed = (value: number | null) => (value === null ? "—" : formatSignedUSD(value));

type SortKey = "symbol" | "marketValue" | "dayPnl" | "unrealizedPnl";

export default function PositionsPage() {
  const positions = usePositions();
  const [selectedAccount, setAccount] = useState(ALL);
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "marketValue", dir: "desc" });

  const accounts = positions.data?.accounts ?? [];
  const account = accounts.some((item) => item.accountHash === selectedAccount) ? selectedAccount : ALL;
  const selected = accounts.filter((item) => account === ALL || item.accountHash === account);
  const filteredRows = useMemo(
    () => (positions.data?.items ?? []).filter((item) => account === ALL || item.accountHash === account),
    [positions.data?.items, account],
  );
  const marketValue = sum(selected.map((item) => item.invested));
  const totals = {
    netWorth: sum(selected.map((item) => item.netWorth)),
    cash: sum(selected.map((item) => item.cash)),
    day: sum(selected.map((item) => item.dayPnl)),
    open: sum(filteredRows.map((item) => item.unrealizedPnl)),
  };

  const rows = useMemo(() => {
    const mult = sort.dir === "asc" ? 1 : -1;
    return [...filteredRows].sort((a, b) => {
      if (sort.key === "symbol") return a.symbol.localeCompare(b.symbol) * mult;
      const av = a[sort.key] ?? -Infinity;
      const bv = b[sort.key] ?? -Infinity;
      return (av - bv) * mult;
    });
  }, [filteredRows, sort]);

  function toggleSort(key: SortKey) {
    setSort((current) =>
      current.key === key ? { key, dir: current.dir === "desc" ? "asc" : "desc" } : { key, dir: key === "symbol" ? "asc" : "desc" },
    );
  }

  const retry = <Button variant="secondary" size="sm" onClick={() => positions.refetch()}>重试</Button>;

  return (
    <div className="page page-constrained positions-page">
      <PageHeader
        title="持仓"
        action={
          <>
            {accounts.length > 1 && (
              <Select
                aria-label="账户"
                className="w-40"
                value={account}
                onValueChange={setAccount}
                options={[{ value: ALL, label: "全部账户" }, ...accounts.map((item) => ({ value: item.accountHash, label: item.label }))]}
              />
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={positions.isFetching}
              title={positions.data?.updatedAt ? `更新于 ${formatDateTime(positions.data.updatedAt, { seconds: true })}` : undefined}
              onClick={() => positions.refetch()}
            >
              <RefreshCw size={14} />
              刷新
            </Button>
          </>
        }
      />

      {positions.isPending ? (
        <Skeleton className="h-64" />
      ) : positions.isError ? (
        <Notice tone="danger" title="持仓加载失败" action={retry}>
          {positions.error.message}
        </Notice>
      ) : (
        <BrokerGate status={positions.data.status} message={positions.data.message} onRetry={() => positions.refetch()}>
          <dl className="stat-strip">
            <Stat label="账户总值" value={usd(totals.netWorth)} />
            <Stat label="持仓市值" value={usd(marketValue)} />
            <Stat label="现金" value={usd(totals.cash)} />
            <Stat label="今日盈亏" value={signed(totals.day)} tone={totals.day} />
            <Stat label="持仓盈亏" value={signed(totals.open)} tone={totals.open} />
          </dl>
          <Card className="data-table-card">
            {rows.length === 0 ? (
              <EmptyState title="暂无持仓" />
            ) : (
              <div className="data-table-scroll" tabIndex={0} aria-label="持仓表格">
                <table className="data-table">
                  <thead>
                    <tr>
                      <SortHeader label="代码" active={sort.key === "symbol"} dir={sort.dir} onClick={() => toggleSort("symbol")} />
                      <th scope="col" className="num">数量</th>
                      <th scope="col" className="num">均价</th>
                      <th scope="col" className="num">现价</th>
                      <SortHeader
                        label="市值"
                        num
                        active={sort.key === "marketValue"}
                        dir={sort.dir}
                        onClick={() => toggleSort("marketValue")}
                      />
                      <SortHeader
                        label="今日盈亏"
                        num
                        active={sort.key === "dayPnl"}
                        dir={sort.dir}
                        onClick={() => toggleSort("dayPnl")}
                      />
                      <SortHeader
                        label="持仓盈亏"
                        num
                        active={sort.key === "unrealizedPnl"}
                        dir={sort.dir}
                        onClick={() => toggleSort("unrealizedPnl")}
                      />
                      <th scope="col" className="num">占比</th>
                      {account === ALL && accounts.length > 1 && <th scope="col">账户</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((position) => {
                      const weight =
                        position.marketValue !== null && marketValue !== null && marketValue !== 0
                          ? (position.marketValue / marketValue) * 100
                          : null;
                      return (
                        <tr key={position.accountHash + ":" + position.symbol}>
                          <th scope="row">
                            <Link className="symbol-link focus-ring" to={"/investment?symbol=" + encodeURIComponent(position.symbol)}>
                              {position.symbol}
                            </Link>
                            {position.description && <span className="data-table-sub">{position.description}</span>}
                          </th>
                          <td className="num">{position.quantity === null ? "—" : qty.format(position.quantity)}</td>
                          <td className="num">{usd(position.averagePrice)}</td>
                          <td className="num">{usd(position.lastPrice)}</td>
                          <td className="num">{usd(position.marketValue)}</td>
                          <td className={cn("num", signClass(position.dayPnl))}>
                            {signed(position.dayPnl)}
                            {position.dayPnlPct !== null && (
                              <span className="data-table-sub">{formatSignedPct(position.dayPnlPct)}</span>
                            )}
                          </td>
                          <td className={cn("num", signClass(position.unrealizedPnl))}>{signed(position.unrealizedPnl)}</td>
                          <td className="num">{weight === null ? "—" : weight.toFixed(1) + "%"}</td>
                          {account === ALL && accounts.length > 1 && <td>{position.accountLabel}</td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </BrokerGate>
      )}
    </div>
  );
}

function SortHeader({
  label,
  num = false,
  active,
  dir,
  onClick,
}: {
  label: string;
  num?: boolean;
  active: boolean;
  dir: "asc" | "desc";
  onClick: () => void;
}) {
  return (
    <th scope="col" className={num ? "num" : undefined} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="data-table-sort focus-ring" onClick={onClick}>
        <span>{label}</span>
        {active && (dir === "asc" ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)}
      </button>
    </th>
  );
}

function Stat({ label, value, tone = null }: { label: string; value: string; tone?: number | null }) {
  return (
    <div className="stat-tile">
      <dt>{label}</dt>
      <dd className={signClass(tone)}>{value}</dd>
    </div>
  );
}
