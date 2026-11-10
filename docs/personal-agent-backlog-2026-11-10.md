# 个人助手待办交接文档（2026-11-10）

本文写给接手的执行者（Codex 或其他模型）。每个任务都写了：现状、要改哪里、怎么改、不能做什么、怎么验收。
**照着写的做，不要自己扩大范围。写着"先调查"的任务，调查结论没写出来之前不许改代码。**

- 基线：分支 `docs/adr-0098-technical-designs`，基于提交 `c330791f`，工作区里有未提交的改动（见第 1 节）。
- 相关背景：`docs/architecture/xuanwu/0098-*.md`（收件箱、放权、记忆、联系我）、`docs/architecture/xuanwu/0099-mobile-app-conversation-first.md`（手机 App）、`docs/repository-audit-2026-11-10.md`（仓库审查，另一份待办，不在本文范围）。
- 产品定位：工程师的个人助手。用户通常只用一个消息渠道（现在是钉钉）；主要入口是手机 App（Android，局域网直连 hub）。

## 0. 硬性规则（每个任务都适用）

1. 不要创建 git worktree，不要切分支，在当前工作区做。
2. 一次只做一个任务（T1、T2…），一个任务一个提交。用户没说提交就不要提交。
3. 先写测试，确认测试在没改实现时会失败，再改实现。汇报里写出"改之前几个失败、改之后几个通过"的真实数字。
4. 不要部署，不要重启任何服务，不要改线上数据。
5. `backend-ts/src/sourceSize.test.ts` 限制每个文件约 300 行。往已有文件加代码前先 `wc -l`，会超就新建小文件。不要改 `sourceSize.test.ts`。
6. 仓库现有约 180 个 `tsc` 错误，是旧账。你动过的文件不能新增错误，别的不要修。
7. `docs/repository-audit-2026-11-10.md` 第一节列的旧失败测试不是你的，不要顺手修。
8. 改 `frontend/` 之前必须完整读 `docs/design-system/README.md` 和 `docs/design-system/spec.md`；改 `mobile/` 之前必须读 `mobile/AGENTS.md`。不许引入新的颜色、字号、圆角、图标。
9. 所有来自用户消息、第三方消息的文本，进入提示词前必须经过 `neutralize()`（在 `backend-ts/src/pi/inbox/triageContext.ts`）。
10. 做不下去、或发现文档和代码对不上时：停下来，在汇报里写清楚哪里对不上，不要猜。
11. 汇报格式固定：改了哪些文件、测试命令和真实输出摘要、风险、没做的部分。失败就写失败。

常用命令：

```bash
cd backend-ts && bun test <目录或文件> --timeout 60000   # 后端测试
cd backend-ts && bunx tsc --noEmit -p . 2>&1 | grep <你动过的文件名>   # 应无输出
cd frontend && bun test                                  # 前端测试，必须用 bun
```

---

## 1. 工作区现状（先看这一节）

2026-11-10 这一天做了 5 个任务，全部**未提交**。前 3 个已经人工 review 通过，后 2 个代码已经写进工作区但**没有 review**。

| 代号 | 内容 | 状态 | 主要文件 |
|---|---|---|---|
| A | 放权接入运行时：分拣产生提案后按规则自动执行 / 驳回 / 询问 | 已 review 通过 | `backend-ts/src/runtime/inboxTriage.startup.ts`、`runtime/core.startup.ts`、`runtime/inboxTriage.startup.test.ts`、`http/pi/piActionProposalExecution.ts`、`http/pi/piInboxAutonomyExecution.ts`、TD-3 文档 12.1 |
| B | 纠正回流：用户标注和驳回原因进入分拣上下文，提示词升到 v4 | 已 review 通过 | `pi/inbox/triageCorrections.ts`(+test)、`db/repositories/inbox/inboxRejectedProposals.ts`、`db/repositories/inbox/inboxTriageAnnotations.ts`、`pi/inbox/triageContext.ts`、`pi/inbox/triagePrompt.ts`、TD-1 文档 |
| C | 只有手机 App 也能按点收早晚报 | 已 review 通过 | `pi/briefs/briefs.ts`、`pi/briefs/appBriefDelivery.ts`、`pi/briefs/appBriefs.test.ts`、`app/appPush.ts`、`app/appPushRecipients.ts`、`app/fcm.ts`、TD-6 文档 |
| D | 会话绑定项目的建议（同一会话多次被用户确认归同一项目时，提示一键绑定） | **未 review** | `pi/inbox/projectBindingSuggestion.ts`(+test、testFixture)、`db/repositories/inbox/inboxProjectConfirmations.ts`、`http/pi/piInboxBindingSuggestionApi.ts`(+test)、`http/pi/piInboxApi.ts`、`http/work/attentionDecisionService.ts` |
| E | 自动执行失败后，用户手动批准能真的重试 | **未 review** | `http/pi/piActionProposalRetry.ts`(+test)，可能还有 `piActionProposalExecution.ts`、`pi/actions/actionEngine.ts` |

