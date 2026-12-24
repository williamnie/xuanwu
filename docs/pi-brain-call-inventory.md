# 玄武模型调用点清单（R0 调查结论）

- 日期：2026-11-10
- 基线提交：`7b50b58b`
- 用途：`docs/personal-agent-backlog-2026-11-10.md` 第 3 节 R 系列的依据。R1 到 R5 都照这份清单改。
- 方法：只读。三条搜索命令（见 R0）的结果全部覆盖，并逐个打开文件核对。路径相对 `backend-ts/src/`。

> 2026-12-06（v0.4.0 M2.8）：表 1.1 里 `notification`、`manager_cycle`、`brief`、`proactive` 已拆除，新增过又删掉的 `main` 也已并入。现在 Pi 会话只剩：`chat`（玄武唯一的大脑：主人对话 + 后台回合，见 `pi/brain/brainTurn.ts`）、`acceptance`（取证，结论交大脑）、`recovery`、`memory_reflection` 和派活前审查。模型只有两档：`chat` 与 `triage`。
>
> 2026-12-23（ADR-XW-0104）：后台回合改为一件 Matter 一段会话（`pi/matters/matterSession.ts`），批准结果回到原会话；同事托付的只读专用回合已并入。只有写简报还是一次性回合。

## 0. 先看结论：和 R 系列原文对不上的地方

这几条会影响后面的任务，已同步改进 backlog 文档的 R1、R3、R5：

1. **会话标题用的是对话模型，不是分拣模型。** `pi/runtime/sessionTitleGenerator.ts:51` 直接用 Pi Supervisor 的模型（`agent`），参数是 `reasoning: "minimal"`、`maxRetries: 0`、`timeoutMs: 20_000`、`maxTokens: 1024`，和 `createPiTriageModel` 的默认值都不同。R1 里 `session_title` 必须映射到 `"chat"`，并原样传这几个参数。
2. **通知会话也用对话模型。** `notifications/agentCommunicationGateway.ts:25` 用 `getPiSupervisor(db)` 的模型，没有读 `pi.model_policy` 的 `notification` 档。模型策略里 `notification` 这一档目前没人用（`resolveModelFor` 只有 `briefs.ts:164` 和 `triageModel.ts:74` 在调）。这是现有偏差，R 系列不修，记录在这里。
3. **飞书 intake 模型在生产环境没有注入。** `http/server.ts:144` 把 `runtime.feishuIntakeModel` 传下去，但全仓没有任何非测试代码给它赋值，`http/ingress/feishuEventsApi.ts:158` 因此总是直接返回。`pi/intake/llmIntake.ts` 这条路径在生产上是死的，只有测试在用。R1 不用改它。
4. **回复影子评测的模型判断没有接上。** `pi/inbox/replyShadow.ts:236` 的 `createModelReplyShadowJudge` 没有任何非测试调用方。影子评测的确定性部分在跑，模型判断部分从未调用。R1 不用改它。
5. **对话里新增只读工具不需要改 `internalReadAuthorization.ts`。** 那个文件只给恢复决策和验收两个场景用（`pi/supervisor/issueSupervisorDecision.ts:53`、`pi/issues/issueAcceptance.ts:85`）。对话场景里，工具名不在 `pi/tools/actionToolTypes.ts` 的 `ACTION_TOOL_TYPES` 里时，`pi/tools/runtimeToolAuthorization.ts` 的 `permits` 直接放行。R3.4 第 3 步删掉。
6. **`issue_create_proposal` 不会变成手机计划卡。** 手机上的计划卡要求 `app_plans` 表里有对应行（`app/feedProjection.ts:131`），只有 `createAppPlan` 会写这张表。所以 R4 的停止条件不会命中，`dispatch_plan_propose` 需要做。
7. **`personalAgentRoutes.ts` 一个工厂喂了 4 组接口、6 个用途**（项目名片、上手、圈子、告诉 Pi），见表 1 第 17 到 21 行。

## 1. 表 1：所有模型调用点

"第三方内容"指别人发给用户的消息，或从这些消息生成的文字。"间接"指提示词里有从第三方消息推断出来的东西（例如 `source_inferred` 记忆、从收件箱建出的 issue 正文）。

