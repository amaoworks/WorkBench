# Todo 待办模块

模块 ID 为 `todo`，页面为 `/todo`。后端在 [internal/modules/todo](../../internal/modules/todo)，前端在 [web/src/modules/todo](../../web/src/modules/todo)。

## 功能和数据

待办支持标题、说明、截止时间、优先级、分类、金额、原生重复周期、独立/关联提醒、完成历史记录、冲突合并及分页。

- **截止与提醒解耦**：`todo_tasks.due_at` 仅表示业务截止时间，不自动产生通知。提醒独立保存在 `todo_reminders`，支持独立提醒（`task_id` 为空）和待办关联多个提醒：相对截止时间提前提醒（`kind = "relative"`，`offsetMinutes <= 0`，随截止时间修改或周期推进自动重算）、绝对时间提醒（`kind = "absolute"`）、按分钟间隔重复（`repeatMinutes`）及稍后提醒（Snooze）。
- **原生周期性待办**：支持订阅续费、PAYG 账号保活、套餐维护与定期检查。周期单位为 `day|week|month|year`，间隔 `1–10000`，需指定显式 IANA 时区。提供两类重复锚点：
  - `fixed`：固定日期锚点，保存基准时间与基准日（`anchorDay` `1–31`），月末自动对齐当月最后一天且跨小月与夏令时后不漂移；
  - `after_completion`：完成后间隔，以实际完成时刻在配置时区叠加周期。
- **单活跃实例与完成记录**：周期任务保持单条活跃记录，完成当期时在同一事务内写入 `todo_task_completions` 历史快照并自动推进到下一期及重置相对提醒，支持撤销最新一次完成、暂停周期及恢复周期。暂停任务不参与今日/逾期统计、总览卡片和提醒派发。
- **Wallos 离线迁移导入**：已移除 Wallos 实时联动与后台同步，在「个人设置 → 业务 → 待办」提供无网络请求的离线 JSON 导入（`POST /api/modules/todo/wallos/import`），将导出订阅一次性转换为原生固定周期任务和提前提醒。

标题去除首尾空白后须为 1–300 字节，说明最多 10000 字节，分类和金额各最多 40 个字符。优先级为 `none|low|medium|high`，默认 `none`。业务时间以 UTC 保存并以 RFC3339 返回。Task 和 Reminder 的 `revision` 从 1 开始，每次修改递增。

列表先排未完成，再按优先级从高到低、截止时间、创建时间倒序和 ID 排序；`limit` 默认 50、最大 100，游标版本 2 编码完整排序位置。视图支持 `all|overdue|today|week|later|recurring|paused|done`；前端另提供「提醒」标签管理独立与待触发提醒。

创建请求支持 `Idempotency-Key`（1–128 可打印 ASCII 字符），同一键与相同解码请求返回首次创建结果，不同请求返回 409。编辑遇到 409 冲突时保留本地草稿并支持逐字段合并。

## HTTP 和注册资源

| 方法 | 路径 | 内容 |
|---|---|---|
| GET | `/api/modules/todo/tasks` | `{ items, nextCursor? }`；支持 `limit`、`cursor`、`view`、`tz`、`priority`、`category` |
| GET | `/api/modules/todo/tasks/counts` | 按 `tz` 返回 `overdue`、`today`、`week`、`later`、`none`、`done`、`recurring`、`paused` 计数 |
| POST | `/api/modules/todo/tasks` | 创建待办，可选 `amount`、`recurrence` 和随任务原子创建的 `reminders`；支持 `Idempotency-Key` |
| GET | `/api/modules/todo/tasks/{id}` | 读取本人待办详情 |
| PATCH | `/api/modules/todo/tasks/{id}` | 修改待办字段、金额和重复规则；支持 `revision` CAS |
| DELETE | `/api/modules/todo/tasks/{id}?revision=1` | 按当前版本删除待办并级联清理提醒与完成记录 |
| POST | `/api/modules/todo/tasks/{id}/complete` | 完成待办并返回 `{ task, completion }`；周期任务须传 `revision`，暂停状态返回 409 `task_paused` |
| POST | `/api/modules/todo/tasks/{id}/undo` | 提交 `{ revision, completionRevision }` 撤销最新一次周期完成并恢复相对提醒 |
| POST | `/api/modules/todo/tasks/{id}/pause` | 提交 `{ revision }` 暂停周期待办 |
| POST | `/api/modules/todo/tasks/{id}/resume` | 提交 `{ revision }` 恢复周期待办 |
| GET | `/api/modules/todo/tasks/{id}/completions` | 分页返回完成历史 `{ items, nextCursor? }`，按 `taskRevision` 倒序 |
| GET | `/api/modules/todo/reminders` | 分页查询提醒；支持 `taskId`、`scope=all\|standalone\|pending`、`limit`、`cursor` |
| POST | `/api/modules/todo/reminders` | 创建独立提醒或待办关联提醒 |
| GET / PUT / DELETE | `/api/modules/todo/reminders/{id}` | 读取、按 `revision` 全量更新或删除提醒 |
| POST | `/api/modules/todo/reminders/{id}/snooze` | 提交 `{ revision, until }` 推迟提醒触发时间 |
| POST | `/api/modules/todo/wallos/import` | 离线导入 Wallos 订阅 JSON，返回 `{ created, skipped }` |
| GET | `/api/modules/todo/widget/summary` | `{ open, overdue, completed }`（排除已暂停任务） |
| GET | `/api/modules/todo/widget/today` | 返回今日/逾期待办（最多 8 条）、今日待触发提醒（最多 8 条）、即将到期周期任务（最多 5 条）及当日完成数 |

| 资源 | 标识和行为 |
|---|---|
| 页面 | `todo.list` |
| Widget | `todo.today`，默认 medium、顺序 20 |
| 提醒扫描 | `todo.scan_due`，每分钟分页扫描 `todo_reminders`，事务内更新下一次触发时间并调用 `NotificationService.CreateTx` 推送通知 |
| AI Tool | `todo.create_task`、`todo.list_tasks`、`todo.update_task`、`todo.complete_task`、`todo.create_reminder`、`todo.list_reminders`、`todo.snooze_reminder`、`todo.set_task_paused`、`todo.list_completions` |

## 文件职责

| 文件 | 内容 |
|---|---|
| `module.go` | Module 构造、Manifest、迁移嵌入、HTTP/Widget/Job/AI Tool 注册 |
| `task.go`、`recurrence.go`、`completions.go` | 任务模型、固定/完成后双锚点周期计算、完成历史与撤销 |
| `reminders.go`、`jobs.go` | 独立与关联提醒管理、Snooze、每分钟到期提醒扫描派发 |
| `agenda.go`、`pagination.go`、`http.go`、`tools.go` | 今日日程聚合、分页与计数、HTTP 处理、AI Tool 适配 |
| `wallos_import.go` | 离线 Wallos 订阅 JSON 导入与历史去重 |
| `migrations/`、`migrations-postgres/`、`query/`、`sqlc/` | 双引擎迁移、查询定义与生成代码 |
| 前端 `schema.ts`、`queries.ts`、`taskActions.ts` | Zod 契约、查询 hooks、周期/提醒格式化与冲突合并 |
| 前端 `TodoPage.tsx`、`EditTaskDialog.tsx`、`RemindersView.tsx` | 待办分组列表与折叠快速创建、右侧详情抽屉（基本/提醒/完成记录）与提醒视图 |
| 前端 `TodoTodayWidget.tsx`、`TodoDeadline.tsx`、`TodoSettings.tsx` | 总览卡片、日期时间选择器与 Wallos JSON 离线导入 |
