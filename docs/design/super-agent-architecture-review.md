# 对照 DeepSeek Super-agent 的玄武架构评估

- 状态：分析稿（非 canonical；结论需经后续 ADR 落地）；2026-11-03 补充第 9 节代码核实结果
- 日期：2026-11-02
- 参照：DeepSeek Harness 团队《Super-agent 设计探索：迈向更自主的 Agent 系统》（知乎专栏，2026-10-31）
- 相关合同：ADR-XW-0001、0088、0092、0098（Proposed）、`docs/design/remote-agent-plan.md`

## 1. 结论

1. **不需要推倒重来。** Super-agent 的五个模块里，玄武已经有四个的骨架：PI Supervisor ≈ Router 层，Run/Attempt ≈ Worker 层，`xuanwu node` ≈ 端侧 daemon（BYOM），Guardian ≈ Watchdog。第五个"事件驱动"，ADR-XW-0098 的 Inbox 已经设计了一半。
2. **玄武有一层 Super-agent 没有：完成判定权。** Super-agent 的 Worker 汇报完，Router 就采信；Watchdog 只看"有没有进展"。玄武由 Supervisor 依据 Evidence 判定 Work 是否完成。这是差异化定位，后续演进不能削弱它。
3. **真正缺的是"事件面"。** 玄武现在仍以"一条消息驱动一次 PI 回合"为主：IM 不攒批，后续消息不能直通到执行中的 Run，没有投机执行，PI 也没有沿引用图逐跳召回的能力。需要升级的是事件进入系统之后的过滤、路由、合并和上下文组织这一层，而不是 Work/Run/Evidence 内核。
4. **Personal agent 方向已经由 ADR-XW-0098 部分放开。** Super-agent 文章也明确说，个人助手和研发 Agent 在底层会采用相近的架构。所以本文的建议同时服务 0098 的 Inbox 和现有的工程对话入口，不另起一套。

## 2. Super-agent 要点摘要

目标：Agent 从"单个 Session"变成连续存在的实体，具备四个特征：**连续**（跨信道是同一个 Agent）、**高效**（多任务并行、不阻塞）、**主动**（观察环境、该出手才出手）、**持久**（始终在线、自愈）。

| 模块 | 核心做法 |
| --- | --- |
| 双层架构 | 常驻 Router 负责对外交互、全局协调和记忆，自己不执行任务（可以不挂 Bash，用轻量模型）；Worker 上下文隔离，用最强模型，只向 Router 汇报 |
| Router 批处理 | 推理期间积压的 Trigger 合并到下一次调用。实测到达速率从每分钟 1 条升到 40 条时，batch 从 1.0 升到 2.8，单次耗时从 2.5s 增到 3.9s，单个决定的分摊耗时从 6.4s 降到 1.6s |
| 事件驱动 | 群聊、邮件、日程、Code Review、CI 统称 Trigger。两级过滤：程序规则是 fast path，LLM 语义判断是 slow path |
| 订阅与直通 | 同一个 PR、IM 话题或邮件串构成一个 Thread。Router 冷启动 Worker 后由 Worker 订阅该 Thread，后续事件由程序直接投给 Worker；Thread 和 Worker 是多对多关系。实测去掉直通后，完成时间不变，但 Router 决策多约 30%，读缓存 token 多 37% |
| Inline & Spill + 链式召回 | 把上下文窗口当 cache 管：近期信息内联，长内容溢出成摘要加续读入口。对象带唯一 ID，注入时内联下一跳的 ID，形成引用图，按需多跳展开 |
| 投机执行 | 收到会议邀约就预查日程、起草回复；群里讨论 bug 时在后台静默复现，修好了才交付，否则不出声 |
| 全双工交互 | 耗时工具改成 `start()`/`stop()`，结果作为事件回灌，前台对话不阻塞 |
| 多信道带宽 | IM 低打扰，单条回复不超过 100 词；GitHub/邮件结构化输出 |
| 存算分离 | Agent Loop 放无状态云容器，状态入库；重状态的执行环境留在原地，端侧只跑轻量 daemon |
| Watchdog | 独立 Session 由定时消息驱动，既监控基础设施，也用模型判断 Worker 有没有实质进展、是否偏离目标 |
| 开放问题 | Router 如何扩展、脱离 Session 后的交互形态、A2A 与上下文边界、安全与隐私（云端被攻破则所有端侧设备暴露；凭据不应进入模型上下文） |