"事后玄武知道吗"指对话里的玄武能不能通过现有工具查到这次调用的结果。

### 1.1 Pi 会话（`createPiRuntimeSession`，7 处）

| # | 位置 | 场景 | 谁触发 | 工具 | 第三方内容 | 输出写到哪 | 事后玄武知道吗 |
|---|---|---|---|---|---|---|---|
| 1 | `http/pi/piConversationApi.ts:193`（`openConversationRuntime`） | `chat`（评审意图时工具面为 `review`） | 用户在网页、IM、手机上说话 | `CHAT_BOOTSTRAP_TOOLS` + `capability_search/invoke` + 只读 HTTP 工具，见表 2 | 间接（推断记忆） | 对话记录；工具产生的提案、issue 等 | 是 |
| 2 | `pi/supervisor/issueSupervisorDecision.ts:51` | `recovery` | 定时：`runner/piIssueSupervisorScheduler.ts` 发现卡住的 Run | `RECOVERY_TOOLS`（只读），授权由 `piInternalReadAuthorization` 限定到该 issue | 间接（issue 正文可能来自收件箱） | `issue_supervisor_events`，再由代码执行恢复动作 | 部分：`issue_read`、`issue_execution_status` 能看到后果，看不到决策本身 |
| 3 | `pi/issues/issueAcceptance.ts:83` | `acceptance` | Run 完成：`runner/piAcceptanceDispatchGuard.ts`、`domain/handoff/acceptedDelivery.ts` | `ACCEPTANCE_TOOLS`（只读），授权同上 | 间接 | 验收结论、Attention | 部分：同上 |
| 4 | `pi/memory/memoryReflectionRuntime.ts:16` | `memory_reflection` | 队列：`agentic/memoryReflectionWorker.ts` 每 5 秒轮询 | 只有 `reflection_evidence_read`、`memory_search`、`memory_remember` | 间接 | 记忆表 | 是：`memory_search` |
| 5 | `http/pi/piProjectControlApi.ts:112`（`createManagerCycleState`） | `manager_cycle` | `runProjectPiCycle`，由 `http/pi/piApi.ts` 接口和 `agentic/` 调用 | `MANAGER_CYCLE_TOOLS`（含写：`issue_comment`、入队、`work_control`、`notify_user`） | 间接 | 对话记录（独立 conversation id）、issue 动作 | 部分 |
| 6 | `notifications/agentCommunicationGateway.ts:25` | `notification` | 通知 outbox 分发：`notifications/agentCommunicationGateway.ts` | 无（`setActiveToolsByName([])`） | 间接（通知意图里可能带提案摘要） | 通知文案与是否发送 | 否 |
| 7 | `pi/briefs/briefs.ts:169`（`defaultBriefWriter`） | `brief` | 定时（工作日早晚）和手动接口 | 无 | 否（`pi/briefs/briefFacts.ts` 只给计数和结构化事实） | `pi_briefs` 表 | 否（没有读简报的工具） |

### 1.2 直接调模型（不经 Pi 会话）

全部通过 `pi/inbox/triageModel.ts` 的 `createPiTriageModel`（内部 `completeSimple`，第 52 行），只有第 8 行例外。