注意：A 和 E 都改 `piActionProposalExecution.ts`，提交时 A、E 放同一个提交；B、C、D 各一个提交。D 可能也在 TD-1 或 TD-3 文档里加了说明，按内容归到 D。

### 1.1 D 的 review 清单（做完才能提交）

逐条核对，任何一条不满足就改到满足：

1. 只统计**用户本人**批准且执行成功的 `issue.create`；`approved_by = 'inbox_autonomy'` 的不算。
2. 阈值是命名常量（默认 2）。同一会话里只要出现过第二个项目的确认，就不建议。
3. 建议本身**不绑定**。接受后走的是和手动绑定同一个函数 `setInboxChatProjectBinding`（`db/repositories/inbox/inboxChats.ts`），结果是 `project_binding = 'user_bound'`。
4. 忽略后 7 天内同一"会话 + 项目"不再提示。已绑定、被排除（tier 为 excluded）、项目已删除的会话不提示。同一时间不会有两条未处理的建议。
5. 评估不调模型，查询走索引，重复调用结果不变。
6. 没有修改 `frontend/` 和 `mobile/`。如果用户在网页或 App 上看不到这条建议，在汇报里写清楚还缺什么界面，**不要自己加界面**（界面归 T6）。
7. `http/work/attentionDecisionService.ts` 和 `http/pi/piInboxApi.ts` 里的改动应该只有一两行挂钩或路由注册；多了就要看为什么。
8. 如果新增了表：迁移编号接在 `backend-ts/src/db/schema/` 最新编号之后，在 `schema/index.ts` 注册，并把表名加进 `backend-ts/src/db/databaseTestSchema.ts` 的预期清单。
9. 跑：`cd backend-ts && bun test src/pi/inbox src/pi/circle src/http/pi src/http/work src/http/app src/db --timeout 60000`。

D 的作者（Opus 子代理）自己汇报的要点，review 时核对：

- 没有新增表。建议存在 `attention_inbox_items` 里，`primary_intent = inbox_project_binding_suggestion`，和放权建议用同一个载体。
- 评估挂在 `http/work/attentionDecisionService.ts` 的 `resolveProposalDecision` 里（用户批准提案的统一入口），多了 2 行；`http/pi/piInboxApi.ts` 多了 3 行路由注册。
- 接口：`GET /api/pi/inbox/project-binding-suggestions` 列出未处理的建议；`POST /api/pi/inbox/project-binding-suggestions/:id`，请求体 `{accept: true|false}`。
- **用户现在还不能在界面上接受建议**：网页上它只显示成一张通用提醒卡，按钮只有"知道了 / 稍后"，都不会绑定；手机 App 首页完全不显示。要补的界面见 T6.2。在 T6.2 做完之前，这个功能对用户等于不存在。
- 没算进去的情况："改了再建"（提案被用户关掉、另建任务到指定项目）不计入确认次数。
- 用户手动绑定后，已经弹出的建议要等该会话下一次批准时才自动关闭。

### 1.2 E 的 review 清单

1. 只有"提案仍是 `proposed` 且该幂等键下的动作是 `failed`"才允许重试。`pending` / `approved` / `executing` / `completed` 的动作，重复批准仍然是重放旧结果，不产生第二次执行。
2. 重试仍然经过 Action Gate，没有任何绕过确认的分支。
3. 失败的那条动作记录还在，新动作的审计里能看出是对哪一次失败的重试。
4. 放权引擎对同一提案仍然只自动尝试一次（看 `runtime/inboxTriage.startup.test.ts` 里的重跑断言有没有被改松）。
5. 测试覆盖：自动失败 → 用户批准 → 成功且只有一份 issue；已完成动作重复批准仍是重放。
6. 跑：`cd backend-ts && bun test src/runtime src/pi/actions src/http/pi --timeout 60000`。

