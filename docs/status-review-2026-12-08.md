# 玄武（Xuanwu）2026-12-08 全链路深度 Review 与 Personal Agent 演进方案

> **审查日期**：2026-12-08  
> **数据来源**：线上 live 数据库（`xuanwu-bun-live/state/runner.db`）2026-12-08 全天及近 7 天（12-01 ~ 12-08）真实运行数据、launchd 运行日志、`feat/v0.4.0` 后端源码。  
> **文档用途**：系统复盘当日全部对话、分拣、卡片、Issue 执行、事项（Matter）流转与底层稳定性；沉淀今日已完成修复项，并对**尚未解决的 12 个核心业务流程与架构问题**给出带代码定位、改造方案与量化验收指标的详细设计，作为下一阶段向真正 **Personal Agent** 演进的输入。

---

## 一、核心诊断：现在是 Personal Agent 了吗？

**结论：已经具备约 65% 的 Personal Agent 底座能力，但当前业务流程体感仍偏“带 AI 分拣的工单审批系统（Issue Runner + Triage Inbox）”。**

| 维度 | 当前状态（工单调度器模式） | 目标状态（Personal Agent 模式） |
| :--- | :--- | :--- |
| **核心单位** | 消息段（Segment）+ 零碎工单（Issue） | 持续推进的事项（Matter） |
| **默认行为** | 事事弹卡请示，用户不断点批准/拒绝/忽略 | 低风险常规事静默托管，仅例外决策打扰 |
| **任务链路** | 无论大小一律走 9 步重工单 + Handoff 流水线 | 轻任务 1 步直办汇报；研发改代码才走 Issue |
| **上下文视野** | 割裂在单会话、单工单里，常忘记刚干完的活 | 纵向连贯（记住 24h 刚做完的事）+ 横向打通（跨群/桌面） |
| **成长性** | 能统计“10 次里 10 次都这么做”，但不自动升级权限 | 越用越懂你，自动沉淀常驻规则与放权梯度 |

---

## 二、运行基线数据（2026-12-08 & 近 7 天）

| 指标 | 实测数据 | 问题信号 |
| :--- | :--- | :--- |
| **近 7 天 App Push** | `165` 条（今日 `30` 条，日均 ~24 条） | 推送噪音过重，包含 4 分钟催促、只读命令确认卡、0% 采纳草稿卡 |
| **近 7 天提案卡漏斗** | `130` 张：`78` approved、`40` `handled_by_user`、`9` `draft_unused` | **37.7% 废卡率**（今日高达 **50%**，12/24 被拒） |
| **今日 `reply_draft` 采纳率** | `9` 张提案，`0` 张采用 | **0% 采纳率**，全部由用户在钉钉直接回复 |
| **今日 `own_session_link` 误关联** | `7` 张关注卡，傍晚连续 `4` 张全被 `ignored` | 10:16 纯分工沟通 `#105` 也被误关联到编码会话 |
| **今日分拣 Token 消耗** | `104` 次运行：`982,191` input / `16,011` output tokens | 输入输出比 **61:1**；单次均值 `9,444`，最高 `17,312`（`chat=1348`） |
| **今日分拣结论分布** | `118` 条：`74` ignore、`11` remember、`33` 触发动作 | `70%+` 为闲聊/通知却平均灌入近 1 万 token 上下文 |
| **今日 Issue 执行** | 新建 `10` 个：`4` done、`4` cancelled、`1` triage | **40% 取消率**；`#1248` 跑 `6` 次 attempt 开 `3` 个 Session |
| **事项（`matters`）健康度** | 累计 `235` 个：`122` dropped、`86` done、`9` waiting_user | `122` 个 `dropped` 系 `syncMatterLinks` 对已终态废卡/取消单补建映射所致；真状态机 bug 在 `#223`/`#224`/`#225` 终态不回写与 `#231`/`#234` 重复建 Matter |
| **常驻指令（`standing_instructions`）** | `0` 条 | 核心个人习惯机制完全闲置 |
| **底层稳定性（今日修复前）** | `runner.db` `495.41 MB`；`sqlite_query_failed` `498` 次；内存告警 `1,017` 次 | 双进程 SQLite 写锁严重卡顿（最慢 `9.7s`），`agentic` 冷启动 `61s` |

---

## 三、今日已完成修复与上线项（13 项）

今日已完成代码修复、补充单元测试并通过无备份部署上线（整套编译+重启耗时由 `1m52s` 降至 `57s`）：

