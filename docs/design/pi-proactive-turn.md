# 玄武主动回合（设计稿，R7）

- 状态：用户已于 2026-11-10 确认第 9 节；T1 已完成；2026-11-11 已实现，实现说明见第 10 节。
- 日期：2026-11-10
- 基线提交：`985db9a3`
- 前置：`docs/personal-agent-backlog-2026-11-10.md` 第 3 节 R1–R6（统一入口、账本、现状摘要、只读工具）。路径相对 `backend-ts/src/`。

## 1. 要解决的问题

R3 之后，玄武在用户说话时能看到全局；但用户不说话时，"要不要主动找用户、说什么"仍然由几条互不相识的后台路径各自决定：

- 简报只看事实清单写正文，不知道玄武白天跟用户聊过什么；
- 通知会话只改写一组通知的措辞，不知道同一时间还有别的事要说；
- 没有任何一条路径会在"有件要你定的事已经放了两小时"时，像助理一样提醒一句。

目标：把"需要模型判断值不值得说"的那部分收成一种回合——**玄武被定时或事件叫醒，看一眼现状，自己决定要不要找用户、说什么**。确定性的告警和到点提醒不经过模型，保持原样。

## 2. 现在有几个后台路径在决定"要不要找用户"

| 路径 | 谁触发、多久一次 | 看哪些数据 | 用模型吗 | 输出 | 用户在哪里看到 |
|---|---|---|---|---|---|
| 早晚报 `pi/briefs/briefs.ts` | 自动管理调度器每 30 秒一轮（`runner/piAutoManageScheduler.cycles.ts` 的 `contact_cycle` 阶段 → `pi/contact/contactScheduler.ts`），到作息里的早晚报时刻才生成；也可手动 | `pi/briefs/briefFacts.ts` 的结构化事实：收件箱计数、待决事项、在跑任务等 | 是，`brief` 场景，无工具 | `pi_briefs` 一行；经联系我渠道或 App 推送送达 | IM 一条消息，或 App 动态里的简报卡 |
| 待决汇总 `pi/contact/pendingDigest.ts` | 同上，每轮 | 待批的提案和动作 | 否 | 一条汇总消息（只有 IM 渠道时） | IM |
| 下班攒着、上班补发 `pi/contact/deferredOwnerNotifications.ts`、`flushHeldContactIntents` | 同上，每轮 | 被作息拦下的通知 | 否 | 补发 | IM |
| 通知措辞 `notifications/agentCommunicationGateway.*` | 同一调度器的 `agent_communications` 阶段，每轮把待发的通知意图分组 | 一组通知意图（任务状态变化、验收、恢复等） | 是，`notification` 场景，无工具 | 决定发或不发、写措辞，进 IM 发件箱 | IM |
| 项目巡检 `http/pi/piProjectControlApi.ts` 的 `runProjectPiCycle` | **只在显式调用时**（接口或 agentic 客户端），不是定时 | 一个项目的任务、执行、记忆 | 是，`manager_cycle` 场景，有写工具和 `notify_user` | 任务动作、可能找用户 | IM / 动态 |
| 心跳 `pi/heartbeat/heartbeatOrchestrator.ts` | 只在接口 `http/pi/piHeartbeatApi.ts` 调用时 | 项目信号 | 不调模型（`model: ""`） | 信号记录 | 不直接找用户 |
| Guardian 告警 `pi/guardian/` | 调度器的 watchdog 阶段，按规则 | 基础设施状态 | 否 | 告警，紧急的走联系我渠道 | IM / 网页 |
| 到点提醒 `pi/reminders/reminderDelivery.ts` | 自动化调度到点 | 提醒内容 | 否 | Attention 条目、通知 | 网页 / IM |
| 手机推送 `app/appPush.ts` | 推送 worker | 动态里的新卡片 | 否 | 不带正文的推送 | 手机通知栏 |

## 3. 哪些合并成主动回合，哪些不合并

判断标准：**确定性规则已经能定"要不要说"的，不合并；要靠模型判断"值不值得打扰"的，合并。**

