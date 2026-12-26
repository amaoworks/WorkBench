import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../components/ui/Button";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { browserTimeZone, importWallos, useRefreshTodo } from "./queries";

const REMINDER_PRESETS = [
  { value: "none", label: "不创建提醒" },
  { value: "0", label: "到期时" },
  { value: "-1440", label: "提前 1 天" },
  { value: "-4320", label: "提前 3 天" },
  { value: "-10080", label: "提前 7 天" },
] as const;

function parseWallosSubscriptions(raw: string): unknown[] {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object" && "subscriptions" in parsed) {
    const list = (parsed as { subscriptions: unknown }).subscriptions;
    if (Array.isArray(list)) return list;
  }
  throw new Error("JSON 须为订阅数组或包含 subscriptions 数组的对象");
}

export default function TodoSettings({ enabled }: { enabled: boolean }) {
  const [rawJson, setRawJson] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [timeZone, setTimeZone] = useState(browserTimeZone);
  const [dueHour, setDueHour] = useState(9);
  const [offsetPreset, setOffsetPreset] = useState("-4320");
  const [parseError, setParseError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const refresh = useRefreshTodo();

  const importer = useMutation({
    mutationFn: importWallos,
    onSuccess: async (result) => {
      setRawJson("");
      setParseError(null);
      await refresh();
      toast.success(`已导入 ${result.created} 条，跳过 ${result.skipped} 条`);
    },
    onError: (error) => toast.error(error.message),
  });

  if (!enabled) return <Notice title="待办业务已停用" />;

  async function onFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      setRawJson(await file.text());
      setParseError(null);
    } catch {
      setParseError("无法读取文件");
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    let subscriptions: unknown[];
    try {
      subscriptions = parseWallosSubscriptions(rawJson.trim());
      setParseError(null);
    } catch (error) {
      setParseError(error instanceof Error ? error.message : "JSON 格式无效");
      return;
    }
    const offsetMinutes = offsetPreset === "none" ? undefined : Number(offsetPreset);
    importer.mutate({
      baseUrl: baseUrl.trim() || undefined,
      timeZone: timeZone.trim() || "UTC",
      dueHour: Number.isFinite(dueHour) ? dueHour : 9,
      offsetMinutes,
      subscriptions,
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">导入 Wallos 订阅</h3>
        <input ref={fileInput} type="file" accept=".json,application/json" className="sr-only" onChange={onFileSelect} />
        <Button type="button" size="sm" variant="secondary" disabled={importer.isPending} onClick={() => fileInput.current?.click()}>
          <Upload size={14} />
          选择 JSON
        </Button>
      </div>
      <fieldset disabled={importer.isPending} className="space-y-4">
        <Field label="订阅 JSON" error={parseError ?? undefined}>
          <textarea
            className="ui-input min-h-32 resize-y font-mono text-xs"
            value={rawJson}
            onChange={(event) => {
              setRawJson(event.target.value);
              if (parseError) setParseError(null);
            }}
            placeholder='{"subscriptions":[{"id":1,"name":"Netflix","next_payment":"2027-01-31","cycle":3,"frequency":1,"price":"68","currency_code":"CNY"}]}'
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="时区">
            <input required value={timeZone} onChange={(event) => setTimeZone(event.target.value)} placeholder="Asia/Shanghai" />
          </Field>
          <Field label="到期小时（0–23）">
            <input
              type="number"
              min={0}
              max={23}
              required
              value={dueHour}
              onChange={(event) => setDueHour(event.target.valueAsNumber)}
            />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="提前提醒">
            <Select value={offsetPreset} onValueChange={setOffsetPreset} options={REMINDER_PRESETS} />
          </Field>
          <Field label="原 Wallos 地址">
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="可选，用于历史去重"
            />
          </Field>
        </div>
      </fieldset>
      <div className="flex justify-end">
        <Button disabled={importer.isPending || !rawJson.trim()}>{importer.isPending ? "导入中…" : "导入"}</Button>
      </div>
    </form>
  );
}