| 类别 | 已修复问题 | 改动文件 | 落地效果 |
| :--- | :--- | :--- | :--- |
| **多 Session Bug** | `#1248` 桌面端接管后连撞 3 次 `already has an active writer` 并触发 `retry` 硬开新 Session | `backend-ts/src/runner/piAcceptanceRetry.ts` | 续跑/重试前检查 `desktop_hook` 新轮次与 `codexWriterHolder` 写锁，命中直接转 `needs_user` 暂停 |
| **停跑误重捞** | 用户喊“先别跑了”退回 `todo` 后被自动队列瞬间重新拉起第 3 个 Session | `coreDomainContracts.ts`, `runnerIssueTools.ts` | 放开 `in_progress -> triage`，停跑/暂停直接转 `triage` 中断且不自动入队 |
| **机械状态机** | `#1235` 用户明示手动跑完，系统拒绝 `failed -> done` | `coreDomainContracts.ts`, `runnerIssueStatusActions.ts` | 允许 `failed -> done` 人工覆写并记录 `issue.manual_done_override.v1` 审计事件 |
| **开工干等 80s+** | 简单聊天分拣单建完后干等 `PI pre-dispatch review` 1–2 分钟 | `backend-ts/src/domain/work/dispatchReview.ts` | `inbox_chat:*` 且无上游依赖的轻量单跳过派发前审查，0 秒直接开工 |
| **附件拿不到图** | `#1247` 勾了已预取但工作区无图、CLI 下载被拒，多卡 20 分钟 | `attachmentPrefetch.ts`, `projectLoop.ts` | 预取轮询 60s→15s；预取与开工前直接把已缓存附件落盘到 `.xuanwu/attachments/` |
| **卡片噪音与切段** | 4 分钟弹 backstop 催促；2 分钟硬切段漏后 9 条消息；同聊连出 2–3 张卡 | `remind.ts`, `quietWindow.ts`, `proposalDedup.ts`, `triageApply.ts` | `askedAgain` 加 15m 冷却；单聊 `maxWait` 120s→240s；补齐 `reminder` 与同聊 `attention` 去重 |
| **草稿卡打扰** | 9 张 `reply_draft` 0% 采纳却立刻推 Push | `backend-ts/src/app/appPush.ts` | `reply_draft` 创建后 15 分钟内不推手机 Push，超时未回才兜底 |
| **误关联桌面会话** | 傍晚 4 连 `own_session_link` 全被忽略 | `backend-ts/src/pi/ownSessions/ownSessionRelevance.ts` | 纯同项目权重降至 `1.5`（需叠加关键词重合 `>=2` 或同人），同人需关键词/同项目 |
| **只读命令弹确认** | `dws schema`、`dws chat +chat-messages`、`xuanwu attachment get --help` 32 秒连弹 3 张确认卡 | `backend-ts/src/pi/tools/hostShell.ts` | 将 `dws`/`xuanwu` 只读子命令及白名单程序 `--help`/`-h` 纳入只读免确认 |
| **Prompt 瘦身与文案** | 发给 Codex 的 prompt 飙到 4,000+ 字；交付通知满屏机器黑话；简报泄 `#9` 且直呼姓名 | `issueExecutionAuthority.ts`, `dispatchReview.ts`, `handoffNotifier.ts`, `briefFormat.ts`, `briefStructure.ts`, `briefFacts.ts` | 执行器上下文砍半；审查注入限 1,200 字/4 条；交付通知首行改人话；简报去 `#9`、统一第二人称、断档附来源明细 |
| **本地零成本预筛** | 纯“好的/收到/ok/👍”也要灌近万 token 进大模型 | `triagePrefilter.ts`, `triageRunner.ts` | 增加极简纯应答/表情本地白名单预筛，命中直接跳过模型 |
| **SQLite 写锁与日志** | 今日 `498` 次写失败、`1,017` 次内存告警刷屏、只读工具每次写 8 条 SQL | `actionEngine.ts`, `appRunAccess.ts`, `appPresence.ts`, `nodes.ts`, `pluginRegistry.ts`, `processGroupMemoryBudget.ts`, `pluginGaps.ts` | 高频只读工具 8 写→1 写；读接口/心跳/健康检查/内存告警全面节流容错；7 天以上 `abandoned` 断档自动淘汰 |
| **数据库瘦身清理** | `runner.db` 达 `495.41 MB`；软删旧记忆 `3,441` 条；47 个陈年断档；3 条过期提醒 | live DB 清理 + `VACUUM` + `install-launchd.sh` | 硬删 `3,441` 条禁用记忆与迁移备份表、清 `41k+` 旧审计事件与 `47` 个僵尸断档，库瘦身至 `378.01 MB`（省 `117.4 MB`） |