7. **已发现的问题，必须先修：** `http/pi/piActionProposalRetry.test.ts` 单独跑 10 个全过，但和别的目录一起跑时有 4 个失败（命令：`cd backend-ts && bun test src/pi/inbox src/pi/circle src/http/pi src/http/work src/http/app src/db --timeout 60000`）。这是测试之间互相影响（共享了全局状态、临时目录或时钟），不是偶发。找出它依赖了什么全局状态并隔离掉，修到上面这条命令里它稳定通过为止。只改这个测试文件和它的夹具，不要为了让测试过去改实现。

E 的作者（Codex）自己汇报的要点，review 时重点核对，不要直接相信：

- 实际改了 4 个文件：`http/pi/piActionProposalExecution.ts`、新增 `http/pi/piActionProposalRetry.ts`、新增 `http/pi/piActionProposalRetry.test.ts`、TD-3 文档 12.1。没有改 `actionEngine.ts`。
- 重试用的幂等键是 `action-proposal:<proposal>:<action>:retry:<失败动作 id>`，只对单动作的 `issue.create`（非批量）和 `reminder.create` 放开。回复发送、回复草稿、MCP、记忆、批量 issue、多动作提案都不重试。
- 重试前会检查上一次失败有没有其实已经落地（已经建出了 issue 或提醒），已落地就拒绝重试、返回原失败。**这种"已落地但标成失败"的卡片会一直停在待批，没有自动修复**，是已知遗留。
- **超出原要求的行为变化**：单动作 `issue.create` / `reminder.create` 在用户**第一次手动批准就失败**时，提案现在也保持 `proposed`（以前会变成 `approved`）。review 时要确认：网页和 App 上这张卡失败后显示的是失败原因，而不是没有任何反馈地留在原地；并且放权统计（连续批准次数 `streak`）没有因为失败的批准被多算。如果确认不了，把这一条行为改回去，只保留"自动失败后手动重试"。

### 1.3 全部提交后、部署前的总检查

```bash
cd backend-ts && bun test src/runtime src/pi src/http src/app src/db --timeout 60000
```

失败数应只包含审查文档第一节列的旧失败。多出来的要查清楚再部署。

### 1.4 部署后要在真实数据上验证的事（用户或有权限的会话来做）

部署会改变线上行为，逐条看：

1. **自动建 issue 开始生效。** 线上放权设置里"工程活自动建 issue"是开的（`GET /api/pi/autonomy/settings` 的 `default_auto_triage_issue: true`，每日上限 30）。部署后看 `GET /api/pi/autonomy/rules`，`auto_runs` 应开始大于 0；看 `GET /api/pi/inbox/digest` 的 `handled.auto_done`。代回复仍然必须是询问，如果出现自动发出的回复，立即关掉放权（`PATCH /api/pi/autonomy/settings` 把 `enabled` 设为 false）并报告。
2. **早晚报。** 工作日 08:45 和 19:15 之后看 `GET /api/pi/briefs`，应出现 `kind` 为 `morning` / `evening`、`delivery_status` 为 `app_delivered` 的记录；手机上应收到一条标题为"你的简报已准备好"、不带正文的推送，点开进到简报卡。
3. **纠正回流。** 在分拣调试页把一条结论标为"判断错了"，等同一会话下一次分拣，看那次 run 的上下文快照里有没有"用户对本会话判断的纠正"这一块，`prompt_version` 是否以 `inbox.triage.prompt.v4` 开头。

---

## 2. 待办任务总表

| 任务 | 内容 | 大小 | 能不能直接做 |
|---|---|---|---|
| T1 | 手机 App 接收"联系我"消息（助手主动找你、提醒） | 大 | 先调查，再分三步做 |
| T2 | 助手实际使用技能和 MCP（日历、浏览器、搜索） | 中 | 第一步只调查；装哪些技能要用户定 |
| T3 | 分拣 token 用量记录不对 | 小 | 可以直接做 |
| T4 | 纠正块补"只改了项目"的纠正 | 小 | 可以直接做 |
| T5 | 回放评测看不到纠正块 | 小 | 可以直接做 |
| T6 | 网页和 App 的界面补齐（简报状态文案、绑定建议入口） | 小到中 | D review 完再做 |
| T7 | 记忆检索升级 | 中 | **现在不做**，满足触发条件再做 |