| # | 位置（模型调用所在行） | 模型从哪来 | 谁触发 | 工具 | 第三方内容 | 输出写到哪 | 事后玄武知道吗 |
|---|---|---|---|---|---|---|---|
| 8 | `pi/runtime/sessionTitleGenerator.ts:51` | **自己调 `completeSimple`**，用 Supervisor 的对话模型 | Codex 线程需要标题时：`runtime/core.ts:84` | 无 | 否（Codex 会话内容，用户自己的） | 会话标题 | 无关 |
| 9 | `pi/inbox/triageRunner.ts:129` | `runtime/inboxTriage.startup.ts:23` 注入 `createPiTriageModel(db)` | 收件箱调度器（会话静默后） | 无 | **是** | `inbox_decisions`、提案、Attention、推断记忆 | 否 |
| 10 | `pi/inbox/selfReplyReview.ts:69` | `runtime/inboxTriage.startup.ts:31` 的同一个 `model` | 定时 30 秒 | 无 | **是** | 关闭待办 / 工程活 | 否 |
| 11 | `pi/projectProfile/profileDraft.ts:118`（2026-12-10 起无后台刷新） | 同上 | 新项目 / 手动重新整理 | 无 | 间接（会话里的分拣结论数、记忆） | 项目名片 | 否 |
| 12 | `pi/circle/personTopics.ts:44` | 同上 | 定时 3 小时（跟在项目名片刷新后） | 无 | **是** | 联系人"最近在聊" | 否 |
| 13 | `app/reviseProposal.ts:20` | `createPiTriageModel(db)`，测试可注入 `context.revisionModel` | 手机卡片"改一下"（`http/app/appDecisions.ts:95`） | 无 | **是**（已用 `formatUntrustedContent` 包起来） | 改写提案 payload | 否 |
| 14 | `app/appPlans.ts:76`（`planMobileMessage`） | `createPiTriageModel(db)`，测试可注入 `context.planModel` | 手机发消息，**先过第 70-73 行正则** | 无 | 否（用户本人的话） | 计划提案 + `app_plans` | 否 |
| 15 | `http/pi/piProviderModelCall.ts:67` | `createPiTriageModel(db, { pick, maxTokens: 64, timeoutMs })` | 设置页"测试连接" | 无 | 否 | 无（只测连通） | 无关 |
| 16 | `pi/inbox/replyShadow.ts:243` | `createModelReplyShadowJudge(model)`，**生产未接** | 无 | 无 | 是 | — | — |
| 17 | `pi/projectProfile/profileDraft.ts:118`（手动入口） | `http/pi/personalAgentRoutes.ts:14` 的工厂 → `http/projectProfileApi.ts:28` | 用户在名片上点"重新起草" | 无 | 间接 | 项目名片 | 否 |
| 18 | `pi/onboarding/onboardingKnow.ts:86` | 同上工厂 → `http/pi/piOnboardingApi.ts:59,67` | 上手第 1 步 | 无 | 否（本机 Codex / Claude 记忆文件） | 汇总卡 | 否 |
| 19 | `pi/onboarding/onboardingSay.ts:65` | 同上工厂 → `http/pi/piOnboardingApi.ts:81` | 上手页底部"对 Pi 说" | 无 | 否 | 跳步、记忆（`user_explicit`） | 记忆部分是 |
| 20 | `pi/projectProfile/profileDraft.ts:118`（批量入口 `onboardingProfiles.ts:37`） | 同上工厂 → `piOnboardingApi.ts:75`、`http/pi/circleApi.ts:31` | 上手 / 圈子里"一次写好" | 无 | 间接 | 项目名片 | 否 |
| 21 | `pi/tell/tellPi.ts:107` | 同上工厂 → `http/pi/tellApi.ts:21` | 会话旁边"告诉 Pi"一句纠正 | 无 | 可能（读会话和对方信息，`tellPi.ts:14-15`） | 记忆、改绑项目、人的分档、关闭事项 | 记忆部分是 |
| 22 | `pi/intake/llmIntake.ts`（`LlmIntakeModel`） | `http/server.ts:144`，**生产未注入** | 无 | — | — | — | — |
| 23 | `skills/business/skillDiscovery.ts`（`runSkillDiscovery`） | `createBrainModel(db, "skill_discovery")`（对话模型档） | `runtime/skillDiscovery.startup.ts` 每 30 分钟检查，满 2 天跑一次；`POST /api/pi/skill-candidates/discover` 手动 | 无 | **是**（已用 `formatUntrustedContent` 包起来） | 候选技能提案（ADR-XW-0101），不安装不授权 | 账本 `origin=skill` |
| 24 | `pi/ownSessions/ownSessionSummaries.ts`（`runOwnSessionSummariesOnce`） | `createBrainModel(db, "own_session_summary")`（分拣模型档） | agentic 周期：自开会话停下 20 分钟或结束后，每周期最多 4 个 | 无 | **是**（会话原文经 `neutralize` 放进 `<xuanwu-source>`） | 会话总结 `own_session_summaries`（ADR-XW-0102） | 账本 `origin=own_session` |
| 25 | `pi/precedents/handlingCaseSettle.ts`（`settleHandlingCases`） | `createBrainModel(db, "handling_case")`（分拣模型档） | 后台每 30 分钟最多 5 条：消息出结论满 6 小时，且有任务、用户回复或自开会话作依据 | 无 | **是**（消息原文与依据放进 `<xuanwu-source>`） | 先例 `handling_cases`（ADR-XW-0103） | 调用账本 |
| 26 | `pi/memory/projectNotes.ts`（`runProjectNotes`） | `createBrainModel(db, "project_notes")`（记忆模型档） | 项目有没提炼过的导入笔记时在后台跑，失败一小时后重试 | 无 | **是**（笔记放进 `<xuanwu-source>`） | 项目须知（`pi_memory_items`，ADR-XW-0103 §8.5） | 调用账本 |
| 27 | `pi/memory/projectNotePick.ts`（`pickProjectNotes`） | `createBrainModel(db, "project_note_pick")`（分拣模型档） | 任务开工前一次，项目有须知才调用，45 秒超时不拦任务 | 无 | **是**（须知和任务正文） | 任务事件 `issue.project_notes_picked.v1` | 调用账本 |
| 28 | `skills/business/skillAutoCheck.ts`（`skillMayRunUnasked`） | `createBrainModel(db, "skill_auto_check")`（分拣模型档） | 放开自动的技能每次动手前一次，清单写了 `auto_when` 才调用；核对不了就留卡 | 无 | **是**（会话消息放进 `<xuanwu-source>`） | 只决定自动还是留卡（ADR-XW-0103 §7.6） | 账本 `skill_auto_held` |
| 29 | `pi/backstop/stalledCheck.ts`（`confirmStalledWork`） | `createBrainModel(db, "stalled_check")`（分拣模型档） | 每天早报前最多一次，有停了一天以上的事才调用；核对不了就不提 | 无 | **是**（会话总结和任务标题放进 `<xuanwu-source>`） | 早报「做到一半停下的」（ADR-XW-0103 §6.2） | 调用账本 |
| 30 | `pi/matters/matterDeliveryCheck.ts`（`questionForDelivery`） | `createBrainModel(db, "matter_delivery_check")`（对话模型档） | 事项会话每次用 `matter_deliver` 推送前一次，已经在问主人的不调用；30 秒超时，失败照原文发 | 无 | **是**（事项里的消息放进 `<xuanwu-source>`） | 只在汇报末尾补一句问话（ADR-XW-0104 §7） | 调用账本 |
| 31 | `pi/matters/ownerPromises.ts`（`offerOwnerTodos`） | `createBrainModel(db, "owner_promise")`（对话模型档） | 主人自己回了话、作废了草稿后一分钟，每条回复一次；12 小时以前的不看 | 无 | **是**（聊天前后文放进 `<xuanwu-source>`） | 「记成待办？」卡，主人点了才建待办（ADR-XW-0104 §7） | 审计 `matter.owner_promise_checked` |
| 32 | `pi/matters/ownerStopCheck.ts`（`stopWhatOwnerCalledOff`） | `createBrainModel(db, "owner_stop_check")`（对话模型档，low） | 主人每说一句话、且后台有活时，在大脑回话之前一次；没答成的，回合跑完再问一次。8 秒超时，不重试 | 无 | **间接**（事项标题、委托原话、最近几句对话，按数据格式放） | 确实叫停就当场停掉那件事；没核对清楚时先扣住这一轮的回复（ADR-XW-0104 §8） | 调用账本 |