## 3. 逐项对照（已核对代码）

| Super-agent | 玄武现状 | 判断 |
| --- | --- | --- |
| Router 层 | PI Supervisor：承接 Web/IM 对话，建 Work、派发、审批，自己不改代码 | ✅ 对齐 |
| Worker 层 | Run/Attempt 交给 Codex/Claude/Pi/Qoder 执行，结果经 Evidence/Handoff 回收，Worker 不直接对外说话 | ✅ 对齐，而且多了完成判定 |
| Router 批处理 | `integrations/im/imConversationCoordinator.ts`：每条消息一次 PI 调用，不合并积压；同一会话忙时直接 409 报错，Telegram 全局串行（见 9.1） | ❌ 缺失，且有用户可见的问题 |
| 两级过滤 | 对话入口：IM 白名单加 mention 解析（`telegramEvents.ts`、`feishuEvents.ts`），只有"显式请求"一档。Inbox：0098 设计了插件和会话三档（`triage`/`context_only`/`excluded`）作为 fast path，单次结构化分拣作为 slow path | 🟡 Inbox 已设计，对话入口没有"候选"档 |
| Thread 概念 | IM：`imConversationRouting.ts` 按 thread/chat 映射 PI 会话。GitHub：issue 级评论游标，`/xuanwu answer` 等命令由程序直接落到 issue（`issueHumanBridge.ts`），非命令评论记成 `github_untrusted_supplement` 事件 | 🟡 Thread → PI 会话有了；Thread → Work 只有 GitHub issue 这一条 |
| 订阅与直通 | Xuanwu 自己开的草稿 PR：review、`/xuanwu revise`、CI 失败会由程序直通 `continueRepair`，不经 PI（`issueDelivery.ts`）。通用 git webhook 能建 `git_work` 链接，但没有消费方。IM 回复通知能解析出 `targetIssueId`，但仍进 PI 回合。所有 provider 的 `steerWhileRunning` 都是 `false`（见 9.2） | 🟡 已有一条直通实现，需要抽象推广 |
| Inline & Spill | ADR-0092：IM 增量投影、bootstrap tools 加 `capability_search`、超预算换 Session、最小 capsule | ✅ 思路一致 |
| 链式召回 | `memoryRetrieval` 按任务召回记忆；Work/Run/Evidence/Handoff 都有 ID，但 PI 注入时没有系统地内联"下一跳 ID + 摘要" | 🟡 对象图有，召回协议没有 |
| 投机执行 | 没有 | ❌ 缺失 |
| 全双工 | PI 建完 Work 后台排队执行，PI 回合不等 Run 完成；Run 有 interrupt/supersede | ✅ 架构层已经是异步的 |
| 多信道带宽 | IM 发简短通知，Handoff/PR 结构化；但没有按信道写成可测的硬约束 | 🟡 |
| 存算分离 / BYOM | `xuanwu node`：节点主动连回中心，状态全在中心 DB，节点只执行（`backend-ts/src/nodes/`） | ✅ 已交付，形态几乎一致 |
| Watchdog | Guardian 盯基础设施卡死；Issue Supervisor 调度器对 15 分钟无更新、会话已停、Provider 报错的 Run 做 LLM 恢复决策，并有连续无进展预算（见 9.3） | 🟡 时间型巡检已有；**"活跃但原地打转或偏离目标"没人看** |
| 安全（8.4） | 中心在用户机器上加内网/Tailscale；Action Gate；外部内容一律当数据（0098 §2.3）；凭据不入上下文 | ✅ 比 Super-agent 保守，这是玄武的优势 |

## 4. 是否需要升级架构

**内核（Work → Run → Evidence → Handoff/Attention、Provider 适配、节点）不需要升级。** 需要的是在 PI 前后补一层"事件平面"，把现在"每条消息打一次 PI"的路径改成：