---

## 四、尚未解决的 12 个核心问题详述（按优先级）

### P0 — 业务流程主链路改造（决定是否真正像 Personal Agent）

---

#### 问题 1：缺乏“轻任务直办通道”，所有活都被迫走 9 步重工单流水线
- **真实案例与数据**：
  - 今日新建 `10` 个 Issue 中，像 `#1250`（合并孟浩 commit `fb9a71d` 上官网 DEV）、`#1252`（发布官网首页）、`#1255`（部署 AI Ad Maker 到 DEV）、`#1248`（只读查一次线上日志）本质都是 2–5 分钟的标准化单步操作，却全部走完了 `提案卡 → 批准 → 建 Issue → 队列 → 执行 → 验收 → Handoff → 起草回复` 全套重流程；
  - 当日 Issue 取消率高达 **40%（4/10）**，大量工单只是临时一次性查询或已被人工替代。
- **代码/机制根因**：
  - `triageSchema.ts` / `triageApply.ts` 中，除了 `reply_draft` / `reminder` / `todo` / `skill.run`，所有需要动手的事都只能落入 `triage_issue`（创建正式 Issue），没有介于“纯聊天回复”和“正式研发 Issue”之间的轻量执行实体。
- **目标体验**：
  - 明确目标的 DEV 部署、只读日志/文档/接口查询、状态核对等“轻任务”，跳过 Issue 建单与重型 Handoff，由助理/业务技能 1 步直办，结束后只回报一句带链接/证据的结果。
- **技术改造方案**：
  1. 在分拣输出与执行层区分 `direct_task`（轻任务，不进 Issue 看板，绑定单次轻量执行记录）与 `engineering_issue`（需要改代码、多轮测试、PR/MR 的正式研发单）；
  2. 将已固化的运维/部署动作（如官网 DEV 部署、只读日志核查）优先路由到 `skill.run` 或 `direct_task`；
  3. 轻任务完成后直接触发简短结果回报，不生成 `Ready · local_changes` 交付凭证。
- **验收指标**：
  - 日常非改代码类请求不再创建正式 Issue；Issue 取消率从 `40%` 降至 `<15%`。

---

#### 问题 2：事项（`matters`）与工单割裂——碎片化建单、重复建 Matter、状态不收敛
- **真实案例与数据**：
  - 王琳 14:11–16:30 围绕“MOVO 安卓内测 175 支付测试”持续反馈，系统在 2 小时内拆出了 **`#1248`、`#1249`、`#1251`、`#1253` 四个独立 Issue** + 多张独立卡片；
  - 同一天 `matters` 里创建了完全重复的两条：`#231`（`王琳计划于 2026-12-09 集中回归 MOVO 安卓缺陷，便于跟进回归结果`）与 `#234`（`王琳计划于2026-12-09回归2026-12-08发现的 MOVO 安卓缺陷，并检查功能边界场景`）；
  - 提案已 `handled_by_user` 关闭的 `#223` / `#224` 仍滞留在 `waiting_user`（实测 `#223` 仅 1 条 `created` 事件、`#224` 已记 `handled_elsewhere(xuanwu_slow=true)` 但未改状态）；`#225` 实际已转为等王琳复测（应为 `waiting_others`），却一直标为 `waiting_user`；
  - 历史 `235` 个 `matters` 中有 **`122` 个 `dropped`**，实测全部仅有 1 条 `created` 事件——说明是 `syncMatterLinks` 在提案/Issue 已经终态之后补建并直接映射为 `dropped`（`63` 个为 `prop=approved + issue=cancelled`、`48` 个为 `prop=rejected/handled_by_user`、`6` 个 `draft_unused`、`5` 个 `corrected/edited`），本质是 40% Issue 取消率与废卡的镜像，而非 Matter 自身丢事；真正的状态机缺陷是 `#223`/`#224`/`#225` 这类**先挂靠、后终态/handled_elsewhere 却不回写状态**。
