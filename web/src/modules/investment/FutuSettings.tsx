import { useMutation } from "@tanstack/react-query";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Field } from "../../components/ui/Field";
import { Notice } from "../../components/ui/Notice";
import { Switch } from "../../components/ui/Switch";
import { testFutuSettings } from "./queries";
import type { FutuSettings as Settings } from "./schema";
import { MaskedInput } from "./MaskedInput";

export type FutuDraft = { enabled: boolean; appKey: string };

export function FutuSection({ initial, value, onChange, dirty, error }: {
  initial: Settings;
  value: FutuDraft;
  onChange: (patch: Partial<FutuDraft>) => void;
  dirty: boolean;
  error?: string;
}) {
  const test = useMutation({ mutationFn: testFutuSettings });
  const checked = !dirty && test.data?.appKey === initial.appKey && test.data?.enabled === initial.enabled ? test.data : undefined;
  const status = checked ?? initial;
  return (
    <section className="space-y-4" aria-labelledby="futu-settings-title">
      <h3 id="futu-settings-title" className="font-medium">富途牛牛行情</h3>
      {error && <Notice tone="danger" title="富途牛牛设置未保存">{error}</Notice>}
      <div className="form-fields">
        <label className="inline-switch">
          <Switch label="启用富途牛牛行情" checked={value.enabled} onChange={(enabled) => onChange({ enabled })} />
          <span aria-hidden="true">启用富途牛牛行情</span>
        </label>
        <Field label="AppKey" meta={<Badge>{initial.keyFileConfigured ? "已指定私钥文件" : "未指定私钥文件"}</Badge>}>
          <MaskedInput
            revealLabel="富途 AppKey"
            value={value.appKey}
            onChange={(event) => { test.reset(); onChange({ appKey: event.target.value }); }}
            maxLength={256}
            required={value.enabled}
          />
        </Field>
      </div>
      {!initial.keyFileConfigured && <Notice title="服务端私钥">通过 WORKBENCH_FUTU_PRIVATE_KEY_FILE 指定 PEM 文件。</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" disabled={dirty || test.isPending || !initial.appKey || !initial.keyFileConfigured} onClick={() => test.mutate()}>
          {test.isPending ? "测试中…" : "测试连接"}
        </Button>
        {status.connected && <Badge tone="info">鉴权通过</Badge>}
        {status.realtime && <Badge tone="info">美股实时行情</Badge>}
        {status.nightPermission && <Badge tone="info">夜盘权限</Badge>}
        {initial.streaming && <Badge tone="info">推送已连接</Badge>}
      </div>
      {(initial.enabled || checked) && status.lastError && <Notice tone="warning" title="富途行情">{status.lastError}</Notice>}
      {test.isError && !dirty && <Notice tone="danger" title="连接测试失败">{test.error.message}</Notice>}
      {checked && (checked.subRemain !== undefined || checked.historyRemain !== undefined) && (
        <dl className="flex flex-wrap gap-4 text-sm">
          {checked.subRemain !== undefined && <div><dt>剩余订阅</dt><dd>{checked.subRemain}</dd></div>}
          {checked.historyRemain !== undefined && <div><dt>剩余历史额度</dt><dd>{checked.historyRemain}</dd></div>}
        </dl>
      )}
    </section>
  );
}