明确不在范围内（用户已决定后置）：iOS 构建、出局域网的转发/中继、多渠道同时接入的验证。

建议顺序：T3 → T4 → T5 → T1（调查）→ T6 → T1（实现）→ T2。

---

## T1. 手机 App 接收"联系我"消息

### 背景

"联系我"是助手主动找用户的通道：助手调用 `notify_user` 工具说一句话、到点的提醒、待决事项汇总、早晚报。现在它只认飞书和 Telegram。线上 `GET /api/pi/contact/settings` 返回 `channel: ""`，也就是没配。用户只用手机 App，结果是：

- `notify_user`：`backend-ts/src/pi/contact/contactDelivery.ts` 的 `sendContactMessage` 里 `contactRoute(settings)` 为空，直接返回 `not_configured`，消息没有落库，用户收不到。`backend-ts/src/pi/contact/notifyUserTool.ts:138` 给助手的说明是"尚未选择主联系会话，这条消息没有投递"。
- 提醒：`backend-ts/src/pi/reminders/reminderDelivery.ts` 先找联系渠道，再找 `reminders.notify_route`，有证据时进 Attention，都没有就是 `undeliverable` 或抛错。
- 待决汇总：`backend-ts/src/pi/contact/pendingDigest.ts` 没有渠道时直接跳过。
- 早晚报：任务 C 已经解决，做法见 `backend-ts/src/pi/briefs/appBriefDelivery.ts`，**T1 照这个模式做**。

### 已经定下的设计（不要改）

1. **不要**把 `"app"` 加进 `CONTACT_CHANNELS`（`backend-ts/src/pi/contact/contactSettings.ts:14`）。那个列表的成员会被当成 IM 发件箱的目标，App 不是 IM：推送不带正文、没有送达回执。
2. App 是"兜底收件处"：只有在 `contactRoute(...)` 为空、且 `hasAppPushRecipient(db)`（`backend-ts/src/app/appPushRecipients.ts`）为真时才走 App。配了飞书或 Telegram 的用户行为完全不变。
3. 走 App 的意思是：内容写进数据库，出现在 App 首页信息流（`backend-ts/src/app/feedProjection.ts`），再由现有的推送 worker（`backend-ts/src/app/appPush.ts`）发一条不带正文的推送。**不要**自己调 FCM，**不要**另写一套免打扰或合并逻辑。
4. **待决汇总不发到 App。** App 首页本来就显示每一张待决卡并且推送，再发汇总是重复打扰。`pendingDigest.ts` 保持跳过，不用改。
5. 推送载荷里不许出现消息正文、人名、项目名（ADR-XW-0099 2.5）。
6. IM 的每日上限 `daily_limit` 和 `urgent_per_day` 不套用到 App；下班免打扰沿用推送 worker 已有的作息逻辑。
7. "已写进信息流"和"用户已读"是两回事，状态字段要分开，不要把写进信息流记成已读或已送达到人。

### 第 0 步：调查（只读，不改代码）

把下面每个问题的答案写成一段话，带文件路径和行号，交给用户看过再往下做：

1. App 信息流里 `type: "message"` 的条目（有 `role`、`text`、`at` 字段）是从哪张表、哪个函数读出来的？助手主动说的一句话能不能直接写成一条这样的条目？在 `backend-ts/src/app/feedProjection.ts` 和 `backend-ts/src/app/appContract.ts` 里找。
2. 手机端渲染 `message` 条目的代码在 `mobile/lib/features/` 的哪个文件？`role` 是助手时显示成什么样？
3. 推送 worker 现在对哪些条目发推送？任务 C 是在 `reconcilePushCards`（`backend-ts/src/app/appPush.ts`）里把未读简报加进候选的，助手消息要推送，应该在同一个地方加。确认加一个新的候选种类会不会影响 `app_push_cards` 表里已有行的对账逻辑。
4. `reminderDelivery.ts` 里"已送达"的判定条件是什么？提醒到点后如果只写进 App 信息流，这个判定该返回什么？
5. `backend-ts/src/pi/contact/contactHeld.ts` 和 `deferredOwnerNotifications.ts`（下班攒着、上班补发）在没有 IM 渠道时会不会被触发？如果会，写出触发路径。