```
Trigger 源（对话入口 / Inbox 插件 / GitHub / CI / webhook / 定时）
        │  统一写入 external_events（已有）
        ▼
 ① fast path 规则过滤（来源/会话三档/白名单/mention）
        ▼
 ② Thread 解析 ──已订阅──► 直通到 Work（追加 issue 事件 / 排队给下一回合 / 能 steer 就 steer）
        │未订阅
        ▼
 ③ 按会话合并积压 → PI 回合（Router）
        │  内联下一跳 ID，按需链式召回
        ▼
 ④ 建 Work / 订阅 Thread / 回复 / 投机 Work
        ▼
 Run（Worker）→ Evidence → Handoff/Attention → 按信道带宽合同输出
        ▲
 Guardian：基础设施 watchdog + 新增的进展语义巡检
```

这层改造和 0098 阶段 B 的"chat 级静默窗、单次结构化分拣、context bundle 修正"都在事件进入系统的这一层，但服务两条按 0098 §2.3 分开的路径：对话入口（用户本人的指令，走 PI 会话）和 Inbox（第三方消息，永远是数据，走分拣）。两者的合并时机各自实现，共享的是 Work、授权和 Thread 直通，而不是调度器（见第 11 节更正）。

## 5. 建议新增的部分

按收益和成本排序。每项都要在动手前单独立 issue；改公开 contract 或 schema 的，按 0001 §6.2 写兼容窗和回滚方案。

### P0-1 Thread 订阅表与直通

- **问题**：已经归属到某个 Work 的后续事件（回复通知、同一 IM 话题、GitHub issue/PR 评论、CI 结果）仍然要走一次 PI 回合，浪费 Router 的推理，也让 PI 上下文更杂。
- **方案**：新增 `thread_subscriptions(thread_key, work_id, source, created_by, status)`，与 Work 多对多。`thread_key` 复用 `imConversationScopeKey`，并为 GitHub PR、CI 和邮件串定义同构的 key。PI 建 Work 时自动订阅来源 Thread，Work 结束时退订。
- **直通的落点**：事件记成 issue 事件（沿用 `github_untrusted_supplement` 的做法，标为不可信补充）。Run 正在执行时，进入"下一回合待注入"队列。provider 声明支持 `steerWhileRunning` 时才实时 steer（目前全是 `false`，这条暂时不启用）。
- **保留 Router 观察**：直通的事件同时给 PI 发一条极简摘要（不触发回合，在下一回合内联），PI 仍掌握全局。
- **验收**：用回放数据比较 PI 回合数和 token。参照 Super-agent，预期决策减少 20%～30%，完成时间不变。

### P0-2 按会话合并 PI 回合

- **问题**：`imConversationCoordinator` 每条消息调一次 PI。用户连发三条，就是三次回合、三次回复。
- **方案**：每个 PI 会话一条 lane。回合进行中到达的消息进入待办队列，回合结束后**一次性合并**进下一回合（Super-agent 的"推理期间积压即 batch"），不额外引入定时等待。Inbox 侧的静默窗（0098 §2.5-3）另由持久化调度器实现，不共用（见第 11 节更正）。
- **验收**：合并后每条消息仍可审计（逐条记 external_events，回合引用这些消息的 ID）；回复对每条消息有明确交代。

### P1-1 对话入口的"候选事件"档与两级过滤

- **问题**：白名单群里没 @ 机器人的消息全部被忽略，玄武只能被动响应。
- **方案**：给对话入口的群也提供 0098 的会话三档，再加一档 `candidate`：程序规则先过滤，通过的消息走一次**单次结构化**语义判断（复用 0098 的分拣调用形状，不用 agent 循环），只输出"忽略 / 建议介入 / 投机 Work"。
- **边界**：候选档默认关闭，按会话显式开启；输出仍然走 `action_proposals` 和 Action Gate。

### P1-2 投机 Work（静默复现）

- **问题**：群里报 bug、讨论方案时，玄武要等人明确下指令。
- **方案**：新增 Work 标记 `speculative`。它有独立的低优先级队列和预算上限，只读仓库或在隔离分支上工作，**不对外发言**。只有 Supervisor 依据 Evidence 判定"复现成功且有通过检查的修复"时，才生成 Handoff 并按信道合同发一条简短通知；否则静默丢弃，只留审计。
- **为什么适合玄武**：Super-agent 判断"修好了"靠模型自述，玄武有 Evidence 门禁，误报成本更低。
- **门禁**：需要预算、并发上限和"每个 Thread 最多一个投机 Work"；不得自动 push 或开 PR，除非来源授权显式放开。

### P2-1 链式召回协议

