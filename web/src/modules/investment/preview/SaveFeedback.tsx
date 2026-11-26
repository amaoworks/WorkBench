import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import type { SaveIssue } from "./queries";

export function SaveFeedback({ issue, title, retry, reload }: {
  issue: SaveIssue; title: string; retry(): void; reload(): void;
}) {
  return <Notice tone={issue.conflict ? "warning" : "danger"} title={title} action={
    <Button type="button" variant="secondary" size="sm" onClick={issue.conflict ? reload : retry}>
      {issue.conflict ? "加载工作台版本" : "重试保存"}
    </Button>
  }>{issue.message}</Notice>;
}
