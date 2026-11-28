import * as Dialog from "@radix-ui/react-dialog";
import {
  Activity, AlignJustify, ArrowUpRight, Crosshair, Eye, EyeOff, Layers, Magnet, Minus,
  Pencil, Plus, Ruler, Square, Trash2, TrendingUp, X,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { useConfirmDelete } from "../../../components/ui/useConfirmDelete";
import { ImportLayout } from "./ImportLayout";
import {
  drawingNames, drawingSchema, indicatorNames, indicatorSchema, indicatorSummary, layoutID, maxDrawings, maxIndicators,
  type Anchor, type Drawing, type Indicator, type PreviewLayout,
} from "./layoutSchema";

type PresetTemplate = {
  kind: Indicator["kind"];
  label: string;
  keywords: string;
  create(): Indicator;
};

const indicatorPresets: ReadonlyArray<PresetTemplate> = [
  {
    kind: "ma", label: "MA (20) · 移动平均线", keywords: "ma sma 均线 移动平均",
    create: () => ({ id: layoutID(), kind: "ma", length: 20, color: "#2962ff" }),
  },
  {
    kind: "ema", label: "EMA (20) · 指数均线", keywords: "ema 指数 均线",
    create: () => ({ id: layoutID(), kind: "ema", length: 20, color: "#f59e0b" }),
  },
  {
    kind: "boll", label: "BOLL (20, 2) · 布林带", keywords: "boll bollinger 布林带",
    create: () => ({ id: layoutID(), kind: "boll", length: 20, mult: 2, color: "#8b5cf6" }),
  },
  {
    kind: "vwap", label: "VWAP · 成交量加权均价", keywords: "vwap 成交量 加权",
    create: () => ({ id: layoutID(), kind: "vwap", color: "#06b6d4" }),
  },
  {
    kind: "rsi", label: "RSI (14) · 相对强弱指标", keywords: "rsi 强弱",
    create: () => ({ id: layoutID(), kind: "rsi", length: 14, color: "#a855f7" }),
  },
  {
    kind: "macd", label: "MACD (12, 26, 9)", keywords: "macd 异同",
    create: () => ({ id: layoutID(), kind: "macd", fast: 12, slow: 26, signal: 9, color: "#2962ff" }),
  },
];

const colorSwatches = ["#2962ff", "#f23645", "#089981", "#f59e0b", "#a855f7", "#787b86"] as const;

function IndicatorEditor({ item, onSave, onCancel }: {
  item?: Indicator; onSave(item: Indicator): void; onCancel(): void;
}) {
  const [kind, setKind] = useState<Indicator["kind"]>(item?.kind ?? "ma");
  const [error, setError] = useState("");
  const terms = item?.kind === "macd" ? item : { fast: 12, slow: 26, signal: 9 };
  const bollTerms = item?.kind === "boll" ? item : { length: 20, mult: 2 };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const base = {
      id: item?.id ?? layoutID(),
      kind,
      color: fields.get("color"),
      ...(item?.visible === false ? { visible: false } : {}),
    };
    let payload: unknown;
    if (kind === "macd") {
      payload = { ...base, fast: Number(fields.get("fast")), slow: Number(fields.get("slow")), signal: Number(fields.get("signal")) };
    } else if (kind === "boll") {
      payload = { ...base, length: Number(fields.get("length")), mult: Number(fields.get("mult")) };
    } else if (kind === "vwap") {
      payload = base;
    } else {
      payload = { ...base, length: Number(fields.get("length")) };
    }
    const parsed = indicatorSchema.safeParse(payload);
    if (parsed.success) onSave(parsed.data);
    else setError("检查指标参数，MACD 快线周期须小于慢线。");
  }

  return (
    <form className="preview-tool-form" onSubmit={submit}>
      <label>指标
        <select value={kind} onChange={event => {
          const val = event.target.value;
          if (val === "ma" || val === "ema" || val === "boll" || val === "vwap" || val === "rsi" || val === "macd") setKind(val);
        }}>
          {Object.entries(indicatorNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      {kind === "macd" && <>
        <label>快线周期 <input name="fast" type="number" min="1" max="500" defaultValue={terms.fast} required /></label>
        <label>慢线周期 <input name="slow" type="number" min="1" max="500" defaultValue={terms.slow} required /></label>
        <label>信号周期 <input name="signal" type="number" min="1" max="500" defaultValue={terms.signal} required /></label>
      </>}
      {kind === "boll" && <>
        <label>周期 <input name="length" type="number" min="1" max="500" defaultValue={bollTerms.length} required /></label>
        <label>标准差倍数 <input name="mult" type="number" step="0.1" min="0.1" max="10" defaultValue={bollTerms.mult} required /></label>
      </>}
      {(kind === "ma" || kind === "ema" || kind === "rsi") && (
        <label>指标周期
          <input key={kind} name="length" type="number" min="1" max="500" required
            defaultValue={item && "length" in item && item.kind === kind ? item.length : kind === "rsi" ? 14 : 20} />
        </label>
      )}
      <label>指标颜色 <input name="color" type="color" defaultValue={item?.color ?? "#2962ff"} /></label>
      {error && <p role="alert" className="pnl-up">{error}</p>}
      <div className="preview-row-controls">
        <Button type="submit" size="sm">保存指标</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>取消</Button>
      </div>
    </form>
  );
}

function DrawingEditor({ item, onSave, onCancel }: { item: Drawing; onSave(item: Drawing): void; onCancel(): void }) {
  const [error, setError] = useState("");
  const intraday = !["1D", "1W", "1M"].includes(item.resolution);
  function stamp(point: Anchor) {
    return new Date(point.time * 1000).toISOString().slice(0, intraday ? 16 : 10);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const points = item.points.map((_, index) => {
      const price = Number(fields.get("price" + index));
      if (item.kind === "horizontal") return { price };
      const value = fields.get("time" + index);
      const time = typeof value === "string" ? Date.parse(value + (intraday ? "Z" : "T00:00:00Z")) / 1000 : NaN;
      return { price, time };
    });
    const parsed = drawingSchema.safeParse({
      ...item, points, color: fields.get("color"), width: Number(fields.get("width")), style: fields.get("style"),
      ...(item.kind === "fib" ? { reverse: fields.has("reverse") } : {}),
    });
    if (parsed.success) onSave(parsed.data);
    else setError("检查画线价格、线宽和两个锚点。");
  }
  return (
    <form className="preview-tool-form" onSubmit={submit}>
      {item.points.map((point, i) => (
        <div key={i} className="preview-tool-form">
          {"time" in point && (
            <label>锚点 {i + 1} UTC
              <input name={"time" + i} type={intraday ? "datetime-local" : "date"} defaultValue={stamp(point)} required />
            </label>
          )}
          <label>{item.kind === "horizontal" ? "画线价格" : "价格 " + (i + 1)}
            <input name={"price" + i} type="number" step="any" defaultValue={point.price} required />
          </label>
        </div>
      ))}
      <label>画线颜色 <input name="color" type="color" defaultValue={item.color} /></label>
      <label>画线宽度 <input name="width" type="number" min="1" max="4" defaultValue={item.width} required /></label>
      <label>线型
        <select name="style" defaultValue={item.style}>
          <option value="solid">实线</option>
          <option value="dashed">虚线</option>
          <option value="dotted">点线</option>
        </select>
      </label>
      {item.kind === "fib" && (
        <label className="preview-row-controls">
          <input name="reverse" type="checkbox" defaultChecked={item.reverse} />反转比例
        </label>
      )}
      {error && <p role="alert" className="pnl-up">{error}</p>}
      <div className="preview-row-controls">
        <Button type="submit" size="sm">保存画线</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>取消</Button>
      </div>
    </form>
  );
}

export function IndicatorsDialog({ layout, onSave, disabled, open, onOpenChange, editingId, onEditingIdChange }: {
  layout: PreviewLayout | undefined; onSave(layout: PreviewLayout): void; disabled?: boolean;
  open: boolean; onOpenChange(next: boolean): void;
  editingId: string | "new" | null; onEditingIdChange(id: string | "new" | null): void;
}) {
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const remove = useConfirmDelete<{ id: string; name: string }>({
    title: "删除技术指标",
    description: item => item.name,
    onConfirm: async item => {
      if (!layout) return;
      onSave({ ...layout, indicators: layout.indicators.filter(value => value.id !== item.id) });
      if (editingId === item.id) onEditingIdChange(null);
    },
    fallbackFocus: () => trigger.current,
  });

  const count = layout?.indicators.length ?? 0;
  const editingItem = editingId && editingId !== "new"
    ? layout?.indicators.find(item => item.id === editingId)
    : undefined;
  const filteredPresets = indicatorPresets.filter(preset => {
    const q = query.trim().toLowerCase();
    return !q || preset.label.toLowerCase().includes(q) || preset.keywords.includes(q);
  });
  const atLimit = (layout?.indicators.length ?? 0) >= maxIndicators;

  return (
    <>
      <Dialog.Root open={open} onOpenChange={next => { onOpenChange(next); if (!next) { onEditingIdChange(null); setQuery(""); } }}>
        <Dialog.Trigger asChild>
          <button ref={trigger} type="button" className="tv-tool-btn" disabled={disabled || !layout} aria-label="技术指标">
            <Activity size={14} aria-hidden="true" />
            <span>指标</span>
            {count > 0 && <span className="tv-badge-count">{count}</span>}
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="command-overlay tv-overlay" />
          <Dialog.Content className="module-settings-dialog tv-dialog" aria-describedby={undefined}>
            <div className="tv-dialog-head">
              <Dialog.Title>技术指标</Dialog.Title>
              <Dialog.Close asChild>
                <button type="button" className="tv-icon-btn" aria-label="关闭指标面板"><X size={15} /></button>
              </Dialog.Close>
            </div>
            {layout && (
              <>
                <div className="tv-search-form">
                  <input
                    type="search"
                    aria-label="搜索技术指标"
                    placeholder="搜索指标（如 MA / EMA / BOLL / VWAP / RSI / MACD）"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                  />
                  <ImportLayout layout={layout} onImport={onSave} />
                </div>

                {!editingId && (
                  <ul className="tv-obj-list" aria-label="常用指标模板">
                    {filteredPresets.map(preset => (
                      <li key={preset.kind} className="tv-obj-row">
                        <span>{preset.label}</span>
                        <button
                          type="button"
                          className="tv-link-btn"
                          disabled={atLimit}
                          onClick={() => onSave({ ...layout, indicators: [...layout.indicators, preset.create()] })}
                        >
                          <Plus size={12} style={{ display: "inline", verticalAlign: "-2px" }} /> 添加
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {layout.indicators.length > 0 && (
                  <>
                    <div className="tv-dialog-subhead">已添加（{layout.indicators.length}/{maxIndicators}）</div>
                    <ul className="tv-obj-list" aria-label="已添加指标">
                      {layout.indicators.map(item => {
                        const label = indicatorSummary(item);
                        const hidden = item.visible === false;
                        return (
                          <li key={item.id} className="tv-obj-row" data-hidden={hidden ? "true" : undefined}>
                            <span className="preview-row-controls">
                              <span className="tv-study-swatch" style={{ background: item.color }} />
                              <span>{label}</span>
                            </span>
                            <span className="preview-row-controls">
                              <button
                                type="button"
                                className="tv-icon-btn"
                                title={hidden ? "显示指标" : "隐藏指标"}
                                aria-label={(hidden ? "显示 " : "隐藏 ") + label}
                                onClick={() => onSave({
                                  ...layout,
                                  indicators: layout.indicators.map(value => value.id === item.id
                                    ? (hidden ? { ...value, visible: undefined } : { ...value, visible: false })
                                    : value),
                                })}
                              >
                                {hidden ? <EyeOff size={13} /> : <Eye size={13} />}
                              </button>
                              <button
                                type="button"
                                className="tv-icon-btn"
                                aria-label={"编辑 " + label}
                                onClick={() => onEditingIdChange(item.id)}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                className="tv-icon-btn"
                                aria-label={"删除 " + label}
                                onClick={event => remove.request({ id: item.id, name: label }, event.currentTarget)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}

                {(editingId === "new" || editingItem) && (
                  <div style={{ marginTop: 10 }}>
                    <IndicatorEditor
                      key={editingItem?.id ?? "new"}
                      item={editingItem}
                      onCancel={() => onEditingIdChange(null)}
                      onSave={item => {
                        const exists = layout.indicators.some(value => value.id === item.id);
                        const indicators = exists
                          ? layout.indicators.map(value => value.id === item.id ? item : value)
                          : [...layout.indicators, item];
                        onSave({ ...layout, indicators });
                        onEditingIdChange(null);
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <ConfirmDialog {...remove.dialogProps} />
    </>
  );
}

export function SelectedDrawingToolbar({ drawing, onUpdate, onDelete, onClose }: {
  drawing: Drawing; onUpdate(next: Drawing): void; onDelete(): void; onClose(): void;
}) {
  return (
    <div className="tv-draw-toolbar" role="toolbar" aria-label="画线样式">
      <span className="tv-muted" style={{ fontSize: 11 }}>{drawingNames[drawing.kind]}</span>
      <span className="tv-footer-sep" aria-hidden="true" />
      <div className="tv-draw-swatches" role="group" aria-label="画线颜色">
        {colorSwatches.map(hex => (
          <button
            key={hex}
            type="button"
            className="tv-swatch-btn"
            style={{ background: hex }}
            aria-label={"颜色 " + hex}
            aria-pressed={drawing.color.toLowerCase() === hex}
            onClick={() => onUpdate({ ...drawing, color: hex })}
          />
        ))}
      </div>
      <span className="tv-footer-sep" aria-hidden="true" />
      <div className="tv-chart-footer-group" role="group" aria-label="线宽">
        {([1, 2, 3, 4] as const).map(w => (
          <button
            key={w}
            type="button"
            className="tv-footer-btn"
            aria-pressed={drawing.width === w}
            onClick={() => onUpdate({ ...drawing, width: w })}
          >
            {w}px
          </button>
        ))}
      </div>
      <span className="tv-footer-sep" aria-hidden="true" />
      <div className="tv-chart-footer-group" role="group" aria-label="线型">
        {([["solid", "实"], ["dashed", "虚"], ["dotted", "点"]] as const).map(([style, label]) => (
          <button
            key={style}
            type="button"
            className="tv-footer-btn"
            aria-pressed={drawing.style === style}
            onClick={() => onUpdate({ ...drawing, style })}
          >
            {label}
          </button>
        ))}
      </div>
      {drawing.kind === "fib" && (
        <>
          <span className="tv-footer-sep" aria-hidden="true" />
          <button
            type="button"
            className="tv-footer-btn"
            aria-pressed={Boolean(drawing.reverse)}
            onClick={() => onUpdate({ ...drawing, reverse: !drawing.reverse })}
          >
            反转
          </button>
        </>
      )}
      <span className="tv-footer-sep" aria-hidden="true" />
      <button type="button" className="tv-icon-btn pnl-up" title="删除画线 (Delete)" aria-label="删除选中画线" onClick={onDelete}>
        <Trash2 size={13} />
      </button>
      <button type="button" className="tv-icon-btn" title="取消选中" aria-label="取消选中" onClick={onClose}>
        <X size={13} />
      </button>
    </div>
  );
}

const drawingButtons: ReadonlyArray<{ kind: Drawing["kind"]; label: string; Icon: typeof TrendingUp }> = [
  { kind: "trend", label: drawingNames.trend, Icon: TrendingUp },
  { kind: "ray", label: drawingNames.ray, Icon: ArrowUpRight },
  { kind: "horizontal", label: drawingNames.horizontal, Icon: Minus },
  { kind: "rect", label: drawingNames.rect, Icon: Square },
  { kind: "fib", label: drawingNames.fib, Icon: AlignJustify },
];

export function DrawingRail({
  layout, symbol, plotReady, activeKind, measuring, magnet, hideDrawings,
  onSave, onArm, onToggleMeasure, onToggleMagnet, onToggleHideDrawings, onCancelDrawing,
}: {
  layout: PreviewLayout | undefined; symbol: string; plotReady: boolean; activeKind?: Drawing["kind"];
  measuring: boolean; magnet: boolean; hideDrawings: boolean;
  onSave(layout: PreviewLayout): void; onArm(kind: Drawing["kind"]): void;
  onToggleMeasure(): void; onToggleMagnet(): void; onToggleHideDrawings(): void; onCancelDrawing(): void;
}) {
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<Drawing>();
  const objectsBtn = useRef<HTMLButtonElement>(null);
  const clearBtn = useRef<HTMLButtonElement>(null);
  const remove = useConfirmDelete<{ id: string; name: string }>({
    title: "删除画线对象",
    description: item => item.name,
    onConfirm: async item => {
      if (!layout) return;
      onSave({ ...layout, drawings: layout.drawings.filter(value => value.id !== item.id) });
      setEditor(current => current?.id === item.id ? undefined : current);
    },
    fallbackFocus: () => objectsBtn.current,
  });
  const clearAll = useConfirmDelete<string>({
    title: "清空当前标的画线",
    description: code => `删除 ${code} 的全部画线`,
    onConfirm: async code => {
      if (!layout) return;
      onSave({ ...layout, drawings: layout.drawings.filter(value => value.symbol !== code) });
    },
    fallbackFocus: () => clearBtn.current,
  });

  const drawingCount = layout?.drawings.length ?? 0;
  const symbolDrawingCount = layout?.drawings.filter(item => item.symbol === symbol).length ?? 0;

  return (
    <aside className="tv-rail" aria-label="画线工具栏">
      <button
        type="button"
        className="tv-rail-btn"
        title="十字光标"
        aria-label="十字光标"
        aria-pressed={!activeKind && !measuring}
        onClick={onCancelDrawing}
      >
        <Crosshair size={17} />
      </button>
      <div className="tv-rail-sep" />
      {drawingButtons.map(({ kind, label, Icon }) => (
        <button
          key={kind}
          type="button"
          className="tv-rail-btn"
          title={label}
          aria-label={label}
          aria-pressed={activeKind === kind}
          disabled={!plotReady || !layout || drawingCount >= maxDrawings}
          onClick={() => activeKind === kind ? onCancelDrawing() : onArm(kind)}
        >
          <Icon size={17} />
        </button>
      ))}
      <div className="tv-rail-sep" />
      <button
        type="button"
        className="tv-rail-btn"
        title="测距尺"
        aria-label="测距尺"
        aria-pressed={measuring}
        disabled={!plotReady}
        onClick={onToggleMeasure}
      >
        <Ruler size={17} />
      </button>
      <button
        type="button"
        className="tv-rail-btn"
        title={magnet ? "关闭磁铁吸附 (OHLC)" : "开启磁铁吸附 (OHLC)"}
        aria-label="磁铁吸附"
        aria-pressed={magnet}
        onClick={onToggleMagnet}
      >
        <Magnet size={17} />
      </button>
      <button
        type="button"
        className="tv-rail-btn"
        title={hideDrawings ? "显示全部画线" : "隐藏全部画线"}
        aria-label={hideDrawings ? "显示全部画线" : "隐藏全部画线"}
        aria-pressed={hideDrawings}
        disabled={drawingCount === 0}
        onClick={onToggleHideDrawings}
      >
        {hideDrawings ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
      <div className="tv-rail-sep" />
      <Dialog.Root open={open} onOpenChange={next => { setOpen(next); if (!next) setEditor(undefined); }}>
        <Dialog.Trigger asChild>
          <button
            ref={objectsBtn}
            type="button"
            className="tv-rail-btn"
            title="画线对象管理"
            aria-label="画线对象管理"
            aria-expanded={open}
            disabled={!layout}
          >
            <Layers size={17} />
            {drawingCount > 0 && <span className="tv-rail-badge">{drawingCount}</span>}
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="command-overlay tv-overlay" />
          <Dialog.Content className="module-settings-dialog tv-dialog" aria-describedby={undefined}>
            <div className="tv-dialog-head">
              <Dialog.Title>画线对象</Dialog.Title>
              <Dialog.Close asChild>
                <button type="button" className="tv-icon-btn" aria-label="关闭对象列表"><X size={15} /></button>
              </Dialog.Close>
            </div>
            {layout && layout.drawings.length === 0 && <p className="tv-muted">暂无画线，在左侧工具栏选择工具后点击图表锚点绘制。</p>}
            {layout && layout.drawings.length > 0 && (
              <ul className="tv-obj-list" aria-label="图表画线">
                {layout.drawings.map(item => {
                  const name = `${item.symbol} · ${drawingNames[item.kind]} (${item.resolution})`;
                  return (
                    <li key={item.id} className="tv-obj-row">
                      <span className="preview-row-controls">
                        <span className="tv-study-swatch" style={{ background: item.color }} />
                        <span>{name}</span>
                      </span>
                      <span className="preview-row-controls">
                        <button
                          type="button"
                          className="tv-icon-btn"
                          aria-label={"编辑 " + name}
                          onClick={() => setEditor(item)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="tv-icon-btn"
                          aria-label={"删除 " + name}
                          onClick={event => remove.request({ id: item.id, name }, event.currentTarget)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {layout && editor && (
              <div style={{ marginTop: 10 }}>
                <DrawingEditor
                  key={editor.id}
                  item={editor}
                  onCancel={() => setEditor(undefined)}
                  onSave={updated => {
                    onSave({ ...layout, drawings: layout.drawings.map(value => value.id === updated.id ? updated : value) });
                    setEditor(undefined);
                  }}
                />
              </div>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <button
        ref={clearBtn}
        type="button"
        className="tv-rail-btn"
        title={`清空 ${symbol} 画线`}
        aria-label={`清空 ${symbol} 画线`}
        disabled={!layout || symbolDrawingCount === 0}
        onClick={event => clearAll.request(symbol, event.currentTarget)}
      >
        <Trash2 size={16} />
      </button>
      <ConfirmDialog {...remove.dialogProps} />
      <ConfirmDialog {...clearAll.dialogProps} />
    </aside>
  );
}