- **方案**：规定 PI 注入任意对象（消息、Thread、Work、Run、Evidence、Handoff、Memory）时，统一格式为"ID、标题、≤50 字摘要、下一跳 ID 列表"，长内容截断并附续读工具入口。补一个 `object_read(id, depth)` 工具，由 Host 校验作用域。
- **收益**：补上 0092 rollover 之后"跨信道提起旧任务找不回来"的问题，而且每一跳都有来源，符合 memory"有来源、可追溯"的原则。

### P2-2 Guardian 进展语义巡检

- **方案**：对运行超过阈值的 Run，定时取紧凑时间线（0025 的 progress projection），用一次结构化调用判断"有实质进展 / 原地打转 / 偏离 Work 目标"。判定结果只产出 Attention 或经过 Gate 的恢复建议（interrupt、resume 加提示），**不直接修改提示词或触发规则**，这和 Super-agent 允许 Watchdog 自改系统的做法相反。
- **验收**：用历史卡死的 Run 回放，统计检出率和误报率。

### P2-3 信道输出带宽合同

- 把"IM 单条 ≤N 字、只说结论和需要的决策；GitHub/邮件结构化，含背景、改动、验证"写进 `notificationPresentation` 层，变成可测的规则，不只依赖提示词。

### P3 provider 实时 steer

- 所有 provider 目前 `steerWhileRunning: false`。等 Codex `turn/steer` 等能力在真实验收中稳定后，再给 P0-1 的直通开启实时注入。在那之前，统一用"下一回合注入"。

## 6. 不建议照搬

| Super-agent 做法 | 不采用的原因 |
| --- | --- |
| Agent Loop 放云端无状态容器 | 违反"控制面在用户掌控的机器上"（0088 §2.3）。文章 §8.4 也承认，云端被攻破后所有端侧暴露。玄武的"中心 + 节点 + 内网/Tailscale"是更保守的取舍 |
| Watchdog 在线自改提示词和触发规则 | 违反 Action Gate 和审计原则。Guardian 只能提议，由用户批准后经配置生效 |
| Worker 汇报即完成 | 违反"模型文本不是完成事实"（0088 §2.2） |
| 单个全局 Router Session 承载所有信道 | 玄武的 PI 会话按信道和话题分开（0092 rollover），全局连续性靠 Work 账本和链式召回提供，不靠一个超长 Session |

## 7. 与产品定位的关系

- ADR-XW-0001 §5 曾把"通用私人助理"列为非目标。ADR-XW-0098（Proposed）已在 Inbox 边界内放开了日历/邮件代管、代回复草稿和有来源的个人记忆。
- Super-agent 文章的判断（个人助手和研发 Agent 在底层采用相近架构）支持这条路线：**同一个事件平面加同一个 Work 内核，同时服务工程对话入口和 Inbox**。
- 玄武的差异化表述可以收敛为：**可问责的常驻 Agent**。它常驻、事件驱动、多任务并行，但完成以 Evidence 为准，动作以授权为准，内容以来源为准。

## 8. 建议的后续步骤

1. 先实施 9.1（会话 lane），改动集中在 IM 到 PI 的接缝。完整顺序见 9.4。
2. 写 ADR：**事件平面与 Thread 订阅**（覆盖 P0-1、P1-1 和 Thread key 规范），与 0098 阶段 B 一起评审。
3. 用 0098 的 jsonl-file 回放基线测 P0 两项的 PI 回合数、token 和回复质量，达标后再推进 P1。
4. P1-2 投机 Work 单独写 ADR，重点是预算、隔离和授权。

## 9. 核实结果（2026-11-03）

### 9.1 同一 PI 会话忙时收到新消息：直接报错，不是排队

**现状：**

- `http/pi/piConversationApi.preparePiConversationTurn.ts:34`：`activePiRuns` 里已有该会话时，抛 `HttpError(409, "PI conversation is already running")`。
- IM 侧（`telegramAgentBridge.runConversation.ts`、`feishuAgentBridge.runnerReply.ts`）捕获异常后做两件事：
  1. 给用户回一条错误文案（`bridgeErrorText`）；
  2. 写一条 **severity=urgent** 的 `guardian.pi_supervisor.unavailable` 事件。
  用户只是连发了两条消息，却会收到报错，Guardian 也会产生一次误报。