- **代码/机制根因**：
  - `triageApply.ts` 以单次分拣的 `segment` 为单位产出 `issue.create` 或新建 `matter`，缺少“先查活跃 Matter / 活跃未开工 Issue → 直接追加上下文”的默认合并路径；
  - `matterLinking.ts` 仅在首次挂靠时按提案状态定 Matter 状态，后续提案 `rejected/handled_by_user`、`handled_elsewhere` 或转等对方复测时不回写 Matter 状态；同时对已终态提案/取消单仍补建一条 `dropped` Matter 污染指标。
- **目标体验**：
  - **一件事只有一个持续演进的 Matter**。王琳一下午的支付测试不断发来的新消息、新截图自动追加进同一个活跃 Matter（以及旗下对应的主任务），不再每 15 分钟建一个新单；你一旦在钉钉处理完，Matter 自动收敛关闭；已终态废卡不再事后补建 `dropped` Matter。
- **技术改造方案**：
  1. **活跃 Matter 优先归拢**：分拣上下文显式注入同联系人最近 24h 的活跃 `matters` 与 `triage/todo` Issue；模型输出 `append_to_matter` / `append_to_issue` 作为一等动作；
  2. **建 Matter 前语义去重 + 跳过已终态补建**：同联系人 + 同项目/同日期 + 标题相似度超过阈值时原地合并更新 `matter_events`；`syncMatterLinks` 对已终态提案/取消单不再补建 `dropped` Matter；
  3. **终态/进展状态回写**：提案 `handled_by_user`、`handled_elsewhere`、Issue `done/cancelled` 以及“等对方复测”进展，自动同步更新挂靠的 `matter.status`（`done`/`dropped`/`waiting_others`）。
- **验收指标**：
  - 同一联系人同一回归话题单日不再重复建出 3+ 个碎片 Issue；不再事后补建 `dropped` 镜像 Matter；`waiting_user` 无已处理的僵尸 Matter。

---

#### 问题 3：上下文断层——忘记“自己刚做完的事”与“跨群已被同事解决的事”
- **真实案例与数据**：
  - **纵向断层（忘记刚干完的活）**：16:59 玄武刚在 `movo-web` 修完 `#1253`（Web 支付改动）；19:58 张皓在群里说“okk 那你先切回支付改动吧”，玄武建了 `#1256`，正文竟写着**“群里未给出分支名或提交号”**——完全没意识到要切的分支就是 3 小时前自己刚改完的 `#1253`；
  - **横向断层（跨群视野割裂）**：11:13 张皓问 Pricing 是否走后台，许威洋在另一个群（`movo官网`）已直接回复解决，玄武仍在原会话出了草稿卡（`inbox-triage-1225-1`），直到后续才标记 `draft_unused`。
- **代码/机制根因**：
  - `triageContext.ts` 构造分拣上下文时，主要拉取当前 `inbox_chat_id` 的历史消息和通用记忆，没有自动注入**最近 24h 同项目刚 `done` / `in_progress` 的 Issue 及其 git 分支/提交**，也没有检索**最近 1–2h 同项目跨群的已解决结论**。
- **目标体验**：
  - 看到张皓说“切回支付改动”，助理天然知道指的就是下午刚修完的 `#1253` 分支并直接填进目标；看到许威洋已在隔壁群替你回答了张皓，自动静默跳过不再出卡。
- **技术改造方案**：
  1. 在 `triageContextParts.ts` 增加 **“同项目近 24h 活跃/刚完成交付”** 紧凑区块（仅列 `issue_id + title + branch/commit`，控制在 300 字符内）；
  2. 对 `group` 或跨群重复人提问，增加**近 2 小时同项目/同发送方跨群 `external_events` 摘要对照**，若已有同事明确回复则直接判 `ignore(resolved_elsewhere)`。
- **验收指标**：
  - 跨群已解决问题的重复出卡率降为 0；同日关联任务的分支/提交号自动补全率显著提升。

---

#### 问题 4：卡片流未收束为“两层信息面”，注意力被高频低价值卡片打碎
- **真实案例与数据**：
  - 近 7 天推了 **`165` 条 App Push**（日均 ~24 条），今日 `30` 条；实测构成：
    - `inbox:*`：**80 条（48.5%）**（其中 `52` 条 `triage_issue(approved)`、`16` 条 `reply_draft` 全部被拒、`11` 条 `triage_issue` 被拒、`1` 条 `reminder` 被拒 → 仅 `inbox:*` 就有 **35%** 废卡推送）；
    - `contact:*` **21 条** + `contact:backstop` **2 条**；`own-session-link:*` **20 条（12.1%）**；`action:*`（命令/工具审批）**18 条（10.9%）**；`todo:*` **9 条**；`proposal:completion-reply` **8 条**；`brief:*` **6 条**；`rule:*` **1 条**。