合计：在用的 7 个 Pi 会话 + 15 个直接调用点（第 8–15、17–21、23–24 行；16、22 未启用）。用 `completeSimple(` 的源文件只有两个：`pi/inbox/triageModel.ts:52`、`pi/runtime/sessionTitleGenerator.ts:51`。

## 2. 表 2：对话场景的工具

> 2026-11-19 更新：常驻工具从 56 个减到 33 个（含 `playbook_read`），名单以 `pi/tools/builtinToolRegistry.ts` 的 `CHAT_BOOTSTRAP_TOOLS` 为准。其余工具照常注册与授权，经 `capability_search` 找到、`capability_invoke` 调用。对话系统提示词里的 issue 规划、issue 生命周期、工作控制、本地工作区、技能/MCP 规程改为手册（`pi/runtime/chatPlaybooks.ts`），玄武做那类事前用 `playbook_read` 读。下表是 R0 时的记录。

来源：`pi/tools/builtinToolRegistry.ts:60-70` 的 `CHAT_BOOTSTRAP_TOOLS`，加上 `pi/tools/piRuntimeTools.ts:219-221` 总是附上的 `capability_search`、`capability_invoke`、`context_status`。

**直接可用：**

| 类别 | 工具 |
|---|---|
| 技能 | `skill_use` |
| 项目 | `project_status`、`project_list`、`project_create` |
| 任务（issue） | `issue_list`、`issue_status_summary`、`issue_execution_status`、`issue_read`、`issue_create_proposal`、`issue_create_batch_proposal`、`issue_enqueue_proposal`、`schedule_create`（提醒 / 定时执行已有 Issue / 周期新建 Issue）、`issue_status_update`、`issue_completion_watch_create/list/cancel` |
| Work 与会话 | `work_list`、`work_read`、`session_list`、`session_read_summary`、`agent_catalog_list` |
| 仓库 | `repo_search`、`repo_read_excerpt`、`repo_tree` |
| 工作区 | `workspace_make_directory`、`workspace_write_file`、`manual_context_intake` |
| 记忆 | `memory_search`、`memory_remember` |
| 通知 | `notification_preference_read`、`notification_preference_update`、`notify_user` |
| 原语 | `read`、`grep`、`find`、`ls` |
| 能力搜索 | `capability_search`、`capability_invoke`、`context_status` |