- **消息内容不会丢。** ADR-0092 的游标投影（`imConversationContext.ts`）会在下一回合把游标之后的入站消息带进上下文。但不会有任何机制主动触发"下一回合"，要等用户再发一条。
- **飞书**：`http/ingress/feishuEventsApi.ts:147` 用 `void agentBridge.handle(...)` 处理，不同会话并发，同一会话撞上 409。
- **Telegram**：`telegramReceiver.ts:108-110` 在轮询循环里 `await processUpdate`，`processUpdate` 又 `await onMessage`，后者等完整个 PI 回合。所以**所有 Telegram 会话全局串行**：一个会话的长回合会阻塞所有其他会话，同一会话也就不会撞 409。游标在 `onMessage` 之前已经提交，改成异步不影响去重。

**能做的（即 P0-2 的具体方案）：**

1. **每个 PI 会话一条 lane。** 会话忙时新消息不再抛 409，而是登记为"待处理"（只记 external_event id，内容已在 `external_events`）。当前回合结束后，lane 自动发起下一回合，把积压的消息一次性带进去。合并本身由现有游标投影完成，不需要新的内容通道。
2. **lane 收口在 `runSupervisorConversation` 这一层**（`runtime/core.startup.ts:127`），飞书、Telegram 等对话入口共用（Inbox 不走这里）。Web 入口保留 409 语义，前端照常提示。
3. **Telegram 改为按会话并发。** 轮询循环只负责入库和提交游标，`onMessage` 交给按会话 key 的 lane 执行，消除跨会话的队头阻塞。
4. **409 不再算 Supervisor 不可用。** 会话忙是正常状态，不写 urgent 事件。
5. **回复语义。** 合并回合只回复一次，回复的是最后一条消息（Telegram `reply_to` / 飞书 thread），并在投影里标出本回合合并了哪几条消息。
6. **测试**：同一会话连发 N 条只产生 ≤2 次回合；两个会话并发互不阻塞；PI 回合失败后 lane 不丢积压；重启后积压消息仍能由下一条消息或启动扫描带出。

### 9.2 GitHub PR 评论与 CI：直通链路已有一条，另一条接上了但没人消费

**已有的直通链路（Xuanwu 自己开的草稿 PR）：** `integrations/github/issueDelivery.ts`，轮询方式：

- 有写权限的人提交 `CHANGES_REQUESTED` review（且绑定当前 head sha），维护者评论 `/xuanwu revise <sha> ...`，或者 CI 失败（非 `report_only` 模式时）；
- 以上任一情况都会进 `continueRepair`：写 `github.review_followup.v1` issue 事件 → `retryIssue` → `startProjectLoop`。

这就是 Super-agent 意义上的 **Thread → Work 程序直通**：确定性、带权限校验、绑定版本、按 decision_id 幂等，**不经过 PI**。Issue 侧的 `issueHumanBridge.ts` 也一样：`/xuanwu answer|accept|reject` 由程序落到 issue，普通评论记成不可信补充事件。

**断开的链路（通用 git webhook）：** `http/ingress/gitEventsApi.ts` → `integrations/git/gitEvents.ts`：

- push / pull_request / review / check / deployment 事件会入库到 `external_events`；
- payload 里出现 `xw:work:issues:N` 标记时，会建一条 `external_type="git_work"` 的 `external_links`；
- 但全仓没有任何代码读取 `git_work` 链接，这些事件**只被记录，不会推动对应的 Work**。

**缺口：**

- 普通 PR 评论（不是 review、也不是 `/xuanwu revise`）不进任何路径；
- 不是 Xuanwu 开的 PR，或者 IM 话题，都没有订阅关系；
- 直通只能在 Work 已经 `done`、处于 delivery 阶段时触发 retry；**Run 执行中**到达的反馈没有"下一回合注入"的落点。

**能做的（修正 P0-1）：**

1. **不新造机制，把现有直通抽象出来。** `issueDelivery` 的 `review_cursor` + `continueRepair`、`issueHumanBridge` 的 `comment_cursor`，本质上都是"某个 Thread 订阅了某个 Work"的特例。抽出 `thread_subscriptions` 和统一的 `deliverThreadEventToWork(event, work)`：
   - Work 已结束且允许修复 → 走现有的 repair/retry；
   - Work 正在运行 → 写 issue 事件，并进入下一 Attempt/resume 的注入队列；
   - 无权限或不可信 → 只记成补充事件。
