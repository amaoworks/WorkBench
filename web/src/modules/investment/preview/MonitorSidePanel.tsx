import { BellPlus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, ButtonAnchor } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { Notice } from "../../../components/ui/Notice";
import { Switch } from "../../../components/ui/Switch";
import { useConfirmDelete } from "../../../components/ui/useConfirmDelete";
import { api, apiValidated } from "../../../shared/api";
import { priceMonitorSchema, priceRuleSchema, type PriceRule } from "../schema";
import { errorMessage } from "./queries";
import { quoteChange, quotePrice, quoteTone } from "./quoteFormat";

const MONITOR = "/api/modules/investment/monitor";

export type MonitorDraft = { nonce: number; direction: "up" | "down"; threshold: string };

export function MonitorSidePanel({ symbol, onSelectSymbol, draft, needsAuth }: {
  needsAuth: boolean;
  symbol: string; onSelectSymbol(code: string): void; draft?: MonitorDraft;
}) {
  const [rules, setRules] = useState<PriceRule[]>();
  const [statusError, setStatusError] = useState("");
  const [readError, setReadError] = useState("");
  const [formError, setFormError] = useState("");
  const [direction, setDirection] = useState<"up" | "down">(draft?.direction ?? "up");
  const [threshold, setThreshold] = useState(draft?.threshold ?? "3");
  const [appliedNonce, setAppliedNonce] = useState(draft?.nonce);
  if (draft && draft.nonce !== appliedNonce) {
    setAppliedNonce(draft.nonce);
    setDirection(draft.direction);
    setThreshold(draft.threshold);
    setFormError("");
  }
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const addRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const fetchMonitor = () => {
      void apiValidated(MONITOR, priceMonitorSchema, { signal: controller.signal }).then(data => {
        if (controller.signal.aborted) return;
        setRules(data.items);
        setStatusError(data.lastError);
        setReadError("");
      }).catch(failure => {
        if (controller.signal.aborted) return;
        setReadError(errorMessage(failure));
      });
    };
    fetchMonitor();
    const timer = window.setInterval(fetchMonitor, 20_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [attempt]);

  const remove = useConfirmDelete<PriceRule>({
    title: "删除监控规则",
    description: item => `${item.symbol} ${item.direction === "up" ? "上涨" : "下跌"} ≥ ${item.thresholdPercent}%`,
    onConfirm: async item => {
      await api(`${MONITOR}/rules/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      setRules(current => current?.filter(entry => entry.id !== item.id));
    },
    fallbackFocus: () => addRef.current,
  });

  async function createRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const pct = Number(threshold);
    const maxPct = direction === "up" ? 1000 : 100;
    if (!Number.isFinite(pct) || pct <= 0 || pct > maxPct) {
      setFormError(direction === "up" ? "涨幅阈值须在 0.01% – 1000% 之间" : "跌幅阈值须在 0.01% – 100% 之间");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const created = await apiValidated(`${MONITOR}/rules`, priceRuleSchema, {
        method: "POST",
        body: JSON.stringify({ symbol, direction, thresholdPercent: Number(pct.toFixed(2)), enabled: true }),
      });
      setRules(current => current ? [created, ...current] : [created]);
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }

  async function toggleRule(rule: PriceRule, enabled: boolean) {
    setBusyId(rule.id);
    setFormError("");
    try {
      const updated = await apiValidated(`${MONITOR}/rules/${encodeURIComponent(rule.id)}`, priceRuleSchema, {
        method: "PUT",
        body: JSON.stringify({
          symbol: rule.symbol,
          direction: rule.direction,
          thresholdPercent: rule.thresholdPercent,
          enabled,
        }),
      });
      setRules(current => current?.map(entry => entry.id === rule.id ? updated : entry));
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusyId(null);
    }
  }

  const currentRules = rules?.filter(item => item.symbol === symbol) ?? [];
  const otherRules = rules?.filter(item => item.symbol !== symbol) ?? [];

  return (
    <section className="tv-side-panel" aria-label="价格监控">
      <div className="tv-pane-head">
        <strong className="tv-pane-title">价格监控</strong>
        <div className="tv-pane-actions">
          <button
            type="button"
            className="tv-icon-btn"
            title="刷新监控"
            aria-label="刷新监控"
            onClick={() => setAttempt(value => value + 1)}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {needsAuth && <Notice tone="warning" title="监控待授权" action={
        <ButtonAnchor target="_top" size="sm" variant="secondary" href="/settings?tab=modules&module=investment">连接 Schwab</ButtonAnchor>
      } />}
      <form className="tv-monitor-form" onSubmit={createRule}>
        <div className="tv-monitor-head">
          <strong>{symbol}</strong>
          <div className="tv-monitor-dir" role="group" aria-label="监控方向">
            <button
              type="button"
              className="tv-footer-btn"
              aria-pressed={direction === "up"}
              onClick={() => setDirection("up")}
            >
              上涨
            </button>
            <button
              type="button"
              className="tv-footer-btn"
              aria-pressed={direction === "down"}
              onClick={() => setDirection("down")}
            >
              下跌
            </button>
          </div>
        </div>
        <div className="tv-monitor-input-row">
          <input
            aria-label="涨跌幅阈值(%)"
            type="number"
            step="0.01"
            min="0.01"
            max={direction === "up" ? "1000" : "100"}
            placeholder="阈值 %"
            value={threshold}
            onChange={event => setThreshold(event.target.value)}
            required
          />
          <span className="tv-muted">%</span>
          <Button ref={addRef} type="submit" size="sm" disabled={saving || !symbol}>
            <BellPlus size={13} aria-hidden="true" />
            {saving ? "添加中…" : "添加"}
          </Button>
        </div>
        {formError && <p role="alert" className="pnl-up">{formError}</p>}
      </form>

      <div className="tv-side-scroll">
        {readError && (
          <div className="tv-dock-alert">
            <Notice tone="danger" title="无法读取监控规则" action={
              <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>重试</Button>
            }>{readError}</Notice>
          </div>
        )}
        {statusError && !readError && (
          <div className="tv-dock-alert">
            <Notice tone="warning" title="价格监控暂停">{statusError}</Notice>
          </div>
        )}
        {!rules && !readError && <p className="tv-dock-msg" role="status">正在读取监控规则…</p>}
        {rules && rules.length === 0 && <p className="tv-dock-msg">暂无监控规则</p>}

        {currentRules.length > 0 && (
          <div className="tv-monitor-group">
            <div className="tv-wl-row tv-wl-section">
              <span>当前标的 ({currentRules.length})</span>
            </div>
            <ul aria-label="当前标的监控规则">
              {currentRules.map(rule => (
                <MonitorRuleRow
                  key={rule.id}
                  rule={rule}
                  busy={busyId === rule.id}
                  onSelect={onSelectSymbol}
                  onToggle={next => void toggleRule(rule, next)}
                  onDelete={target => remove.request(rule, target)}
                />
              ))}
            </ul>
          </div>
        )}

        {otherRules.length > 0 && (
          <div className="tv-monitor-group">
            <div className="tv-wl-row tv-wl-section">
              <span>全部规则 ({otherRules.length})</span>
            </div>
            <ul aria-label="其他标的监控规则">
              {otherRules.map(rule => (
                <MonitorRuleRow
                  key={rule.id}
                  rule={rule}
                  busy={busyId === rule.id}
                  onSelect={onSelectSymbol}
                  onToggle={next => void toggleRule(rule, next)}
                  onDelete={target => remove.request(rule, target)}
                />
              ))}
            </ul>
          </div>
        )}
      </div>

      <ConfirmDialog {...remove.dialogProps} />
    </section>
  );
}

function MonitorRuleRow({ rule, busy, onSelect, onToggle, onDelete }: {
  rule: PriceRule; busy: boolean;
  onSelect(code: string): void; onToggle(enabled: boolean): void; onDelete(target: HTMLElement): void;
}) {
  return (
    <li className="tv-monitor-row">
      <div className="tv-monitor-info">
        <div className="tv-monitor-top">
          <button type="button" className="tv-wl-sym" onClick={() => onSelect(rule.symbol)}>{rule.symbol}</button>
          <span className={rule.direction === "up" ? "pnl-up tv-num" : "pnl-down tv-num"}>
            {rule.direction === "up" ? "涨 ≥ " : "跌 ≥ "}{rule.thresholdPercent}%
          </span>
        </div>
        <div className="tv-monitor-meta tv-num">
          {rule.price != null ? (
            <>
              <span>{quotePrice(rule.price)}</span>
              <span className={quoteTone(rule.changePercent)}>{quoteChange(rule.changePercent, true)}</span>
            </>
          ) : (
            <span className="tv-muted">{rule.lastError || "等待常规时段行情"}</span>
          )}
        </div>
      </div>
      <div className="tv-monitor-ops">
        <Switch
          checked={rule.enabled}
          disabled={busy}
          label={`启用 ${rule.symbol} 监控`}
          onChange={onToggle}
        />
        <button
          type="button"
          className="tv-icon-btn"
          aria-label={`删除 ${rule.symbol} 监控`}
          onClick={event => onDelete(event.currentTarget)}
        >
          <Trash2 size={13} />
        </button>
      </div>
    </li>
  );
}
