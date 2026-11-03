# 对照 DeepSeek Super-agent 的玄武架构评估

- 状态：分析稿（非 canonical；结论需经后续 ADR 落地）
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
| Router 批处理 | `integrations/im/imConversationCoordinator.ts`：每条消息一次 PI 调用，`inFlight` 只按消息去重，**不合并积压** | ❌ 缺失 |
| 两级过滤 | 对话入口：IM 白名单加 mention 解析（`telegramEvents.ts`、`feishuEvents.ts`），只有"显式请求"一档。Inbox：0098 设计了插件和会话三档（`triage`/`context_only`/`excluded`）作为 fast path，单次结构化分拣作为 slow path | 🟡 Inbox 已设计，对话入口没有"候选"档 |
| Thread 概念 | IM：`imConversationRouting.ts` 按 thread/chat 映射 PI 会话。GitHub：issue 级评论游标，`/xuanwu answer` 等命令由程序直接落到 issue（`issueHumanBridge.ts`），非命令评论记成 `github_untrusted_supplement` 事件 | 🟡 Thread → PI 会话有了；Thread → Work 只有 GitHub issue 这一条 |
| 订阅与直通 | IM 回复通知时，`resolveImActionTarget` 用程序解析出 `targetIssueId`，但**仍然进 PI 回合**，没有直投 Run。所有 provider 的 `steerWhileRunning` 都是 `false`（codex/claude/pi/qoder 的 `factory.ts`） | ❌ 缺失，有一半基础 |
| Inline & Spill | ADR-0092：IM 增量投影、bootstrap tools 加 `capability_search`、超预算换 Session、最小 capsule | ✅ 思路一致 |
| 链式召回 | `memoryRetrieval` 按任务召回记忆；Work/Run/Evidence/Handoff 都有 ID，但 PI 注入时没有系统地内联"下一跳 ID + 摘要" | 🟡 对象图有，召回协议没有 |
| 投机执行 | 没有 | ❌ 缺失 |
| 全双工 | PI 建完 Work 后台排队执行，PI 回合不等 Run 完成；Run 有 interrupt/supersede | ✅ 架构层已经是异步的 |
| 多信道带宽 | IM 发简短通知，Handoff/PR 结构化；但没有按信道写成可测的硬约束 | 🟡 |
| 存算分离 / BYOM | `xuanwu node`：节点主动连回中心，状态全在中心 DB，节点只执行（`backend-ts/src/nodes/`） | ✅ 已交付，形态几乎一致 |
| Watchdog | Guardian：`guardianWatchdog*`、失败分类、missed-intent sweep、运维日报，主要盯基础设施卡死（coordinator/outbox/scheduler 等）和失败恢复 | 🟡 有基础设施层；**没有发现用模型判断 Run 是否有实质进展、是否偏离目标的巡检** |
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

这层改造和 0098 阶段 B 的"chat 级静默窗、单次结构化分拣、context bundle 修正"同属一层，**应当合并设计，避免对话入口和 Inbox 各做一套合并和路由逻辑**（0001 §5 禁止复制平行状态机）。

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
- **方案**：每个 PI 会话一条 lane。回合进行中到达的消息进入待办队列，回合结束后**一次性合并**进下一回合（Super-agent 的"推理期间积压即 batch"），不额外引入定时等待。Inbox 侧的静默窗（0098 §2.5-3）是同一机制的另一个参数，共用实现。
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

1. 先实施 P0-2（会话合并），改动只在 coordinator 层，同时为 0098 的静默窗提供共用实现。
2. 写 ADR：**事件平面与 Thread 订阅**（覆盖 P0-1、P1-1 和 Thread key 规范），与 0098 阶段 B 一起评审。
3. 用 0098 的 jsonl-file 回放基线测 P0 两项的 PI 回合数、token 和回复质量，达标后再推进 P1。
4. P1-2 投机 Work 单独写 ADR，重点是预算、隔离和授权。

## 9. 待确认

- [ ] 同一 PI 会话在一个回合进行中收到新消息时，现在的具体行为（并发回合、排队还是拒绝）。本文只核对了 coordinator 按消息去重这一层。
- [ ] GitHub PR 评论和 CI 事件现在是否进入任何 Work 路由（目前只核对了 issue 评论的游标链路，ingress 侧有 `gitEventsApi`、`webhookEventsApi`，后者目前只有 `work.create`）。
- [ ] Guardian 里是否已有未被检索到的 Run 进展语义判断。