**停止条件：** 如果问题 1 的答案是"信息流里的 message 只能来自用户和助手的对话记录，没有地方能写入一条独立的助手消息"，或者问题 2 的答案是"手机端要改界面才能显示"，停下来汇报，不要自己设计新的条目类型。

### 第 1 步：`notify_user` 落到 App

前提：第 0 步的结论已被用户确认可行。

1. 新建 `backend-ts/src/pi/contact/appContactDelivery.ts`，仿照 `pi/briefs/appBriefDelivery.ts`，提供两个函数：
   - 一个把助手的话写成信息流条目，并在同一个事务里写一条 `pi_notification_intents` 记录（`kind: "app_contact"`、`target_channel: "app"`、`state: "sent"`、`idempotency_key` 用调用方传入的 key）；
   - 一个按 `idempotency_key` 查是否已经写过（去重用）。
2. 改 `sendContactMessage`（`contactDelivery.ts`）：`route` 为空时，如果 `hasAppPushRecipient(db)` 为真且消息种类不是 `pending_digest` 也不是 `brief`，调用上面的函数，返回新的状态值 `"app_delivered"`；否则仍返回 `"not_configured"`。把 `"app_delivered"` 加进 `ContactMessageResult["status"]` 的类型。
3. 用 `grep -rn "not_configured" backend-ts/src/pi/contact backend-ts/src/pi/reminders backend-ts/src/http` 找出所有按 status 分支的地方，逐个确认 `"app_delivered"` 走的是"已送出"分支而不是报错分支。
4. 改 `notifyUserTool.ts`：收到 `app_delivered` 时给助手的说明是"已发到用户的手机 App"。
5. 按第 0 步问题 3 的结论，让推送 worker 对这类未读消息发推送，标题用通用文案（例如"玄武有话跟你说"），不带正文。
6. 文本照旧经过 `redactSensitiveText`。

测试（新建 `backend-ts/src/pi/contact/appContactDelivery.test.ts`）：

- 只有 App 设备：调用后信息流里多一条，返回 `app_delivered`，有推送且载荷不含正文；
- 同一个 `idempotencyKey` 调两次：只有一条；
- 既没有 IM 渠道也没有 App 设备：返回 `not_configured`，什么都没写；
- 配了飞书：行为和改之前一样（走 IM，不写 App 条目）；
- `pending_digest` 在只有 App 时仍然不发。

验收：`cd backend-ts && bun test src/pi/contact src/app src/http/app src/pi/briefs --timeout 60000` 全过。

### 第 2 步：提醒落到 App

1. 改 `reminderDelivery.ts`：现有顺序是"联系渠道 → `reminders.notify_route` → Attention → 不可投递"。在"Attention"之前插入一档：没有前两者、但 `hasAppPushRecipient(db)` 为真时，用第 1 步的函数把提醒写进 App，记为已投递。
2. 提醒的幂等键用提醒自己的 id 加触发时间，保证同一次触发只有一条。
3. 测试：只有 App 时到点的提醒出现在信息流且只出现一次；配了 `reminders.notify_route` 时行为不变；什么都没有时仍是原来的 `undeliverable` 行为。

验收：`cd backend-ts && bun test src/pi/reminders src/pi/contact src/app src/http/pi --timeout 60000`。

### 第 3 步：文档

在 `docs/architecture/xuanwu/0098-td6-contact-schedule-briefs.md` 的实现说明里加一段，写清楚：App 是兜底收件处、哪些种类会发、哪些不发（待决汇总）、状态值 `app_delivered` 的含义。

### T1 不许做的事

- 不改 `CONTACT_CHANNELS`，不改设置页，不加"选择 App 作为联系渠道"的开关。
- 不改 `mobile/`。
- 不动 `contactHeld.ts`、`deferredOwnerNotifications.ts`，除非第 0 步问题 5 证明必须动，并且用户同意。

---

## T2. 让助手实际用上技能和 MCP

### 背景

技能库和 MCP 已经开放给内置助手（说明见 `docs/skills.md`；工具定义在 `backend-ts/src/pi/tools/skillLibraryTools.ts`、`backend-ts/src/pi/mcp/`、`backend-ts/src/mcp/`）。但线上实际情况是：

