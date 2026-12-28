import { useId, useState } from "react";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/States";
import { Tabs } from "../../components/ui/Tabs";
import { formatUSD } from "../../shared/format";
import { useNetWorthHistory } from "./queries";
import { netWorthSeries } from "./netWorthSeries";

const RANGES = [
  { id: "1m", label: "1 月" },
  { id: "3m", label: "3 月" },
  { id: "1y", label: "1 年" },
  { id: "all", label: "全部" },
] as const;

export function NetWorthHistory() {
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("1m");
  const [account, setAccount] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const history = useNetWorthHistory(range, account);
  const id = useId();
  const points = history.data?.points ?? [];
  const chart = netWorthSeries(points);
  const coverageChanged =
    new Set(points.filter((point) => point.netWorth !== null).map((point) => [...point.accountHashes].sort().join(","))).size > 1;
  return (
    <section className="mt-4 min-w-0 border-t border-[var(--hair)] pt-3" aria-labelledby={id}>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="m-0 text-[13px] font-semibold text-[var(--heading)]">
          净值历史
        </h3>
        <Tabs label="净值时间范围" value={range} onChange={setRange} items={RANGES} />
      </div>
      {(account !== "" || (history.data?.accounts.length ?? 0) > 1) && (
        <Select
          aria-label="净值账户"
          className="mb-3 w-44"
          value={account || "all"}
          onValueChange={(value) => setAccount(value === "all" ? "" : value)}
          options={[
            { value: "all", label: "全部账户" },
            ...(history.data?.accounts ?? (account ? [account] : [])).map((hash, index) => ({
              value: hash,
              label: history.data?.accountLabels[hash] || `账户 ${index + 1}`,
            })),
          ]}
        />
      )}
      {history.isPending ? (
        <Skeleton className="h-36" />
      ) : history.isError ? (
        <Notice
          tone="danger"
          title="净值历史加载失败"
          action={
            <Button variant="secondary" size="sm" onClick={() => history.refetch()}>
              重试
            </Button>
          }
        >
          {history.error.message}
        </Notice>
      ) : history.data.status !== "ready" ? (
        <Notice title={history.data.message ?? "净值历史暂不可用"} />
      ) : chart.dots.length === 0 ? (
        <EmptyState title="暂无净值记录" />
      ) : (
        <>
          <svg viewBox="0 0 600 180" className="block w-full text-[var(--brand)]" role="img" aria-labelledby={id + "-chart"}>
            <title id={id + "-chart"}>
              账户净值（USD），{points[0]?.day} 至 {points.at(-1)?.day}
            </title>
            {chart.paths.map((path, index) => (
              <path key={index} d={path} fill="none" stroke="currentColor" strokeWidth="2" />
            ))}
            {chart.dots.map((dot) => (
              <circle key={dot.day} cx={dot.x} cy={dot.y} r="3" fill="currentColor">
                <title>{dot.day + "：" + formatUSD(dot.value)}</title>
              </circle>
            ))}
          </svg>
          <div className="flex flex-wrap justify-between gap-2 text-[11.5px] text-[var(--muted)]">
            <span>{points[0]?.day}</span>
            <span>
              {formatUSD(chart.min)} — {formatUSD(chart.max)}
            </span>
            <span>{points.at(-1)?.day}</span>
          </div>
          {coverageChanged && <p className="mt-1.5 text-[11.5px] text-[var(--muted)]">账户范围变动，曲线已分段</p>}
          <div className="mt-2.5 text-[12px]">
            <button
              type="button"
              className="focus-ring cursor-pointer text-[var(--muted)] hover:text-[var(--heading)]"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? "收起明细" : "每日明细"}
            </button>
            {detailsOpen && (
              <div className="data-table-scroll mt-2">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">日期</th>
                      <th scope="col">账户数</th>
                      <th scope="col" className="num">净值 (USD)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {points.map((point) => (
                      <tr key={point.day}>
                        <th scope="row">{point.day}</th>
                        <td>{point.accountHashes.length}</td>
                        <td className="num">{point.netWorth === null ? "—" : formatUSD(point.netWorth)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