**要先 `capability_search` 才能找到的**：技能管理（`skill_list`、`skill_read`、`skill_recommend`、`skill_install` 等）、MCP（`mcp_registry_list`、`mcp_capability_read`、`mcp_resource_list/read`）、supervisor 控制工具、`runner_settings_read/update`。另外，注册表里权限为 `read` 的 HTTP 类工具会经 `pi/tools/readOnlyRuntimeTools.ts` 直接挂上。

**确认：没有任何工具能读** 收件箱会话与消息、分拣结论、待批提案（`pi_action_proposals`）、手机动态卡片、简报、联系人 / 圈子、放权执行记录。`pi/contact/pendingDecisions.ts` 的 `listPendingDecisions` 只被"联系我"的指令和汇总使用，不是工具。

## 3. 表 3：手机 App 会调模型的接口

| 接口 | 文件 | 最终调到 |
|---|---|---|
| `POST /api/app/messages` | `http/app/appApi.ts:90-108` | 正则命中或有未完成的计划追问 → 表 1 第 14 行；否则 → 第 1 行（会话 id 固定 `xuanwu-mobile`） |
| `POST /api/app/cards/:id/decision`，`decision = request_changes` | `http/app/appDecisions.ts:95` | 第 13 行 |
| `POST /api/app/cards/:id/decision`，批准且卡片是计划 | `http/app/appDecisions.ts:111-116` | 不调模型（建 issue 后直接入队） |
| `POST /api/app/cards/:id/followup` | `http/app/appFollowup.ts` | 不调模型（固定文案的"合并部署到 dev"计划） |
| 其他 App 接口 | — | 不调模型 |

## 4. 五个问题

**问题 1：新增一个对话可用的只读工具要改哪几个文件？**

以 `notify_user` 为例追了一遍，注册链是：

1. 定义工具：新文件（照 `pi/contact/notifyUserTool.ts`），导出名字常量和 `create…Tools(db, context)`。
2. `http/pi/piProjectTools.ts`：`PI_ALLOWED_TOOLS`（第 25-35 行）加名字；`createPiProjectTools`（第 37-74 行）加创建调用。`pi/tools/piRuntimeTools.ts:180` 的 `availableTools` 从 `PI_ALLOWED_TOOLS` 里挑，不在这个列表里的工具不会出现在对话里。
3. `pi/tools/builtinToolRegistry.ts`：只读工具加进 `READ_TOOL_NAMES`（第 22-51 行），否则权限会被当成 `write`；要在对话里直接可用就加进 `CHAT_BOOTSTRAP_TOOLS`（第 60-70 行），否则只能经 `capability_search` 找到。
4. 快照：`pi/tools/__snapshots__/runtimeToolAuthorization.test.ts.snap`，用 `bun test src/pi/tools -u` 更新。