- `GET /api/pi/skills` 返回 86 个技能，几乎全部来自 Codex（`codex-plugins` 46、`codex-home` 21、`codex-superpowers` 14、`runner-package` 5），是写代码用的。和个人助理相关的只有 `playwright`、`google-sheets` 这类。
- `GET /api/pi/mcp/capabilities` 只有一个服务 `jev-assist`。
- 没有日历、联网搜索类的技能或 MCP 服务。

所以"处理工程师工作中的一切问题"缺的是内容和验证，不一定缺代码。

### 第 1 步：调查（只读，产出一份报告，不改代码）

回答下面的问题，写进 `docs/` 下一份新的调查记录（文件名 `docs/pi-skill-usage-investigation.md`）：

1. 助手在普通对话里是怎么发现技能的？`capability_search` 和 `skill_use` 在哪些对话场景（profile）里可用？在 `backend-ts/src/pi/tools/` 和 `backend-ts/src/pi/runtime/` 里找注册位置，列出每个场景能用哪些工具。
2. 手机 App 里对助手说话（`POST /api/app/messages`）走的是哪个场景？这个场景能不能用 `skill_use`、浏览器工具（`backend-ts/src/pi/tools/browserToolProvider.ts`）、HTTP 工具（`httpToolProvider.ts`）、MCP 工具？
3. 技能调用有没有审计记录？查 `pi_action_events` 或类似表里有没有 `skill_use` 相关的事件类型，写出能统计"过去 7 天每个技能被用了几次"的 SQL。**只写 SQL，不要连线上库执行。**
4. 86 个技能里，助手场景下状态是可用的有几个？看 `GET /api/pi/skills` 返回里的 `allowed_roles`、`enabled`、`availability_status`、`missing_capabilities` 字段的含义和取值来源。
5. 新增一个 MCP 服务的完整步骤是什么（接口、配置文件、审批策略）？看 `backend-ts/src/http/pi/piMcpDiscoveryApi.ts` 和 `backend-ts/src/mcp/registry.ts`。

### 第 2 步：需要用户决定

调查报告出来后，由用户决定装哪些技能或 MCP 服务（日历用哪家、搜索用哪家）。**执行者不要自己从网上找仓库安装。**

### 第 3 步：验证脚本（用户定了装什么之后再做）

写一个只读的冒烟脚本 `backend-ts/scripts/pi-skill-smoke.ts`：对指定的 hub 地址发一条对话（例如"用 X 技能查一下明天的日程"），然后读审计记录，输出"助手有没有调用预期的技能或工具"。脚本通过环境变量拿地址和令牌，不把任何地址、令牌、用户信息写进仓库。

### T2 不许做的事

- 不安装任何技能，不注册任何 MCP 服务，不改授权策略。
- 不为了"让助手更爱用技能"去改系统提示词；如果调查发现是提示词的问题，写进报告让用户定。

---

## T3. 分拣 token 用量记录不对

### 现状

线上 100 次分拣（`GET /api/pi/inbox/triage-runs?limit=200`）的 `input_tokens` 平均只有约 3，`output_tokens` 平均约 341。一次分拣的上下文预算是 12000，输入不可能只有 3。结果是分拣成本没法统计。

读取位置：`backend-ts/src/pi/inbox/triageModel.ts:62-67`，从 `response.usage.input` / `response.usage.output` 取数；累加在 `backend-ts/src/pi/inbox/triageRunner.ts:135-137`。

### 要做的事

1. 先查清原因。最可能的情况是：模型接口把命中缓存的输入单独放在别的字段里（例如 `cacheRead`、`cacheWrite` 之类），`usage.input` 只是未命中缓存的部分。打开内置 Pi SDK（版本 1.4.0，在 `backend-ts/node_modules` 里）里 `usage` 的类型定义，确认有哪些字段。**以类型定义为准，不要猜字段名。**
2. 如果确实是缓存字段没算进去：`input_tokens` 改成"未缓存输入 + 缓存读取 + 缓存写入"的总和。如果表里已经有单独的缓存列就分开存；没有就只存总和，不要加迁移。
3. 如果不是这个原因，停下来汇报你查到的字段和实际值，不要改。
4. 测试：在 `backend-ts/src/pi/inbox/triageModel.test.ts`（没有就新建）里，用带缓存字段的假响应，断言记录下来的输入数是总和。

验收：`cd backend-ts && bun test src/pi/inbox --timeout 60000`。

---

## T4. 纠正块补"只改了项目"的纠正

### 现状

