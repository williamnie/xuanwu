# ADR-XW-0102：玄武知道你自己在做什么——会话总结、相关就问、做过就问关

- 状态：Accepted（2026-11-20 用户确认要点）
- 日期：2026-11-20
- 上游：ADR-XW-0099 §2.11（桌面 claude / codex 会话上报与续聊）、`docs/design/pi-memory-design.md`（小抄、每晚整理）、ADR-XW-0101（业务技能）
- 路径相对 `backend-ts/src/`

## 1. 背景

用户的日常工作大多在自己开的 Codex / Claude Code 会话里做，消息只是其中一部分。玄武却只看得到钉钉消息和它自己派的 issue。

2026-11-20 核实到的情况：

- 本机 hook 已经把每个自开会话的每一轮（用户说的话 + 最后回复）上报到 hub（`app/externalAgentSessions.ts`，Codex 存 `agent_turns(origin='desktop_hook')`，Claude 存 `external_agent_turns`，每会话 20 轮、7 天）。但这份数据只给手机 App 的提醒和查看用，`pi/` 下读它的地方是 0 处。
- 后果一：当天被用户驳回的两张工程卡（MOVO 签名 AAB、Free 账号退出挽留），用户在发卡前已经在自己的 Codex 会话里做了。
- 后果二：分拣看不懂上下文（"我昨天又改动"），早报只能讲流水线数字，小抄的"最近在忙"只有玄武派的 issue。
- 续聊能力已经有了（ADR-0099 §2.11）：能往原会话发话，Codex 走桌面 IPC owner 或 `thread/resume`，Claude 走活 pane 或 `claude --resume`。

## 2. 用户定的要点

1. 不逐轮用。每个会话由 Pi 维护一份"这件事干了啥"的总结，**绑 session_id**。总结的输入是每轮里**用户说的话 + 最后回复**（用户说的话里有人名和来由，例如"读下赵艺博 00:11 以后的消息"）。
2. 所有自开会话都看，不按项目或目录设边界（定位是 personal agent）。只排除玄武自己派的 issue 会话，它们已经作为 issue 记录。
3. 相关就**问**，不自动 resume。玄武要说出依据和"你已经做到哪"，再问要不要接着在那个会话里做。
4. 分拣建了 issue，但用户已经自己做了：同样**先问**再关，不自动关。
5. 业务技能不再作为单独的结论突出：结论落在 issue（或接着某个会话做），技能是附在上面的"上次的做法"。

## 3. 会话总结（S1）

新表 `own_session_summaries`，每个会话一行：

| 列 | 说明 |
| --- | --- |
| `session_key` | 主键，`codex:<id>` / `claude:<id>`，和 `external_agent_sessions.id` 一致 |
| `agent`、`machine`、`cwd`、`branch`、`project_id` | 从会话行复制；`project_id` 用已有的 cwd → 项目映射，映射不到为空 |
| `headline` | 一句话：这件事在做什么 |
| `summary` | 几行：做了什么、结论或结果、还差什么 |
| `status` | `in_progress` / `done` / `blocked` |
| `people` | JSON 数组：提到的人名（原文） |
| `covered_seq` | 已纳入总结的最后一轮 |
| `started_at`、`last_turn_at`、`updated_at`、`generated_by` | `generated_by` 取 `rule` 或 `model` |

- **触发**：agentic 周期里扫一遍。会话最后一轮结束超过 20 分钟、且有比 `covered_seq` 新的已完成轮次，就更新。会话结束（`end` 事件）时立即更新。每周期最多处理 N 个，避免一次压太多。
- **输入**：上一版总结 + 新增轮次的"用户说的话 + 最后回复"，经 `neutralize`，每轮截断，总长有上限。
- **模型**：新用途 `own_session_summary`（按用途配模型，默认跟分拣同一档）。输出 JSON：`headline`、`summary`、`status`、`people`。
- **规则版兜底**：模型失败时，`headline` 取首轮用户说的话前 60 字，`summary` 取最后回复前 200 字，`status` 为 `in_progress`。
- **保留**：原始轮次照旧 7 天；总结保留 60 天。
- **排除**：玄武自己派的 issue 会话（session_id 等于某个 issue 的 `codex_thread_id`）不进总结。