| 路径 | 结论 | 理由 |
|---|---|---|
| Guardian 告警 | 不合并 | 基础设施故障必须确定性送达，不能被模型"判断不值得说"吞掉 |
| 到点提醒 | 不合并 | 用户约好的时间，到点就提醒，不需要判断 |
| 手机推送 | 不合并 | 只是"有新卡片"的信号，不含判断 |
| 待决汇总、下班补发 | 不合并 | 确定性规则；App 用户本来就不收汇总 |
| 心跳 | 不合并 | 不调模型，不找用户 |
| 早晚报 | **合并** | 现在是"按事实清单写一段话"；改成主动回合后，玄武能结合账本和对话写，并能决定今天要不要特别提醒某件事 |
| 通知措辞 | **第二阶段再合并** | 它每 30 秒处理一组通知，量大、要低延迟；先保留，等主动回合稳定后再看能不能并入 |
| 项目巡检 | 不合并 | 它是"管项目"的动作回合，有写工具；主动回合只读、只能找用户，两者职责不同 |

## 4. 主动回合的形状

### 4.1 什么时候叫醒

| 触发 | 条件 | 频率上限 |
|---|---|---|
| 定时 | 上班（作息里的上班时间，取代早报）、午间、下班前（取代晚报）。午间默认开，可在设置里关 | 每个时刻每天一次 |
| 事件 | 账本里出现 `importance = needs_owner` 的行，并且该事项超过 N 分钟还在等用户 | 同一事项只叫醒一次；两次事件触发之间有最小间隔 |

事件触发的三个数都做成设置（`GET/PUT /api/pi/contact/settings` 里的 `proactive` 一组，网页和 App 设置页可改），不写死：

| 设置 | 默认 | 可调范围 |
|---|---|---|
| `proactive.wait_minutes`：事项等多久才提醒 | 60 | 10–1440 |
| `proactive.event_daily_limit`：事件触发每天最多几次 | 12 | 0–100（0 = 关掉事件触发） |
| `proactive.event_min_gap_minutes`：两次事件触发最小间隔 | 30 | 0–720 |
| `proactive.midday_enabled`：午间回合 | 开 | 开 / 关 |

这些只决定"叫醒玄武看一眼"的次数；真正发出去的话仍受第 5 节的每日上限和紧急次数约束，叫醒了也可以 `speak = false`。

### 4.2 给它看什么

- R3 的现状摘要（等你决定、在跑、最近 24 小时）；
- 上一次主动回合之后的账本行（`listBrainEvents({ sinceId })`）；
- 和对话一样的长期记忆检索。

### 4.3 它能做什么

- 只读：R3 的 5 个全局工具，加上 `issue_list`、`issue_read`、`work_list`、`work_read`、`project_status`、`memory_search`；
- 写：只有 `notify_user`（找用户说一句话）。
- 不能建任务、不能发外部消息、不能批准任何东西、不能改卡片。

### 4.4 输出

固定 JSON：

```json
{ "speak": true, "urgent": false, "text": "给用户的话（≤ 300 字）", "refs": ["card:proposal:…"], "reason": "为什么现在说" }
```

`speak = false` 时什么都不发，只在账本里记一行"看过，不用打扰"。定时回合（取代早晚报）总是要说，`text` 就是简报正文，写进 `pi_briefs`，沿用现有的送达和已读逻辑。

### 4.5 实现位置（给后续任务的建议）

- 新场景 `proactive`：照 R5 的 `inbox_review` 加场景的做法（`docs/pi-brain-call-inventory.md` 问题 5 的表）。
- 叫醒逻辑放在 `pi/brain/proactiveTurn.ts`，由自动管理调度器的 `contact_cycle` 阶段调用，替换 `runBriefSchedulerOnce` 的生成部分；简报的存储、送达、已读不变。
- 事件触发读账本，不新建表；"同一事项只叫醒一次"用账本里一行 `origin = proactive` 的记录判断。

## 5. 和已有上限的关系（沿用，不另写一套）

| 已有机制 | 位置 | 主动回合怎么用 |
|---|---|---|
| 每日上限 `daily_limit`（默认 100）、紧急次数 `urgent_per_day`（默认 3） | `pi/contact/contactSettings.ts`、`notifyUserTool.ts` | 主动回合经 `notify_user` 说话，自动受这两个上限约束 |
| 下班免打扰 | `pi/contact/userSchedule.ts`、`contactHeld.ts` | 非紧急的话下班时攒着，上班补发，和现在一样 |
| 手机推送合并与作息 | `app/appPush.ts` | 只有 App 时，话写进 App 信息流，由推送 worker 按原逻辑推送（依赖 T1） |
| 简报已读 | `pi/briefs/briefs.ts` 的 `markBriefRead` | 定时回合的正文仍是 `pi_briefs` 一行，已读逻辑不变 |

