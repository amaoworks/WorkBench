import * as Dialog from "@radix-ui/react-dialog";
import { CandlestickChart, ChevronDown, Settings2, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Select } from "../../../components/ui/Select";
import { Switch } from "../../../components/ui/Switch";
import type { ChartSettings, ChartType, ScaleMode } from "./layoutSchema";
import { quotePrice } from "./quoteFormat";
import { chartTypeOptions, resolvedChartSettings } from "./chartAppearance";

function Menu({ open, onClose, style, children, label, ignoreRef }: {
  open: boolean; onClose(): void; style?: CSSProperties; children: ReactNode; label: string;
  ignoreRef?: RefObject<HTMLElement | null>;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (root.current?.contains(target) || ignoreRef?.current?.contains(target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose, ignoreRef]);
  if (!open) return null;
  return createPortal(
    <div ref={root} role="menu" aria-label={label} className="tv-menu tv-menu-portal" style={style}>
      {children}
    </div>,
    document.body,
  );
}

function menuPosition(trigger: HTMLElement, width = 208): CSSProperties {
  const rect = trigger.getBoundingClientRect();
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  const top = Math.min(rect.bottom + 4, window.innerHeight - 8);
  return { position: "fixed", left, top, zIndex: 80, minWidth: width };
}

export function ChartTypeMenu({ value, disabled, onChange }: {
  value: ChartType; disabled?: boolean; onChange(next: ChartType): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>();
  const current = chartTypeOptions.find(item => item.value === value) ?? chartTypeOptions[0]!;
  return (
    <div className="tv-menu-wrap">
      <button
        ref={trigger}
        type="button"
        className="tv-tool-btn"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={"图表类型：" + current.name}
        title={current.name}
        onClick={() => {
          if (!open && trigger.current) setPos(menuPosition(trigger.current));
          setOpen(current => !current);
        }}
      >
        <CandlestickChart size={14} aria-hidden="true" />
        <span>{current.short}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} label="图表类型" style={pos} ignoreRef={trigger}>
        {chartTypeOptions.map(item => (
          <button
            key={item.value}
            type="button"
            role="menuitemradio"
            className="tv-menu-item"
            aria-checked={item.value === value}
            onClick={() => { onChange(item.value); setOpen(false); }}
          >
            {item.name}
          </button>
        ))}
      </Menu>
    </div>
  );
}

export function ChartSettingsDialog({ settings, disabled, onChange }: {
  settings: ReturnType<typeof resolvedChartSettings>;
  disabled?: boolean;
  onChange(patch: ChartSettings): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="tv-tool-btn tv-tool-btn-icon" disabled={disabled} title="图表设置" aria-label="图表设置">
          <Settings2 size={15} />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="command-overlay tv-overlay" />
        <Dialog.Content className="module-settings-dialog tv-dialog" aria-describedby={undefined}>
          <div className="tv-dialog-head">
            <Dialog.Title>图表设置</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="tv-icon-btn" aria-label="关闭图表设置"><X size={15} /></button>
            </Dialog.Close>
          </div>
          <section className="tv-settings-group">
            <h3>画布</h3>
            <label className="tv-settings-row">
              <span>网格</span>
              <Switch checked={settings.grid} label="网格" onChange={grid => onChange({ grid })} />
            </label>
            <label className="tv-settings-row">
              <span>网格对比</span>
              <Select
                aria-label="网格对比"
                value={settings.gridContrast}
                options={[
                  { value: "default", label: "默认" },
                  { value: "strong", label: "更强" },
                ]}
                onValueChange={value => onChange({ gridContrast: value === "strong" ? "strong" : "default" })}
              />
            </label>
          </section>
          <section className="tv-settings-group">
            <h3>坐标</h3>
            <label className="tv-settings-row">
              <span>坐标模式</span>
              <Select
                aria-label="坐标模式"
                value={settings.scaleMode}
                options={[
                  { value: "normal", label: "普通" },
                  { value: "percent", label: "百分比" },
                  { value: "log", label: "对数" },
                ]}
                onValueChange={value => {
                  if (value === "percent" || value === "log" || value === "normal") onChange({ scaleMode: value as ScaleMode });
                }}
              />
            </label>
            <label className="tv-settings-row">
              <span>自动缩放</span>
              <Switch checked={settings.autoScale} label="自动缩放" onChange={autoScale => onChange({ autoScale })} />
            </label>
          </section>
          <section className="tv-settings-group">
            <h3>系列</h3>
            <label className="tv-settings-row">
              <span>最新价线</span>
              <Switch checked={settings.lastPriceLine} label="最新价线" onChange={lastPriceLine => onChange({ lastPriceLine })} />
            </label>
            <label className="tv-settings-row">
              <span>价格精度</span>
              <Select
                aria-label="价格精度"
                value={settings.precision == null ? "auto" : String(settings.precision)}
                options={[
                  { value: "auto", label: "跟随" },
                  ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(value => ({ value: String(value), label: `${value} 位小数` })),
                ]}
                onValueChange={value => onChange({ precision: value === "auto" ? undefined : Number(value) })}
              />
            </label>
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ChartContextMenu({
  position, price, canTrade, canAddLine, onBuy, onSell, onAddLine, onAddMonitor, onReset, onClose,
}: {
  position: { x: number; y: number }; price: number;
  canTrade: boolean; canAddLine: boolean;
  onBuy(): void; onSell(): void; onAddLine(): void; onAddMonitor(): void; onReset(): void; onClose(): void;
}) {
  return (
    <Menu
      open
      onClose={onClose}
      label="图表菜单"
      style={{ position: "fixed", left: position.x, top: position.y, zIndex: 80 }}
    >
      <div className="tv-menu-hint">价格 {quotePrice(price)}</div>
      <button type="button" role="menuitem" className="tv-menu-item" disabled={!canTrade} title={canTrade ? undefined : "需要 Schwab 交易账户"} onClick={() => { onBuy(); onClose(); }}>
        在此价位买入
      </button>
      <button type="button" role="menuitem" className="tv-menu-item" disabled={!canTrade} title={canTrade ? undefined : "需要 Schwab 交易账户"} onClick={() => { onSell(); onClose(); }}>
        在此价位卖出
      </button>
      <div className="tv-menu-sep" />
      <button type="button" role="menuitem" className="tv-menu-item" disabled={!canAddLine} onClick={() => { onAddLine(); onClose(); }}>
        添加水平线
      </button>
      <button type="button" role="menuitem" className="tv-menu-item" onClick={() => { onAddMonitor(); onClose(); }}>
        添加价格监控
      </button>
      <div className="tv-menu-sep" />
      <button type="button" role="menuitem" className="tv-menu-item" onClick={() => { onReset(); onClose(); }}>
        复位图表
      </button>
    </Menu>
  );
}