- **代码/机制根因**：
  - 缺少统一的“**注意力预算与分层策略**”：只要业务模块产出一张 `decide` 卡片，默认就具备推送资格，没有区分“必须主人立刻拍板的高价值决策”与“可静默沉淀的常规进展/备忘”。
- **目标体验**：
  - 信息面严格收敛为两层：
    1. **打扰层（每天 ≤5 条）**：真正需要你拍板的风险决策、阻塞提问、或超时未回的重要催办；
    2. **静默层（不推 Push、不抢首页）**：常规备忘、回复草稿、进行中进展、已自动办完的事项，静默沉淀进“事项时间线”和早晚简报。
- **技术改造方案**：
  1. 在 `appPush.ts` 引入**卡片优先级分级（P0 紧急/阻塞、P1 需决策、P2 静默信息）**，默认仅 P0/P1 允许推 Push，并支持按主题/时段做动态摘要合并；
  2. 信息流默认折叠同类低优先级卡片，避免首页被 10+ 张待办/草稿/关联卡刷屏。
- **验收指标**：
  - 日均 App Push 从 `~24` 条压降至 **`≤6` 条**；Push 点击/有效处理率提升至 `>80%`。

---

### P1 — 信任梯度、闭环跟进与人机协同

---

#### 问题 5：渐进式放权（Autonomy）停在“统计规律”，没有转化为“越用越省心”
- **真实案例与数据**：
  - `#1250` 正文写着：`依据：Jackson 孟浩以前发来同类内容，最近 10 次里你有 10 次是这么做的`；
  - 实测 `pi_autonomy_rules`：历史上仅触发过 **1 次** `inbox_autonomy_suggestion`（2026-11-23，孟浩 `skill.run:release-traffic-landing-pages` 已转 `auto`）；当前仍有 5 条 `streak >= 3` 的 `ask` 规则——`message.reply_send`（`chat:2` 孟浩 `streak=9`，因在 `LOCKED_ACTIONS` 无法放开），以及 `issue.create`（`chat:10` `streak=4`、`chat:2` `streak=3/auto_runs=36`、`chat:39` `streak=3/auto_runs=32`、`chat:2859` `streak=3`）。
- **代码/机制根因**：
  - 机制本身在运转，但 `inboxAutonomySettings` 默认 `suggest_streak=5` 对 `issue.create` 偏高，且大量通过 `default_auto_triage_issue` 自动建出的单（`auto_runs=36/32`）仍停在 `triage` 要人手动点“开始”，未能形成“高频低风险任务直接办完”的闭环。
- **目标体验**：
  - 同一联系人 + 同类低风险动作（如 DEV 部署、查日志、同步素材）连续批准 3–5 次后，助理在完成回报里附带一句：“孟浩发来的官网 DEV 部署你每次都直接上，以后这类我直接办完发你结果，行吗？”——点一次“好”，之后再也不用弹审批卡。
- **技术改造方案**：
  1. 统计 `(chat_id / person_id, action_type / skill_key)` 的连续一致批准次数（无修改、无拒绝）；
  2. 达到阈值（如 3 次）且属于低风险类别（不含正式环境发布、资金、对外承诺），在完成卡片或对话末尾自然附带一键放权按钮；
  3. 放权后执行完成只发静默结果记录（进简报/事项），不再弹审批卡。
- **验收指标**：
  - 高频重复类 DEV 部署/常规建单的自动执行占比超过 `70%`；同类卡片数量随使用周数明显递减。

---

#### 问题 6：人机接力断层——你在钉钉或桌面端接手后，助理不会顺势退居幕后
- **真实案例与数据**：
  - 今天 `12` 次触发 `inbox_triage.xuanwu_slow`（出卡前你已在钉钉回复）；
  - `#1248` 你在桌面端 Codex 亲自接手排查并让艺博查日志后，玄武不仅抢锁撞墙（今日已修），也没把你桌面端查出的 Dev 订单结论自动吸收回 `#1248` 的事项时间线。