不需要改的：`pi/actions/internalReadAuthorization.ts`（见第 0 节第 5 条）；`pi/tools/actionToolTypes.ts`（只读工具不映射动作类型时，对话里直接放行；**写**工具如果要受 Action Gate 授权过滤，才需要在这里登记动作类型）。

**问题 2：工具在创建时访问数据库会不会崩？**

会。`builtinToolRegistry.ts:130` 的 `piActionTools()` 用 `createPiProjectTools({} as RunnerDatabase)` 生成注册表，这是一个空对象，任何 `db.sqlite` 访问都会抛 `TypeError`。现有工具都只在 `execute` 里访问数据库（例如 `notifyUserTool.ts:123` 在函数体里，不在创建时）。新工具必须同样做。

**问题 3：`channelContext` 怎么进系统提示词？每回合都重新生成吗？**

- `preparePiConversationTurn.ts:71` 把续接上下文和 IM 上下文拼成 `channelContext`，经 `openConversationRuntime` 传给 `createPiRuntimeSession`。
- `http/pi/piRuntimePrompt.ts:22-30` 按场景分派；`chat` 走 `buildPiChatSystemPrompt`，第 67 行把 `channelContext` 原样放进系统提示词数组。这个数组只用于 `chat` 场景。
- **每个回合都重新生成**：`preparePiConversationTurn` 每回合都调 `openConversationRuntime`，每回合都新建 runtime 并重建系统提示词，对话历史从会话文件（`session_file`）恢复。所以 R3 的现状摘要放进 `channelContext`，每回合都是新的。

**问题 4：有没有现成的模型用量表？**

- 分拣的用量记在 `inbox_triage_runs` 表的 `input_tokens`、`output_tokens` 列（`db/schema/096_inbox_domain.ts:55`）。
- `usage/pi.ts` 统计 Pi 用量的方法是读会话文件（JSONL），不是数据库表；只覆盖有会话文件的 Pi 会话，不覆盖直接调用。
- 没有通用的模型调用用量表。R1 按原计划用 `createPiActionEvent` 写 `event_type = "brain.model_call"`，不新建表。

**问题 5：新增一个场景（profile）要改哪些地方？**

加 `brief` 的提交是 `894d389c`（和 Soul 混在一起，不是干净的模板）。按代码里列出场景的位置整理如下，R5 加 `inbox_review` 时逐个改：

| 文件 | 改什么 |
|---|---|
| `pi/runtime/runtimePromptProfile.ts:3-11` | `PI_RUNTIME_PROMPT_PROFILES` 加场景名 |
| `pi/tools/toolProviderEnvelope.ts:13` | `PI_RUNTIME_TOOL_PROFILES` 加场景名（有工具的场景才需要） |
| `pi/tools/builtinToolRegistry.ts:182-196` | 新建工具集合（照 `RECOVERY_TOOLS`），在 `runtimePolicy` 里加一行 `if (… .has(name)) profiles.push("<场景>")` |
| `pi/tools/piRuntimeTools.ts:209-234` | `selectedToolNames`、`runtimeToolProfile`、`surfaceMode` 三处确认新场景走通用分支（非 `chat` 的场景默认返回场景名本身，一般不用改，但要读一遍确认） |
| `http/pi/piRuntimePrompt.ts:22-30` | `switch` 里加 `case`。结构化输出场景用 `buildPiInternalSystemPrompt` |
| `pi/runtime/runtimeContextEnvelope.ts:16` | 需要 run 记忆的场景才改（`inbox_review` 不需要） |
| `http/pi/piRuntimePromptSummary.ts`、`http/pi/piRuntimeResources.*` | `brief` 提交改过这几个文件，加场景时 `grep -n "brief" ` 看是否有按场景名分支的地方 |
| 测试 | `http/pi/piRuntimePrompt.test.ts` 有按场景逐个断言的用例，要补新场景 |

TypeScript 的 `switch` 没有 `default`，加了场景名但漏了 `case` 时 `tsc` 会报错，可以用来检查有没有漏。
