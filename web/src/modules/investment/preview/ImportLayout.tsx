import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { convertLegacyLayout, type ImportReport } from "./legacyLayout";
import { readLegacyLayout } from "./usePreviewLayout";
import { drawingNames, indicatorNames, type PreviewLayout } from "./layoutSchema";
import { errorMessage } from "./queries";

export function ImportLayout({ layout, onImport }: { layout: PreviewLayout; onImport(layout: PreviewLayout): void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ImportReport>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const same = layout.sourceRevision !== undefined && report?.layout.sourceRevision === layout.sourceRevision;
  const occupied = layout.sourceRevision !== undefined || layout.indicators.length !== 0 || layout.drawings.length !== 0;
  const hasObjects = report && report.layout.indicators.length + report.layout.drawings.length > 0;

  async function check(confirm: boolean) {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const legacy = await readLegacyLayout(request.signal);
      if (request.signal.aborted) return;
      if (!legacy) {
        setReport(undefined);
        setMessage("暂无旧布局");
        return;
      }
      if (confirm && report && report.layout.sourceRevision === legacy.revision && !occupied) {
        onImport(report.layout);
        setOpen(false);
      } else {
        setReport(convertLegacyLayout(legacy.value, legacy.revision));
        if (confirm) setMessage("旧布局已更新，请重新核对。");
      }
    } catch (failure) {
      if (!request.signal.aborted) {
        setReport(undefined);
        setError(errorMessage(failure));
      }
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <Dialog.Root open={open} onOpenChange={value => {
    setOpen(value);
    if (value) {
      setReport(undefined);
      void check(false);
    } else {
      active.current?.abort();
      setBusy(false);
    }
  }}>
    <Dialog.Trigger asChild><Button type="button" size="sm" variant="secondary">导入旧布局</Button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="command-overlay tv-overlay-nested" />
      <Dialog.Content aria-describedby={undefined} className="module-settings-dialog preview-import-dialog">
        <Dialog.Title>导入旧布局</Dialog.Title>
        {busy && <p role="status">正在读取旧布局…</p>}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        {report && <>
          <p>{report.layout.indicators.length} 项指标 · {report.layout.drawings.length} 条画线</p>
          <ul aria-label="可导入对象">
            {report.layout.indicators.map(item => <li key={item.id}>{indicatorNames[item.kind]}</li>)}
            {report.layout.drawings.map(item => <li key={item.id}>{item.symbol} {drawingNames[item.kind]}</li>)}
          </ul>
          {report.skipped.length > 0 && <details open>
            <summary>跳过 {report.skipped.length} 项</summary>
            <ul aria-label="跳过的对象">{report.skipped.map((item, i) => <li key={i}>{item}</li>)}</ul>
          </details>}
          {report.notes.map(note => <p key={note} className="preview-secondary">{note}</p>)}
          {same && <p role="status">此版本已导入</p>}
          {!same && occupied && <p role="status">新布局已有内容，保留现有布局。</p>}
        </>}
        <div className="preview-row-controls">
          <Dialog.Close asChild><Button type="button" size="sm" variant="ghost">关闭</Button></Dialog.Close>
          {error && <Button type="button" size="sm" variant="secondary" onClick={() => void check(false)}>重新读取</Button>}
          <Button type="button" size="sm" disabled={busy || !hasObjects || occupied} onClick={() => void check(true)}>确认导入</Button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