- **代码/机制根因**：
  - 桌面端 `desktop_hook` 轮次与钉钉 `is_self=1` 回复目前主要用于“事后判断是否冲突/作废旧卡”，没有作为**正向状态同步源**去更新活跃 Matter 的最新进展与结论。
- **目标体验**：
  - 你在钉钉回复了，或在桌面端亲自接手了 Codex，助理立刻感知并**自动退居二线**：不抢话、不弹卡，默默把你的回复/桌面排查结论归档到对应 Matter，并在需要后续跟进时提醒你。
- **技术改造方案**：
  1. 当 `desktop_hook` 检测到与某个活跃 Issue/Matter 关联的会话有新完成轮次时，自动提取 1 句增量进展写入 `matter_events`（不触发自动验收和重跑）；
  2. 当钉钉检测到你本人回复（`is_self=1`）覆盖了待处理提案时，不仅关闭提案，同时把你的回复内容作为进展记入对应 Matter。
- **验收指标**：
  - 人工接手后不再产生重复卡片或冲突执行；桌面端/钉钉人工处理过的事项在晚报中准确反映最新状态。

---

#### 问题 7：缺少“委派给同事（Waiting-on-Others）”的自动唤醒与闭环
- **真实案例与数据**：
  - 14:55 你在 App 说：“1248 先别跑了，**我让艺博在查日志了**”。
  - 系统只做了停跑，后续艺博在钉钉发来日志排查结论时，玄武没有自动把它关联回 `#1248` 并告诉你“艺博查完了，结论是 xxx，要不要继续”。
- **代码/机制根因**：
  - 虽然 `matters` 表已有 `waiting_others` 状态，但没有和 `inbox_triage` 建立**“定向监听某同事回复 → 自动唤醒原事项”**的回调匹配机制。
- **目标体验**：
  - 你说“等艺博查完日志再看”，助理自动把 `#1248` 挂上 `waiting_on: 赵艺博（查 175 支付撤销日志）`；只要艺博在钉钉回复了相关内容，助理立刻汇总结论推送给你并询问下一步；如果过了约定时间没回，自动进简报提醒你催一下。
- **技术改造方案**：
  1. 在 `matters` / `matter_intents` 中结构化记录 `waiting_person_key`、`waiting_topic`、`follow_up_after`；
  2. `inbox_triage` 收到该 `person_key` 的新消息时，优先注入其关联的 `waiting_others` 事项清单，命中后自动挂载结论并唤醒对应 Matter。
- **验收指标**：
  - 委派给同事的事项在对方回复后自动关联回原 Matter，无需人工二次转述。

---

#### 问题 8：研发任务缺少“代码改完 → 发 DEV → 通知测试”的交付收口
- **真实案例与数据**：
  - 今日晚报记录：`移动端素材库补齐了音频和文件（#1247），Web 积分包入口也已修复（#1253）；两项都还没发布。`
  - 代码改完验收通过后 Issue 即变 `done`，但业务上真正闭环还需要合并/发 DEV/叫王琳回归。
- **代码/机制根因**：
  - Issue 生命周期终点定在“代码在本地工作区通过验收”，与下游的“部署 DEV + 通知提需求/测试方”之间没有轻量串联动作。
- **目标体验**：
  - 研发类任务验收通过后，交付卡片顺手附带一键收口动作（例如：“推送并部署到 DEV，然后通知王琳回归”），或者在晚报/事项页把“已改完待发 DEV”的改动聚合在一起供你一键批量发布。
- **技术改造方案**：
  1. 在 `piAcceptanceApplication.ts` 验收 `accept` 且存在代码改动时，结合项目配置的发布技能（如 `movo-website` / `movo-web` DEV 部署）与来源联系人（如王琳），生成一个可选的轻量后续动作建议；
  2. 在事项/工作台提供一个“已改完待发布”聚合视图。
- **验收指标**：
  - 改完代码的 Issue 不再长期停留在“改完忘发 DEV”的半成品状态。

---

#### 问题 9：对话里的环境事实与口头偏好未沉淀（`standing_instructions` 与记忆双双漏记）
- **真实案例与数据**：
  - 数据库实测 `standing_instructions = 0` 条；
  - 今日对话中你明确交代“Google Play 账号在另一个 Chrome 实例里，你不用管了”，按分工这类环境事实应进记忆库（`standing_instructions` 只收“以后直接做/不用问”类放权原话），但实测 `pi_memory_items` 与今日 `pi_memory_candidates` 均 **0 命中**，两处都没有沉淀下来。
