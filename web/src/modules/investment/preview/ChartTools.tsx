import * as Dialog from "@radix-ui/react-dialog";
import { Activity, AlignJustify, Crosshair, Layers, Minus, Pencil, Trash2, TrendingUp, X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { useConfirmDelete } from "../../../components/ui/useConfirmDelete";
import { ImportLayout } from "./ImportLayout";
import {
  drawingNames, drawingSchema, indicatorNames, indicatorSchema, indicatorSummary, layoutID, maxDrawings, maxIndicators,
  type Anchor, type Drawing, type Indicator, type PreviewLayout,
} from "./layoutSchema";

type Editor = { kind: "indicator"; item?: Indicator } | { kind: "drawing"; item: Drawing };

function IndicatorEditor({ item, onSave, onCancel }: {
  item?: Indicator; onSave(item: Indicator): void; onCancel(): void;
}) {
  const [kind, setKind] = useState<Indicator["kind"]>(item?.kind ?? "ma");
  const [error, setError] = useState("");
  const terms = item?.kind === "macd" ? item : { fast: 12, slow: 26, signal: 9 };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const base = { id: item?.id ?? layoutID(), kind, color: fields.get("color") };
    const parsed = indicatorSchema.safeParse(kind === "macd" ? {
      ...base, fast: Number(fields.get("fast")), slow: Number(fields.get("slow")), signal: Number(fields.get("signal")),
    } : { ...base, length: Number(fields.get("length")) });
    if (parsed.success) onSave(parsed.data);
    else setError("检查指标周期，MACD 快线周期须小于慢线。");
  }

  return (
    <form className="preview-tool-form" onSubmit={submit}>
      <label>指标
        <select value={kind} onChange={event => {
          const key = Object.keys(indicatorNames).find(name => name === event.target.value);
          if (key === "ma" || key === "rsi" || key === "macd") setKind(key);
        }}>
          {Object.entries(indicatorNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      {kind === "macd" ? <>
        <label>快线周期 <input name="fast" type="number" min="1" max="500" defaultValue={terms.fast} required /></label>
        <label>慢线周期 <input name="slow" type="number" min="1" max="500" defaultValue={terms.slow} required /></label>
        <label>信号周期 <input name="signal" type="number" min="1" max="500" defaultValue={terms.signal} required /></label>
      </> : (
        <label>指标周期
          <input key={kind} name="length" type="number" min="1" max="500" required
            defaultValue={item?.kind === kind ? item.length : kind === "ma" ? 20 : 14} />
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

export function IndicatorsDialog({ layout, onSave, disabled }: {
  layout: PreviewLayout | undefined; onSave(layout: PreviewLayout): void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const trigger = useRef<HTMLButtonElement>(null);
  const remove = useConfirmDelete<{ id: string; name: string }>({
    title: "删除技术指标",
    description: item => item.name,
    onConfirm: async item => {
      if (!layout) return;
      onSave({ ...layout, indicators: layout.indicators.filter(value => value.id !== item.id) });
      setEditor(current => current?.item?.id === item.id ? undefined : current);
    },
    fallbackFocus: () => trigger.current,
  });

  const count = layout?.indicators.length ?? 0;

  return (
    <>
      <Dialog.Root open={open} onOpenChange={next => { setOpen(next); if (!next) setEditor(undefined); }}>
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
                <div className="preview-row-controls">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={layout.indicators.length >= maxIndicators}
                    onClick={() => setEditor({ kind: "indicator" })}
                  >
                    添加指标
                  </Button>
                  <ImportLayout layout={layout} onImport={onSave} />
                </div>
                {layout.indicators.length === 0 && !editor && <p className="tv-muted" style={{ marginTop: 10 }}>暂无技术指标</p>}
                {layout.indicators.length > 0 && (
                  <ul className="tv-obj-list" aria-label="已添加指标">
                    {layout.indicators.map(item => {
                      const label = indicatorSummary(item);
                      return (
                        <li key={item.id} className="tv-obj-row">
                          <span className="preview-row-controls">
                            <span className="tv-study-swatch" style={{ background: item.color }} />
                            <span>{label}</span>
                          </span>
                          <span className="preview-row-controls">
                            <button
                              type="button"
                              className="tv-icon-btn"
                              aria-label={"编辑 " + label}
                              onClick={() => setEditor({ kind: "indicator", item })}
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
                )}
                {editor?.kind === "indicator" && (
                  <div style={{ marginTop: 10 }}>
                    <IndicatorEditor
                      key={editor.item?.id ?? "new"}
                      item={editor.item}
                      onCancel={() => setEditor(undefined)}
                      onSave={item => {
                        const exists = layout.indicators.some(value => value.id === item.id);
                        const indicators = exists
                          ? layout.indicators.map(value => value.id === item.id ? item : value)
                          : [...layout.indicators, item];
                        onSave({ ...layout, indicators });
                        setEditor(undefined);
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

const drawingButtons: ReadonlyArray<{ kind: Drawing["kind"]; label: string; Icon: typeof TrendingUp }> = [
  { kind: "trend", label: drawingNames.trend, Icon: TrendingUp },
  { kind: "horizontal", label: drawingNames.horizontal, Icon: Minus },
  { kind: "fib", label: drawingNames.fib, Icon: AlignJustify },
];

export function DrawingRail({ layout, plotReady, activeKind, onSave, onArm, onCancelDrawing }: {
  layout: PreviewLayout | undefined; plotReady: boolean; activeKind?: Drawing["kind"];
  onSave(layout: PreviewLayout): void; onArm(kind: Drawing["kind"]): void; onCancelDrawing(): void;
}) {
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<Drawing>();
  const objectsBtn = useRef<HTMLButtonElement>(null);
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

  const drawingCount = layout?.drawings.length ?? 0;

  return (
    <aside className="tv-rail" aria-label="画线工具栏">
      <button
        type="button"
        className="tv-rail-btn"
        title="十字光标"
        aria-label="十字光标"
        aria-pressed={!activeKind}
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
      <ConfirmDialog {...remove.dialogProps} />
    </aside>
  );
}
