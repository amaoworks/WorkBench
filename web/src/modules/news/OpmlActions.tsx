import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { Notice } from "../../components/ui/Notice";
import { safeExternalURL } from "../../shared/url";
import { NewsDialog } from "./NewsDialog";
import { saveSource, useRefreshNews } from "./queries";
import type { Source, SourceInput } from "./schema";

type Feed = Pick<SourceInput, "url" | "name" | "topic">;
type Preview = { feeds: Feed[]; duplicates: number; invalid: number };

function feedURL(raw: string) {
  const href = safeExternalURL(raw);
  if (!href) return null;
  const url = new URL(href);
  if (url.username || url.password) return null;
  url.hash = "";
  return url.href;
}

function parseOPML(xml: string, sources: Source[]): Preview {
  if (/<!DOCTYPE/i.test(xml)) throw new Error("不支持包含文档类型声明的 OPML");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror") || !doc.querySelector("opml > body")) throw new Error("OPML 文件格式无效");
  const seen = new Set(sources.map(source => feedURL(source.url)));
  const result: Preview = { feeds: [], duplicates: 0, invalid: 0 };
  const utf8 = new TextEncoder();
  for (const node of doc.querySelectorAll("body outline[xmlUrl], body outline[xmlurl]")) {
    const url = feedURL(node.getAttribute("xmlUrl") ?? node.getAttribute("xmlurl") ?? "");
    if (!url || url.length > 4096) {
      result.invalid++;
      continue;
    }
    if (seen.has(url)) {
      result.duplicates++;
      continue;
    }
    const name = node.getAttribute("title")?.trim() || node.getAttribute("text")?.trim() || new URL(url).hostname;
    const group = node.parentElement;
    const topic = node.getAttribute("category")?.trim() || group?.getAttribute("text")?.trim() || group?.getAttribute("title")?.trim() || "";
    if (utf8.encode(name).length > 200 || utf8.encode(topic).length > 120) {
      result.invalid++;
      continue;
    }
    seen.add(url);
    result.feeds.push({ name, topic, url });
  }
  return result;
}

function exportOPML(sources: Source[]) {
  const doc = document.implementation.createDocument(null, "opml");
  doc.documentElement.setAttribute("version", "2.0");
  const head = doc.createElement("head");
  const title = doc.createElement("title");
  title.textContent = "Workbench 订阅源";
  head.append(title);
  const body = doc.createElement("body");
  for (const source of sources) {
    const node = doc.createElement("outline");
    node.setAttribute("type", "rss");
    node.setAttribute("text", source.name);
    node.setAttribute("xmlUrl", source.url);
    if (source.topic) node.setAttribute("category", source.topic);
    body.append(node);
  }
  doc.documentElement.append(head, body);
  const xml = new XMLSerializer().serializeToString(doc);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([xml], { type: "text/x-opml;charset=utf-8" }));
  link.download = "workbench.opml";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function OpmlActions({ sources }: { sources: Source[] }) {
  const file = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const [enabled, setEnabled] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState("");
  const refresh = useRefreshNews();
  const busy = progress !== undefined;
  const available = 100 - sources.length;

  async function read(input: File) {
    try {
      if (input.size > 2 * 1024 * 1024) throw new Error("OPML 文件不能超过 2 MB");
      setPreview(parseOPML(await input.text(), sources));
      setEnabled(false);
      setError("");
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "读取 OPML 失败");
    }
  }

  async function importFeeds(feeds: Feed[]) {
    setError("");
    setProgress(0);
    let saved = 0;
    try {
      for (const feed of feeds) {
        await saveSource({ ...feed, kind: "rss", query: "", enabled, intervalMinutes: 60 });
        setProgress(++saved);
      }
      toast.success(`已导入 ${saved} 个订阅源`);
      setPreview(undefined);
    } catch (failure) {
      setError(`已导入 ${saved} 个，${feeds[saved]?.name} 保存失败。${failure instanceof Error ? failure.message : ""} 请重新导入文件核对剩余项目。`);
    } finally {
      await refresh();
      setProgress(undefined);
    }
  }

  return (
    <>
      <input type="file" hidden ref={file} accept=".opml,.xml" onChange={event => {
        const input = event.target.files?.[0];
        event.target.value = "";
        if (input) void read(input);
      }} />
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => file.current?.click()}>导入 OPML</Button>
      <Button size="sm" variant="secondary" disabled={!sources.length} onClick={() => exportOPML(sources)}>导出 OPML</Button>
      <NewsDialog open={Boolean(preview)} title="导入订阅源" onOpenChange={open => { if (!open && !busy) setPreview(undefined); }}>
        {preview && (
          <div className="space-y-3">
            <p>新增 {preview.feeds.length} · 重复 {preview.duplicates} · 无效 {preview.invalid}</p>
            {preview.feeds.length > available && <Notice tone="warning" title={`还可添加 ${available} 个订阅源，请精简文件`} />}
            <ul className="max-h-60 overflow-y-auto text-sm">
              {preview.feeds.slice(0, 100).map(feed => (
                <li key={feed.url} className="break-all py-1">{feed.name} · {new URL(feed.url).host}</li>
              ))}
            </ul>
            <Checkbox checked={enabled} onChange={setEnabled} disabled={busy}>导入后启用自动刷新</Checkbox>
            {error && <Notice tone="danger" title="导入中断">{error}</Notice>}
            <div className="settings-dialog-footer">
              <Button variant="secondary" disabled={busy} onClick={() => setPreview(undefined)}>取消</Button>
              <Button disabled={busy || Boolean(error) || !preview.feeds.length || preview.feeds.length > available}
                onClick={() => void importFeeds(preview.feeds)}>
                {busy ? `导入中 ${progress}/${preview.feeds.length}` : "确认导入"}
              </Button>
            </div>
          </div>
        )}
      </NewsDialog>
    </>
  );
}