- **代码/机制根因**：
  - 主大脑对话（`brainTurn.ts`）缺少对用户口头交代的环境边界/工作习惯做自动抽取写入（放权类写 `standing_instructions`，环境/偏好事实写 `pi_memory_items` / `candidates`）的触发机制。
- **目标体验**：
  - 你在对话里随口说一句“以后 Google Play 后台账号你不用碰，在另一个 Chrome 里”或“官网 DEV 部署不用再问我”，助理回复时顺手记下（或带一句“已记住，以后涉及 Google Play 后台我会直接跳过登录步骤”）。
- **技术改造方案**：
  1. 在主大脑对话工具与提示词中，识别明确的长期约束/环境事实/交互偏好，自动写入 `standing_instructions` 或 `user_preference` 并向用户一句话确认；
  2. 在分拣和执行上下文中精简注入匹配当前项目的常驻指令。
- **验收指标**：
  - 相同环境边界或个人偏好不再需要用户第二次口头重复。

---

### P2 — 成本、性能与长期数据治理

---

#### 问题 10：分拣上下文 Token 严重膨胀（日均近 100 万 Input Tokens）
- **真实案例与数据**：
  - 今日 `104` 次分拣消耗 **`982,191` input tokens**（均 `9,444` / 最高 `17,312`），输出仅 `16,011` tokens（**61:1**）；
  - 排名前 8 的高耗分拣全来自 `chat=1348`（Aimee 张皓单聊，每次 `13,180–17,312` tokens）；
  - `backend-ts/src/pi/inbox/triagePrompt.ts` 仅系统提示词就达 **`6,251` 字符**。
- **代码/机制根因**：
  - `triageContext.ts` 已有 `DEFAULT_TRIAGE_BUDGETS`（`token_budget = 12000`），实测今日 104 个 bundle 全部 `over_budget = 0`、`truncated_blocks = {}`，但该预算过高且未计入 `triagePrompt.ts`（`6,251` 字符）与结构化 schema；以 `chat=1348` 的 `#1297`（`bundle=1315`）为例，`window_json` 跨度达 25 小时，仅 `summary_json.context` 闲聊就占 `6,711` 字符，叠加系统 prompt 导致实际 `input_tokens = 17,312`。
- **目标体验与改造方案**：
  1. 将 `triagePrompt.ts` 系统提示词精简 40%+（压缩冗余重复条款）；
  2. 将 `DEFAULT_TRIAGE_BUDGETS` 从 `12,000` 调低至 `4,500–5,000` 并缩短跨日闲聊上下文窗口，优先保障待分拣原文 > 最近 3 轮上下文 > 活跃 Matter；
  3. 持续扩展本地零成本预筛规则（系统机器人通知、纯表情/单字应答）。
- **验收指标**：
  - 单次分拣平均 input tokens 从 `9,444` 降至 **`<4,000`**，日均分拣 Token 成本降低 `>55%`。

---

#### 问题 11：记忆库反思整理（`pi_memory_reflections`）默认关闭，记忆只进不出
- **真实案例与数据**：
  - 今日硬删除 `3,441` 条 `disabled=1` 旧记忆后，活跃记忆仍有 `1,051` 条（其中 `agent_memory` `596` 条、`project_fact` `310` 条），`pi_memory_candidates` 积压 `277` 条；
  - 实测 `SELECT * FROM pi_memory_reflection_settings` 为空表（`[]`），`pi_memory_reflections = 0`（游标 `pi_memory_reflection_cursor` 停在 `event_id = 582278`）。
- **代码/机制根因**：
  - `memoryReflectionQueue.ts` 按项目开关且默认关闭（无配置行即关闭），且只在 Issue 验收后入队；线上从未为任何项目开启，导致反思合并从未运行。同时废止记忆原先采用 `disabled=1` 软删除。
- **改造方案**：
  1. 排查 `memoryReflectionQueue.ts` 为什么 `pi_memory_reflections` 一直为 0，确保每周/每累积 N 条自动做一次同类记忆合并与过期事实清理；
  2. 代码层将明确的废止/清理操作统一改为硬删除（保留 `pi_memory_suppressions` 防止同 key 复发），避免表体积重新膨胀。
- **验收指标**：
  - `pi_memory_reflections` 正常周期产出合并记录；活跃记忆规模稳定在精炼区间（如 `400–600` 条高密度有效记忆），无积压的软删除垃圾行。