另外加一条主动回合自己的上限：**事件触发每天最多 `proactive.event_daily_limit` 次（默认 12，可调）**，超出只记账本不发。

## 6. 依赖

1. **T1（App 接收"联系我"消息）必须先完成。** 现在 `notify_user` 在只有 App 的用户那里返回 `not_configured`，主动回合说的话用户收不到。
2. R2 账本里 `needs_owner` 行的覆盖面要够：交付、恢复决策、自动执行失败、新提案已覆盖；运行失败还没挂（R2 实施记录）。

## 7. 怎么验证没有变得更吵

上线前后各统计 7 天：

- 用户每天收到的主动消息条数（简报 + `notify_user` + 通知），分渠道；
- 其中被用户点开或回复的比例（App 卡片已读、IM 回复）；
- 事件触发回合里 `speak = false` 的比例。

验收标准建议：上线后每天主动消息条数不超过上线前，被点开比例不下降。达不到就先关事件触发，只保留定时回合。

## 8. 不做什么

- 主动回合不建任务、不发外部消息、不批准任何东西、不改卡片。
- 不替代 Guardian 告警和到点提醒。
- 不新建"主动消息"表，话通过 `notify_user` 和 `pi_briefs` 送达。
- 第一版不并入通知措辞路径。

## 9. 要用户确认的事

用户 2026-11-10 的答复：

1. 早晚报改由主动回合生成：**同意**。
2. 事件触发的阈值：**做成设置，默认放宽**。原提案"等 120 分钟、每天 4 次"太少；改为第 4.1 节的四项设置，默认等 60 分钟、每天 12 次、间隔 30 分钟。
3. 午间回合：**默认开**，设置里可关。
4. 先做 T1，再实现本设计：**同意**。

## 10. 实现说明（2026-11-11）

代码：`backend-ts/src/pi/brain/proactiveTurn.ts`（+ test）、`pi/contact/contactSettings.ts`（`proactive` 设置）、`pi/briefs/briefs.ts`（`scheduledBriefWriter`）、`runner/piAutoManageScheduler.cycles.ts`（`proactive_turn` 阶段）。场景按 `docs/pi-brain-call-inventory.md` 问题 5 的表登记。

与上文的细化或偏离：

- **设置**：`proactive` 一组共六项：`enabled`（默认开，关掉后早晚报回到原写法，不做午间和事件回合）、`wait_minutes` 60、`event_daily_limit` 12、`event_min_gap_minutes` 30、`midday_enabled` 开、`midday_at` "12:30"。改设置用 `PUT /api/pi/contact/settings`，传 `{"proactive": {...}}` 部分更新，越界或未知字段返回 400。网页在「设置 · 通知与外部连接 · 联系我与通知」的 PROACTIVE 一节可改（`frontend/src/pages/contact/`）；App 设置页暂未加。
- **说话**：回合没有 `notify_user` 工具，也没有任何写工具。代码按输出 JSON 调 `sendContactMessage`（kind `pi_user_notice`），效果和 `notify_user` 相同：受每日上限、紧急次数、下班攒着约束；没有 IM 渠道时按 T1 写进 App。事件和午间回合的话截到 300 字。
- **早晚报**：简报流水线的写手先跑主动回合（`speak` 必须为 true，正文必须保留每件待决事项的 `#编号` 和原摘要），拿不到合格输出时退回原来的无工具写手，再不行退回事实清单；`bodyCoversFacts` 校验不变。
- **午间**：工作日、上班时间内、`midday_at` 之后两小时内跑一次，可以不说。
- **事件**：看最近 24 小时账本里 `needs_owner` 的事项。`proposal:` 和 `pi_action:` 读权威表判断是否仍在等；其余引用看账本里之后有没有同一事项的新记录。一次回合最多带 5 件。"同一事项只叫醒一次"、每日上限、最小间隔都用 `origin = proactive` 的账本行判断（`detail.subject_refs`）。
- **调度**：在 agentic 周期里 `contact_cycle` 之后的独立阶段 `proactive_turn`，一次最多一个回合（模块内互斥），120 秒超时，出错只记账本。
- **数据隔离**：账本、对话、事件事项都用 `formatUntrustedContent` 包成数据块给模型。