## 4. 谁读总结

### 4.1 一天的全貌（S1）

`ownWorkToday(db, now)`：今天（用户时区）有动静的总结，按时间排，一行一个会话：`时间 · 项目 · headline · 状态`。

- 小抄"最近在忙"段加上自开会话的项目和 headline（规则版拼接，模型版重写时一并读）。
- 主动回合（早晚报、午间）的现状摘要里加"你今天自己在做的"。
- `know_lookup` 增加一组"你自己的会话"，按关键词、人、项目查总结。
- 每晚记忆提炼的材料加上当天的会话总结（`own_session:<key>`），不是原始对话。

### 4.2 分拣（S2）

分拣上下文新增一块「你最近自己在做的」：最近 72 小时的总结里，和本段相关的那些（`people` 命中本会话的人名或发送人、同一项目、或关键词相近），最多 6 条，每条带 `s` 开头的编号。

分拣输出在 `triage_issue`、`reply_draft`、`run_skill` 上新增可选字段：

```json
"related_session": { "ref": "s2", "done": true, "note": "你凌晨已打好 1.0.3(143) 签名 AAB 交给了赵艺博，还没传 Play 内测" }
```

- `done: true`：用户已经做完了这件事。`done: false`：做了一部分，或者是同一件事的延续。
- `note` 是写给用户看的一句话，按提示词 v7 的口径写。

宿主核对 `ref` 确实在本次给出的列表里，不在就丢弃这个字段。

### 4.3 相关就问（S3）

分拣结论带了 `related_session` 时，不出原来的建单卡或回复草稿卡，改出一张**会话关联卡**（attention item，`primary_intent = "own_session_link"`）：

> 赵艺博问安卓包什么时候能传 Play 内测。我看你凌晨在 movo-mobile 的一个 Codex 会话里已经打好了 1.0.3（143）的签名 AAB，交给他了，但还没传内测轨道。要接着在那个会话里传吗？

| 选择（`choice_id`） | 结果 |
| --- | --- |
| `continue` 接着做 | 经续聊（ADR-0099 §2.11）把来源原文和一句说明发进原会话；会话离线或不可续聊时提示原因，并改为建 issue |
| `new_issue` 另开 | 按原结论建 issue（或起草回复），和没有关联时一样 |
| `done` 已经做完了 | 始终可选（`done: true` 时排第一）：不建单，结论记为本人已处理。分拣没看出做完、但用户自己办了时也要能关掉（2026-11-22 用户反馈） |
| `later` 先不做，记成待办 | 不发进会话、不建单，记成一条待办（标题是对方要的事，说明带上相关会话，`deferred: true`）。这条待办只在待办列表里（网页「待我处理 · 待办」、App 待办面板），不出「要你定」卡，在列表里完成 / 忽略（2026-11-30 用户反馈） |
| `not_related` 不是这个 | 按原结论处理，同时写一条分拣纠正（`triageCorrections`），以后同类判断更谨慎 |

- 卡片只在 `done: false` 时把"接着做"放在主按钮；`done: true` 时主按钮是"已经做完了"。
- 网页「待我处理」和手机 App 都出这张卡，选项相同、交互各按端习惯：网页一次点击的按钮，整行排在正文下面（改到别的会话收进「换个会话」）；App 单选 + 「就这样」，用现有的 `primary` + `choice_id`，不加新卡片类型（2026-11-30）。
- 这张卡不进放权规则，始终问。

### 4.4 做过就问关（S3）

总结更新后，用这个会话的总结去对还没开始的事：

- 状态为 `todo` 且没入队、来源是分拣的 issue；
- 还在等用户点头的回复草稿和技能执行提案。