2. **先接上 `git_work` 链接**：作为第一个使用 `deliverThreadEventToWork` 的消费方，check 失败和 review 走与 `issueDelivery` 相同的权限和幂等规则。
3. 再把 IM 里"回复某条通知"（`resolveImActionTarget` 已能确定性解析出 issue）接入同一个函数，替代目前"仍然进 PI 回合"的做法。PI 只收到一条摘要，不触发回合。

### 9.3 Run 进展巡检：时间型已有，"忙但没进展"没有

**已有：**

- `runner/piIssueSupervisorScheduler*` 加 `pi/supervisor/issueSupervisorContextSupport.ts`。以下情况会生成诊断候选，交给 Supervisor 做一次带 schema 的 LLM 决策（wait / resume / retry / needs_user / blocked）：
  - Provider 报错；
  - Attempt 确定性失败；
  - Run 未结束但会话已停；
  - 会话超过 `DEFAULT_STALE_SECONDS = 15 min` 没有更新（`session_no_recent_progress`）。
- `consecutiveNoProgress` 统计连续无效恢复的次数，用来控制恢复预算。
- `db/repositories/runProgressSignals.ts:stalledSignal` 给 Run 进度投影提供"超阈值无活动"信号。
- Guardian（`pi/guardian/guardianWatchdog*`）负责 coordinator、outbox、scheduler、digest 等**基础设施**的卡死检测，不看单个 Run 的进展。

**缺口：** `issueSupervisorContextSupport.ts:78` 定义的 `freshActiveRun`（会话活跃且 15 分钟内有更新）**不会产生任何候选**。所以 Agent 一直在调工具、不停产生事件，但原地打转（反复执行同一条失败命令、来回改同一个文件）或者偏离 Work 目标的情况，在 Run 结束或超出预算之前没人看。这正是 Super-agent 的 Watchdog 用模型盯的那类异常。

**能做的（修正 P2-2）：不新建 Watchdog，而是给现有 Supervisor 加一个诊断候选。**

1. 新增 `session_active_no_progress` 候选，只用确定性规则触发，例如：
   - Run 活跃超过 N 分钟（可配置）；
   - 最近窗口内没有新的 diff 或 Evidence；
   - 同一条命令以相同退出码失败了 ≥K 次；
   - 工具调用里同一文件被反复读写。
   这些数据来自 Run 进度投影（ADR-0025）和 herdr/hook 上报的 Bash 命令与退出码。
2. 命中后复用现有决策调用，在 schema 里加 `off_track`（偏离目标）判断，输入为 Work 目标 + 紧凑时间线；可选动作沿用 wait / resume（带纠偏提示）/ interrupt+needs_user，全部经现有恢复预算和 Gate。
3. **先 observe-only**：只记决策审计，不执行动作。用历史 Run 回放统计检出率和误报率，达标后再放开动作。

### 9.4 调整后的实施顺序

| 顺序 | 项目 | 理由 |
| --- | --- | --- |
| 1 | 9.1 会话 lane + Telegram 按会话并发 + 409 不报 urgent | 修的是用户可见的报错和 Guardian 误报；改动集中在 IM 到 PI 的接缝 |
| 2 | 9.2 接上 `git_work` 消费，抽出 `deliverThreadEventToWork` | 已有可复用的直通实现，主要是抽象和补线 |
| 3 | 9.2 IM 回复通知改走直通 | 依赖第 2 步 |
| 4 | 9.3 `session_active_no_progress`（observe-only） | 复用 Supervisor 决策链，先拿回放数据 |
| 5 | P1 候选事件档、投机 Work | 依赖 1～3 步的事件平面

## 10. 实施记录（2026-11-03）

第 9.4 节的 1～4 步已经实现。以下是与原方案的差异，以及仍未完成的部分。