任务 B 的纠正块（`backend-ts/src/pi/inbox/triageCorrections.ts`）只收"结论改了"的标注（`expected_conclusion <> predicted_conclusion`，查询在 `inboxTriageAnnotations.ts` 的 `listInboxChatAnnotationCorrections`）。用户关提案时选"改了再建"并换了项目（结论对、项目错）时，`backend-ts/src/pi/inbox/proposalCloseReason.ts` 会写一条标注，期望结论仍是 `triage_issue`，项目写在 `expected_project` 里，所以不会进纠正块。助手下次还会选错项目。

### 要做的事

1. 先确认数据在哪：读 `proposalCloseReason.ts` 的 `recordProposalClose`，它在审计事件 `inbox.proposal_closed` 的 payload 里记了 `predicted_project` 和 `project_id`（用户改成的项目）。标注表里只有 `expected_project`，没有判断出的项目。
2. 在 `listInboxChatAnnotationCorrections` 的查询里增加一种情况：`expected_conclusion = predicted_conclusion` 且 `expected_project <> ''`，并且这次 run 对应结论的项目（`inbox_decisions.project_id`，按 `triage_run_id` 和结论找）不等于 `expected_project`。
3. `triageCorrections.ts` 里这种行渲染成：`- <时间> triage_issue 的项目判为 <旧项目>，用户改为 <新项目>：<purpose>`。项目 id 经过 `clip` 和 `neutralize`。
4. 条数上限（8）、预算（800）、排序都不变。
5. 测试加在 `triageCorrections.test.ts`：只改项目的标注会出现；项目没变的不出现；判断出的项目为空时显示"（未选）"。

验收：`cd backend-ts && bun test src/pi/inbox src/http/pi --timeout 60000`。提示词正文没变，**不要**升 `TRIAGE_PROMPT_BASE_VERSION`。

---

## T5. 回放评测看不到纠正块

### 现状

回放评测在 `backend-ts/src/pi/inbox/replay/`，用录好的消息重跑分拣来比较提示词前后的效果。它不从数据库构建上下文，所以任务 B 加的纠正块在回放里永远是空的，没法用回放衡量"纠正回流有没有让判断变准"。

### 要做的事

1. 先读 `backend-ts/src/pi/inbox/replay/` 下的全部文件，写清楚：回放是怎么构建上下文的，有没有调用 `buildTriageContext`，标注数据从哪里来。
2. 如果回放调用了 `buildTriageContext` 并且用的是一个临时数据库：在回放开始前，把标注集里属于该会话、时间早于当前这段消息的标注写进临时库，让纠正块自然出现。**时间早于当前段**这一条必须做，否则等于把答案提前告诉了模型。
3. 如果回放完全不走 `buildTriageContext`：停下来汇报，不要改。
4. 加一个开关（命令行参数或选项），默认关闭，这样旧的回放结果仍然可比。
5. 测试：开关打开时，后一段消息的上下文里出现前一段的纠正；当前段自己的标注不出现；开关关闭时上下文和现在完全一样。

验收：`cd backend-ts && bun test src/pi/inbox --timeout 60000`。

---

## T6. 界面补齐

前提：任务 D 已经 review 通过。开工前按第 0 节第 8 条读完设计规范。

### T6.1 简报投递状态文案（网页）

- 位置：`frontend/src` 下的 `contactScheduleModel.js`（用 `grep -rn "尚未选择主联系会话，只在这里" frontend/src` 找），大约第 98 行，按 `brief.delivery_status` 显示文案。现在 `app_delivered` 没有对应文案，会原样显示英文。
- 改法：加一档 `app_delivered` → `已发到手机 App`。再 `grep -rn "delivery_status" frontend/src` 找到简报卡片组件，里面只认 `sent` 的地方同样加上 `app_delivered`。
- 只改文案，不改样式。补对应的前端测试，跑 `cd frontend && bun test`。

### T6.2 绑定建议的入口

这一项**必须做**，否则任务 D 对用户不可用。做法是照抄"放权建议"（`inbox_autonomy_suggestion`）现有的整条链路，每一步都先找到放权建议对应的代码，再在旁边加一份绑定建议的。分三步，每步一个提交。

**第 1 步：后端把建议变成收件箱卡片**（`backend-ts/src/http/work/commandCenterInboxItems.ts`）

