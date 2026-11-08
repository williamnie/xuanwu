# §2.11 P1 review 修正与 P2 验证记录

本机验证日期：2026-11-07（UTC 2026-11-08）。本阶段未提交、推送或部署；没有向用户已有会话发送测试消息。P1 原生 Codex/Claude 自建会话验证见 [P1 记录](0099-session-reply-p1-validation.md)。

## P1 四项修正

- F1：本机默认允许服务用户 HOME 子树及其中的已登记项目，未登记项目也可续聊；`runner-settings.local.json` 的 `runner.sessionContinuationRoots` 显式列表可收窄，空/无效列表拒绝。realpath 拒绝根目录、HOME 外及符号链接逃逸，仍核对原生记录与上报 cwd。节点继续执行管理员 allowed roots，错误提示说明配置位置；修改并发数不丢失目录配置。
- F2：归属/capability/目录/等待空闲超时等输入前失败保留真实原因；仅可能已输入后的未知结果显示「未确认送达」，不自动重发。
- F3：Codex 与 Claude 都先接收为 sending，电脑忙时显示「电脑上正在运行，结束后自动发送」，最长等待 10 分钟；输入前再次核验空闲、归属和期限。仅明确忙碌、未输入的回执可以重试 admission，已接收的 sending 不重复输入。Codex 桌面内存态的刷新限制已写 ADR，并给 App 可关闭的一次性提示。
- F4：等待检查为 3/6/12/15 秒，之后上限 15 秒；相同状态的轮询不写库、不发 feed changed，新增 total_changes 回归断言。

主要文件：`backend-ts/src/app/sessionContinuations.ts`、`sessionContinuationExecutor.ts`、`sessionContinuationReviewFixes.test.ts`；`src/config/localSettings.ts`、`src/http/settings/runnerSettingsApi.ts` / `.test.ts`、`src/nodes/nodeExecutor.ts`。

## P2 实现与设计取舍

- `mobile/lib/features/session/agent_session_page.dart`：保留原有 run 版式，底部复用水蓝 `VoiceComposer`；不可用时显示 reason、保留草稿和复制恢复命令。在问你卡新增「回复」入口，`?reply=1` 聚焦输入。新增的内容仅为输入区、状态胶囊及可关闭桌面提示，没有新增视觉令牌。
- `mobile/lib/state/session_reply_state.dart`：随机 client_message_id、乐观消息、跨页面内存草稿及提示关闭状态；配对变化清空，不额外落盘。按 message_id 与原生轮次合并，incoming 回复继续用 Markdown。传输失败重试沿用编号；明确业务失败可重新编辑后发新消息。POST 30 秒未返回可手动重试，已由轮询确认的状态不被迟到的 HTTP 响应或错误覆盖。
- `mobile/lib/data/agent_session_repository.dart`：只发送 text/client_message_id。`lib/design/widgets.dart`、`lib/features/voice/voice_composer.dart`：复用 composer 的 disabled/run 语义与外部草稿控制器，只有持有本次录音的 composer 打开语音遮罩，兼容留在栈内的信息流页面。
- `mobile/lib/app/router.dart`、`lib/features/feed/session_card.dart`：回复导航。测试在 `test/session_reply_test.dart`、`test/agent_session_page_test.dart`、`test/golden/conversation_golden_test.dart`。
- 相比现有 16-run / 18-session 稿，页面增加水蓝输入区、消息状态与桌面刷新提示；小屏、大字体、键盘下输入区可滚动，保留阅读区。审批仍去电脑/既有网页确认，不增加权限放宽入口。

截图：`mobile/test/golden/goldens/22-session-{ready,queued,running,approval,failed,offline}-{day,night}.png` 共 12 张；同时更新 18-session 与 20-session-question / question-queue 的浅深色基线。已查看浅深色输入区、排队、失败、离线截图。

## 验证

- `env -u LD_LIBRARY_PATH bun test src/app src/http/app src/http/nodes/sessionHooksApi.test.ts src/http/settings/runnerSettingsApi.test.ts src/config src/providers/claude src/providers/codex src/nodes src/db/schema src/db/migrationRehearsal.test.ts`：**417 项通过，0 失败**。
- `flutter analyze`：**No issues found**；`flutter test`：**139 项通过**，含 **40 项 golden**。本次先用 `flutter test --update-goldens --tags golden` 更新基线，再完整回归。
- Widget 覆盖乐观发送→排队→原生 Markdown 回流、网络重试复用编号、HTTP 丢失但轮询确认、30 秒未知结果重试、迟到错误不覆盖待授权、草稿跨页面/配对清空、业务失败再编辑、离线禁用与复制、回复聚焦、一次性桌面提示、单一语音遮罩；320×640、1.8 倍字体、260px 键盘无溢出。
- `node --test scripts/agent-hooks/session-hook.test.mjs`：**6 项通过**；`bun run scripts/export-app-contract.ts --check` 与 `git diff --check` 通过。
- 全仓 TypeScript 检查仍有 **177 项既有诊断，均在本次未改文件**，未列为通过门禁。没有在本阶段重跑真实远程节点或部署目标，远程路径以 RPC 集成测试覆盖，部署后验证仍需按 P1 记录操作。

P3 Web Sessions 输入同一路径暂未开始，等待本阶段 review。