---

#### 问题 12：每日 `prune` 仅截断大 Payload 不删旧行、缺少 `VACUUM` 与增量表覆盖
- **真实案例与数据**：
  - 实测 `launchd.out.log` 有 `30` 条 `events.prune_completed`，`startDailyEventPrune` 确实每日在跑；
  - 但其规则以截断大 payload（`issue_log_history`、`pi_action_results`、`pi_debug_snapshots`、`pi_context_budgets` 等 `modified_rows`）为主，并不删除陈年行，实测 `issue_events` 最老一行仍在 `2026-05-21`（`37,372` 行，`87.4 MB`），`pi_actions` 最老 `2026-07-13`；且未覆盖 `tracker_sync_events`（清理前 `61k` 行）与 `pi_guardian_event_inbox`（清理前 `14k` 行），也没有 `VACUUM` 回收空闲页，导致库膨胀至 `495.41 MB`（今日手动清理 + `VACUUM` 释放 `117.4 MB` 至 `378.01 MB`）。
- **改造方案**：
  1. 扩展 `pruneRules.ts`，在 payload 截断之外补充按 TTL 删除旧行：
     - 3 天前只读浏览类 `pi_actions` & `pi_action_events`；
     - 14 天前 `pi_action_events`、`tracker_sync_events`、`pi_guardian_event_inbox`；
     - 30 天前已终态普通 `pi_actions`；
     - 过期 >24h 的 `reminder_due`、>14d 的 `inbox_needs_review`、已交付完结的单次 `automation_definitions`；
  2. 开启 `PRAGMA auto_vacuum = INCREMENTAL` 并在夜间低峰执行 `incremental_vacuum`，保持数据库长期轻快。
- **验收指标**：
  - `runner.db` 体积稳定受控不再无限逼近 500 MB+；服务重启与冷启动稳定在 `60s` 内。

---

## 五、分阶段演进路线图与验收 KPI

### 阶段 A（降本与减法，1–2 天见效）
- [ ] **问题 10**：精简 `triagePrompt.ts` + 给 `triageContext.ts` 加 `4,500` token 硬预算
- [ ] **问题 2（后半）**：Proposal/Issue 终态 → Matter 自动收敛 + 建 Matter 前语义去重
- [ ] **问题 12**：内置夜间自动 TTL 清理任务（审计大表、过期提醒、已完结单次自动化）
- [ ] **问题 11**：激活 `pi_memory_reflections` 定期合并，废止记忆改硬删除

### 阶段 B（体验跃迁，从工单系统走向 Personal Agent）
- [ ] **问题 1**：上线**轻任务直办通道**（只读查询、明确分支 DEV 部署不再建重型 Issue）
- [ ] **问题 3**：分拣/建单注入“近 24h 同项目刚完成任务与活跃分支” + “近 2h 跨群已回复结论”
- [ ] **问题 4**：卡片流收束为两层信息面（打扰层 vs 静默层）
- [ ] **问题 5**：打通连续批准 3–5 次 → 完成回报附带一键升级 `auto` 放权

### 阶段 C（高阶个人助理闭环）
- [ ] **问题 6**：桌面端 `desktop_hook` / 钉钉本人回复自动作为进展同步回 Matter
- [ ] **问题 7**：“委派给同事（Waiting-on-Others）”定向监听回复自动唤醒原事项
- [ ] **问题 8**：研发单 `done` 后提供一键交付收口（发 DEV + 通知测试回归）
- [ ] **问题 9**：对话中口头边界/习惯自动沉淀为 `standing_instructions`

### 核心体验验收 KPI 目标

| 指标 | 2026-12-08 基线 | 阶段 B 完成后目标 |
| :--- | :--- | :--- |
| 日均 App Push 数量 | ~24 条（今日 30 条） | **≤ 6 条** |
| 提案卡废卡率（`handled_by_user` + `draft_unused`） | 37.7%（今日 50%） | **< 10%** |
| 单次分拣平均 Input Tokens | 9,444（最高 17,312） | **< 4,000** |
| `matters` 丢弃率（`dropped`） | 52% | **< 15%** |
| 轻量单从批准到开工等待 | 80–120s（今日已降至 0s） | **0s / 直接直办** |
| 单日 SQLite 写入失败数 | 498 次（今日已大幅治理） | **0 次** |