1. 把 `INBOX_PROJECT_BINDING_SUGGESTION_INTENT`（从 `pi/inbox/projectBindingSuggestion.ts` 导入）加进 `OWNED_INTENTS`。加了之后通用提醒卡里就不会再重复出现它。
2. `InboxCardKind` 类型里加 `"project_binding_suggestion"`。
3. 读 `attentionItems` 的那条 SQL 里把这个 intent 加进去。
4. 输出卡片：`inbox.kind = "project_binding_suggestion"`，带 `attention_item_id`、标题、摘要、`chat`（来自 `schema_item.inbox_chat_id`）、`project_id`、`project_name`。
5. 测试：有一条未处理的绑定建议时，`GET /api/command-center/inbox` 返回里有且只有一张这种卡，通用提醒里没有它。

**第 2 步：网页**（先读设计规范）

1. `frontend/src/api/inboxItems.js`：加 `respondBindingSuggestion(id, accept)`，POST `{accept}` 到 `/api/pi/inbox/project-binding-suggestions/${id}`。
2. `inboxItemsModel.js`：`KIND_VIEWS` 里加这一类；`inboxCardActions` 里给它两个动作，文案"绑定"和"不用了"；详情文字用后端给的摘要。
3. `InboxItemCard.jsx`：两个动作分别调用上面的函数（`true` / `false`），成功后刷新列表。
4. 样式完全复用放权建议卡，不新增任何样式。检查浅色、深色、窄屏。
5. 补前端测试，跑 `cd frontend && bun test`。

**第 3 步：手机 App**

1. `backend-ts/src/app/feedProjection.ts`：把这类建议投影成一张 `decide` 卡，主按钮"绑定"对应 approve，次按钮"不用"对应 reject。先看现有的 `decide` 卡是怎么投影的，照着写。
2. `backend-ts/src/http/app/appDecisions.ts`：加一个分支，卡片是绑定建议时调用 `respondProjectBindingSuggestion`（approve 即接受，reject 即忽略）。
3. 如果 `backend-ts/src/app/appContract.ts` 的卡片目标类型里没有能用的，就加一种；加了之后必须确认 `mobile/` 的解析代码遇到这个新值不会崩（读 `mobile/lib/contract/`）。
4. **如果手机端需要改 Dart 代码才能显示这张卡：停下来汇报**，不要改 `mobile/`。
5. 测试：`cd backend-ts && bun test src/app src/http/app --timeout 60000`。

---

## T7. 记忆检索升级（现在不做）

### 现状

`backend-ts/src/pi/memory/memoryRetrieval.ts`：按 scope 取最多 512 条，用分词、同义词表（文件开头的 `SYNONYMS`）和停用词做关键词打分，取前 24 条候选，再由同一次对话筛选。文件注释明确写了"不建第二套索引或存储"，这是有意的设计。线上现在只有 57 条记忆，关键词匹配够用。

### 什么时候做

满足任一条再开工，否则不要动：

- 线上有效记忆超过 300 条；
- 用户明确反馈"它明明记过，却没用上"，并且能给出具体例子。

### 到时候怎么做

1. 第一步不是改检索，而是建评测集：收集 30 条以上"这个问题应该召回这条记忆"的真实例子（脱敏后放进 `backend-ts/test-fixtures/`），写一个测试算召回率，记下现在的数字。
2. 第二步才选方案，候选是 SQLite FTS5 全文索引（不引入新依赖）。向量检索需要嵌入模型和新的存储，改动大，要先写 ADR 给用户确认。
3. 新方案的召回率必须高于第一步记下的数字，否则不合入。
4. 权威等级排序（`memoryAuthorityRank`）、过期（`memoryExpired`）、敏感内容过滤（`memoryPolicy.ts`）这三条规则不许变。

---

## 附：今天从线上读到的数字（2026-11-10，供对照）

- 分拣：11-05 到 11-10 共 100 次，覆盖 346 条消息，99 次成功。结论分布：忽略 34、记住 28、工程任务 19、回复草稿 14、待办 4、待复核 1。用户标注 14 条，13 条一致。
- 会话：19 个，全部来自钉钉，全部未绑定项目。
- 放权规则：4 条，全部是询问，自动执行 0 次。
- 记忆：57 条，45 条来自分拣推断。
- 简报：2 份，都是手动触发，投递状态 `not_configured`。
- 执行器：Codex、Pi、Qoder 就绪，Claude 未就绪。
