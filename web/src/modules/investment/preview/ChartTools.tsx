import { useRef, useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/Button";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { useConfirmDelete } from "../../../components/ui/useConfirmDelete";
import { ImportLayout } from "./ImportLayout";
import {
  drawingNames, drawingSchema, indicatorNames, indicatorSchema, layoutID, maxDrawings, maxIndicators,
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

  return <form className="preview-tool-form" onSubmit={submit}>
    <label>指标 <select value={kind} onChange={event => {
      const key = Object.keys(indicatorNames).find(name => name === event.target.value);
      if (key === "ma" || key === "rsi" || key === "macd") setKind(key);
    }}>
      {Object.entries(indicatorNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select></label>
    {kind === "macd" ? <>
      <label>快线周期 <input name="fast" type="number" min="1" max="500" defaultValue={terms.fast} required /></label>
      <label>慢线周期 <input name="slow" type="number" min="1" max="500" defaultValue={terms.slow} required /></label>
      <label>信号周期 <input name="signal" type="number" min="1" max="500" defaultValue={terms.signal} required /></label>
    </> : <label>指标周期 <input key={kind} name="length" type="number" min="1" max="500" required
      defaultValue={item?.kind === kind ? item.length : kind === "ma" ? 20 : 14} /></label>}
    <label>指标颜色 <input name="color" type="color" defaultValue={item?.color ?? "#2962ff"} /></label>
    {error && <p role="alert">{error}</p>}
    <div className="preview-row-controls">
      <Button type="submit" size="sm">保存指标</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>取消</Button>
    </div>
  </form>;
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
  return <form className="preview-tool-form" onSubmit={submit}>
    {item.points.map((point, i) => <div key={i} className="preview-tool-form">
      {"time" in point && <label>锚点 {i + 1} UTC <input name={"time" + i}
        type={intraday ? "datetime-local" : "date"} defaultValue={stamp(point)} required /></label>}
      <label>{item.kind === "horizontal" ? "画线价格" : "价格 " + (i + 1)}
        <input name={"price" + i} type="number" step="any" defaultValue={point.price} required />
      </label>
    </div>)}
    <label>画线颜色 <input name="color" type="color" defaultValue={item.color} /></label>
    <label>画线宽度 <input name="width" type="number" min="1" max="4" defaultValue={item.width} required /></label>
    <label>线型 <select name="style" defaultValue={item.style}>
      <option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option>
    </select></label>
    {item.kind === "fib" && <label><input name="reverse" type="checkbox" defaultChecked={item.reverse} />反转比例</label>}
    {error && <p role="alert">{error}</p>}
    <div className="preview-row-controls">
      <Button type="submit" size="sm">保存画线</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>取消</Button>
    </div>
  </form>;
}

export function ChartTools({ layout, plotReady, drawingMessage, onSave, onArm, onCancelDrawing }: {
  layout: PreviewLayout; plotReady: boolean; drawingMessage: string;
  onSave(layout: PreviewLayout): void;
  onArm(kind: Drawing["kind"]): void;
  onCancelDrawing(): void;
}) {
  const [editor, setEditor] = useState<Editor>();
  const fallback = useRef<HTMLElement>(null);
  const remove = useConfirmDelete<{ id: string; name: string }>({
    title: "删除图表对象",
    description: item => item.name,
    onConfirm: async item => {
      onSave({
        ...layout, indicators: layout.indicators.filter(value => value.id !== item.id),
        drawings: layout.drawings.filter(value => value.id !== item.id),
      });
      setEditor(current => current?.item?.id === item.id ? undefined : current);
    },
    fallbackFocus: () => fallback.current,
  });
  const indicators = layout.indicators.map(item => ({ id: item.id, name: indicatorNames[item.kind], editor: { kind: "indicator", item } as const }));
  const drawings = layout.drawings.map(item => ({
    id: item.id, name: item.symbol + " " + drawingNames[item.kind], editor: { kind: "drawing", item } as const,
  }));

  return <section className="preview-panel" aria-label="指标与画线">
    <details>
      <summary ref={fallback}>指标与画线</summary>
      <div className="preview-tool-form">
        <div className="preview-row-controls">
          <Button type="button" size="sm" variant="secondary" disabled={layout.indicators.length >= maxIndicators}
            onClick={() => setEditor({ kind: "indicator" })}>添加指标</Button>
          <ImportLayout layout={layout} onImport={onSave} />
        </div>
        <div className="preview-row-controls" aria-label="画线工具">
          {Object.entries(drawingNames).map(([kind, name]) => (
            <Button key={kind} type="button" size="sm" variant="ghost" disabled={!plotReady || layout.drawings.length >= maxDrawings}
              onClick={() => {
                if (kind === "horizontal" || kind === "trend" || kind === "fib") onArm(kind);
              }}>{name}</Button>
          ))}
        </div>
        {drawingMessage && <p role="status">{drawingMessage}
          <Button type="button" size="sm" variant="ghost" onClick={onCancelDrawing}>取消绘制</Button>
        </p>}
        <ul className="preview-tool-form" aria-label="图表对象">
          {[...indicators, ...drawings].map(item => <li key={item.id} className="preview-row-controls">
            <span>{item.name}</span>
            <Button type="button" size="sm" variant="ghost" aria-label={"编辑 " + item.name} onClick={() => setEditor(item.editor)}>编辑</Button>
            <Button type="button" size="sm" variant="ghost" aria-label={"删除 " + item.name}
              onClick={event => remove.request(item, event.currentTarget)}>删除</Button>
          </li>)}
        </ul>
        {editor?.kind === "indicator" && <IndicatorEditor key={editor.item?.id ?? "new"} item={editor.item}
          onCancel={() => setEditor(undefined)} onSave={item => {
            const exists = layout.indicators.some(value => value.id === item.id);
            const indicators = exists ? layout.indicators.map(value => value.id === item.id ? item : value) : [...layout.indicators, item];
            onSave({ ...layout, indicators });
            setEditor(undefined);
          }} />}
        {editor?.kind === "drawing" && <DrawingEditor key={editor.item.id} item={editor.item}
          onCancel={() => setEditor(undefined)} onSave={item => {
            onSave({ ...layout, drawings: layout.drawings.map(value => value.id === item.id ? item : value) });
            setEditor(undefined);
          }} />}
      </div>
    </details>
    <ConfirmDialog {...remove.dialogProps} />
  </section>;
}