匹配由同一次总结调用完成：模型输入里附上"等你处理的事"列表（最多 10 条，各带 `w` 编号），输出 `covers: [{ ref, note }]`。每命中一条，出一张**做过了卡**（`primary_intent = "own_session_done"`）：

> 「将 AI Filter Remover 部署到 Dev」这件事，我看你在 movo-website 的 Codex 会话里已经部署好了。我把它关了？

- `close` 关掉：issue 置为 `cancelled`（原因"本人已在自己的会话里完成"，附 session_key），草稿和提案以 `own_session` 身份驳回；记进首页"我替你处理了"。
- `keep` 留着：不动，同一条 7 天内不再问。
- 已经在跑的 issue 不出这张卡，只在 issue 上记一条提示"你好像也在自己的会话里做这件事"。

## 5. 业务技能降为做法（S4）

- 分拣仍可输出 `run_skill`，但界面上不再作为单独的结论类型：结论行和卡片显示"部署到 Dev · 按上次的做法"，技能名放在详情里。
- 技能执行提案的标题写这件事本身，不写技能名。
- 放权仍按 `skill.run:<id>` 计数，行为不变。
- 设置里的技能页保留，用来管理和修改。

## 6. 不做

- 不逐轮做总结或判断，不读工具调用和命令输出（本来就没存）。
- 不自动 resume，不自动关。关联卡和做过了卡不进放权规则。
- 不改续聊协议，不改 ADR-0099 的会话归属与鉴权。

## 7. 拆分

| # | 内容 | 依赖 |
| --- | --- | --- |
| S1 | 会话总结表、周期触发、模型与规则版、一天全貌接入小抄 / 主动回合 / `know_lookup` / 每晚提炼 | — |
| S2 | 分拣上下文「你最近自己在做的」、`related_session` 字段、提示词 v8 | S1 |
| S3 | 会话关联卡与做过了卡：后端、网页、App 决策 | S2 |
| S4 | 业务技能降为做法的界面与文案 | — |

## 8. 验收

- 真实数据回放，不用 mock：用 hub 上 2026-11-19 ~ 11-20 的会话和消息，重跑分拣。
  - AAB、Free 挽留两张卡应变成关联卡或做过了卡，而不是新的工程卡；
  - #1137 这类"已经在会话里做了一半"的应出关联卡。
- 每条总结抽查：headline 读起来像"这件事在做什么"，人名对得上。
- 浅色、深色、760px 下检查两张新卡。

## 9. 实现记录（2026-11-20）

- S1 `52314266`；S2–S4 `44bdea4d`。
- 代码位置：`pi/ownSessions/`。分拣链路（`triageContext`、`triageApply`、`triageCorrections`）只引用叶子模块 `ownSessionStore.ts`、`ownSessionRelevance.ts`、`ownSessionLinkItem.ts`；答复与补建提案在 `ownSessionLinks.ts`，只由 HTTP 层引用。原因：`triageContext → inboxAutonomy → triageApply` 是旧有的初始化环，`triageApply` 顶层读 `INFERRED_MEMORY_SEGMENT_LIMIT`，从卡片投影侧提前加载 `triageApplyWrites` 会让它在初始化前被访问。
- 两张卡在 App 协议里沿用 `subject_ref.type = "inbox_decision"`，id 带 `own-session-link:` / `own-session-done:` 前缀：现有 APK 遇到未知 subject 类型会抛错，不能新增类型。关联卡用 `choices` + `default_choice` + 一个"就这样"按钮。
- 路由：`POST /api/pi/inbox/own-session-links/:id/respond {choice}`、`POST /api/pi/inbox/own-session-done/:id/respond {close}`；App 走 `/api/app/cards/:id/decision`。
- "做过了"卡的候选必须能追溯到来源消息（issue 的 `source_excerpt` 或提案的 `evidence_refs` 里有 `external_event:N`），追溯不到的不出卡。
- S4：网页卡片标签 `USUAL WAY`、按钮"照做"、正文前缀"按上次的做法"；App 卡标签"要你定 · 按上次的做法"；提案标题直接写这件事，技能名只留在详情和账本括号里。