| 步骤 | 提交 | 实现要点 | 与方案的差异 |
| --- | --- | --- | --- |
| 1 会话 lane 与消息合并 | `d36b9e29` | `imConversationCoordinator` 按 PI 会话建 lane。回合进行中到达的消息先 `steer` 进当前回合（pi-coding-agent `AgentSession.steer`），注入不了的在下一回合合并。合并提示词把连发消息当作一个演进中的请求，后一条可修正或撤回前一条，只回复一次。PI 回合结束前吸收迟到的 steer（`absorbLateSteers`）。会话忙由其他来源占用时等待后重试，不写 urgent 告警。Telegram 轮询和飞书长连接不再等待 PI 回合。生产环境首条消息有 1.5 秒静默窗 | 比方案多了**回合内插话**：PI 运行时本身支持 steer，新消息直接进入正在进行的思考，而不是等下一回合 |
| 2 Thread 直通 | `aa4610be` | `domain/work/threadFollowups.ts` 的 `deliverThreadEventToWork`：不可信事件记为补充数据；有权限的反馈在 Work 已结束时请求修复，运行中则排队，Core 每 30 秒把排队反馈释放为修复尝试。按 `decision_id` 幂等，每个 Work 最多 3 次 Thread 触发的修复。通用 git webhook 的失败 CI 和仓库成员 review 改走这条路径 | 没有新建 `thread_subscriptions` 表：git 事件沿用 payload 里的 `xw:work` 标记，IM 沿用通知回执，绑定关系已经能确定解析。`issueDelivery` 的草稿 PR 修复链路保持原样，没有迁移 |
| 3 IM 回复通知 | `aa4610be` | 回复任意状态 Work 的通知时，消息确定性写入该 Work 的 Thread 反馈，并把 Supervisor 回合聚焦到该 Work | **仍然执行 PI 回合**，没有按方案跳过：IM 回复里常有问题需要回答，跳过会让用户得不到回复。IM 反馈不自动触发修复，由 Supervisor 决定 |
| 4 忙碌无进展观测 | `d9d491e5` | `runner/activeRunProgressWatch.ts`：运行超过 20 分钟的活跃 Run，若最近 20 分钟内同一命令以相同退出码失败 ≥4 次且之后没有成功，或执行 ≥40 条命令但没有任何文件变更，记录 `run.active_no_progress_observed.v1` | 用确定性信号单独实现，没有接入 Supervisor 决策链：现有决策链的前置条件是 Provider 回合已停，活跃回合会被 `reconcileCurrentProviderTurn` 过滤掉。目前只记录、不调用模型 |

**仍待完成：**

- 第 4 步放开动作之前，需要先用线上 `run.active_no_progress_observed.v1` 数据评估误报率，再决定是否交给 Supervisor 判断"偏离目标"，以及是否允许 interrupt 加纠偏。
- `issueDelivery` 的草稿 PR 修复链路与 `deliverThreadEventToWork` 合并成一套。
- P1 候选事件档和投机 Work。

## 11. 更正：对话入口合并与 Inbox 静默窗不共用实现（2026-11-03）

本文早先几处说"会话 lane 可以作为 0098 静默窗的共用底座"，这个说法不对，已在正文中改掉。核对 `docs/adr-0098-technical-designs` 分支后，结论如下：

| | 对话入口（本文第 1 步） | Inbox（ADR-0098 TD-1 S4） |
| --- | --- | --- |
| 消息来源 | 用户本人与机器人的对话 | 用户本人账号收到的第三方消息 |
| 内容地位 | 指令（仍受 Action Gate 约束） | 永远是数据 |
| 合并方式 | 内存中的会话 lane：PI 回合内插话（steer），注入不了的在下一回合合并，首条消息 1.5 秒静默窗 | 持久化调度器 `pi/inbox/inboxScheduler.ts`：`inbox_chats` 状态机、静默窗与最长等待、失败退避、重启恢复、单会话独占 |
| 处理者 | PI 会话回合 | 单次结构化分拣 |

两者的要求不同。Inbox 需要持久化、可回放、能补拉；对话入口要的是低延迟和回合内插话。强行共用会让其中一方迁就另一方。0001 §5 禁止的是复制同一份状态机，这里是两种不同的状态，所以不冲突。

两条路径真正应该共用的是下游：Work 账本、来源授权与 Action Gate，以及 `deliverThreadEventToWork`。Inbox 消息建出 issue 后，回到原会话的后续消息也应该走 Thread 直通。

合并注意：联系我指令（TD-6 3.4，如"批准 12"）在对话入口里使用独立 lane（`imLaneKey(..., standalone=true)`），不会被插话进进行中的回合，也不会和连发消息合并。这一处已在分支合并提交 `75e82125` 中处理。
