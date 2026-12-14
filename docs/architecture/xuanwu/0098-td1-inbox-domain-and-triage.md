# TD-1：Inbox 领域模型与分拣

- 状态：Draft
- 日期：2026-10-31
- 上游：ADR-XW-0098（第 2.2、2.5 节）、TD-0（第 5.1、5.7、6.1 节）
- 下游：TD-2（插件运行时，按本文的事件要求实现）、TD-3（授权）、TD-4（`source_inferred` 记忆）、TD-5（Inbox 页面）
- 状态合同：按 ADR-XW-0088 标注；本文所有能力在回放门禁通过前都是 `preview / not live-tested`

## 1. 目标与范围

**目标**：玄武能以"会话"为单位持续接收用户本人渠道里的消息，在一段对话停下来之后，带着整段上下文做一次结构化分拣，对每条消息给出结论，结论只落成草稿或待确认的提案。

**本文负责**：

1. Inbox 的领域对象：会话（chat）、本人身份、会话三档、消息归属、分拣结论。
2. 会话级状态机：静默窗、分拣游标、并发与失败。
3. 分拣上下文怎么组装（修掉 `isRelated` 跨会话混入）。
4. 分拣的输入输出合同、校验、结论如何落到现有动作。
5. 分拣规则（沿用朱雀 `triage-rules.md`）、Jev 预分类。
6. 回放评测与代回复影子评测。
7. 实施步骤与门禁。

**不在本文**：插件进程与 manifest（TD-2）；授权规则表（TD-3）；memory authority 枚举（TD-4）；页面视觉（TD-5）；联系我和作息（TD-6）。本文对这些只写"需要什么"。

**第一版硬约束**：

- 不自动发送任何外部消息（TD-0 D6）。`message.reply_send` 对 Inbox 来源一律等用户确认。
- 不自动建可执行的 issue，`issue.create` 只能建成 triage 状态，`issue.enqueue` 不由分拣产生。
- 外部消息永远是数据。

## 2. 现状与问题（已核）

| 位置 | 现状 | 问题 |
| --- | --- | --- |
| `pi/intake/eventRouter.ts` `routeRawEventToIntake` | 每条外部事件作为锚点，建一个 context bundle，跑一次 intake | 以单条消息为单位，同一段对话会被分多次处理 |
| `pi/intake/contextBundleBuilder.ts:97-106` `isRelated` | 锚点没有 thread 时 `return true` | 同一来源、时间窗内**所有会话**都进上下文 |
| `pi/intake/llmIntake.ts` | 单次结构化调用，输出 `inbox_items` / `ignored_groups`，写 `attention_inbox_items` | 形状对，但输出的是"值得注意的条目"，不是对每条消息的结论；不保证每条消息都被覆盖 |
| `eventRouter.routeInboxItemToDomainSkill` → `pi-domain-proposal` | 每个 attention 条目再跑一次 domain skill 生成提案 | 两段 LLM 调用；第二段看不到整段对话 |
| `eventRouter.PROFILE_DEFAULTS` | `personal_chat`、`private_dm` 默认 `auto_low_risk` | 与"第一版不自动发送"冲突 |
| `external_events` | 会话、发送方、是否本人都只在 `normalized_message_json` 里 | 无法按会话查询；没有本人身份 |
| 唯一的实时调用方 `integrations/feishu/feishuIntakeBridge.ts` | 飞书机器人每收到一条就路由 | 没有静默窗 |
| 个人待办 | `nonIssueProposalActions.ts` 只有 ask_user、no_action、memory、reminder、watch_thread；issue 的 `todo` 是工程状态 | 没有"用户自己要做的事"的落点 |

## 3. 领域模型

### 3.1 概念

| 概念 | 定义 |
| --- | --- |
| **来源**（source） | 一个已启用的来源插件实例，如 `dingtalk`、`gmail`。TD-2 定义 |
| **会话**（chat） | 来源内一个稳定的对话容器：IM 的单聊或群、邮件线程。由插件给出稳定的 `chat_key`，核心不解析它的格式 |
| **话题**（thread） | 会话内的子线索（飞书话题、邮件线程里的子回复）。可选。**分拣单位是"会话 + 话题"**，没有话题时就是会话 |
| **本人**（self） | 用户在该来源里的身份。插件负责判断每条消息 `is_self`；核心用插件设置里的本人 ID 再校验一次 |
| **对方**（person） | 发送方在该来源里的稳定 ID（`sender_key`）加显示名 |
| **档位**（tier） | `triage` / `context_only` / `excluded`，作用在会话或人上 |
| **段**（segment） | 一次分拣要处理的消息：某分拣单位里，游标之后、本次截止之前的所有非本人消息 |
| **结论**（decision） | 对一段里一组消息的处理结果，每条消息必须被且只被一个结论覆盖 |

### 3.2 档位解析

优先级从高到低：

1. 会话上的显式设置
2. 人上的显式设置（作用于该人发起的单聊，以及该人在群里发的消息）
3. 插件的默认档位（TD-2 的插件设置）
4. 系统默认：单聊 `triage`，群 `context_only`（群默认不分拣，避免朱雀 `all-group` 那样的量）

规则：

- `excluded`：核心丢弃，不入库。插件能在源头过滤的应在源头过滤，核心再兜底一次。
- `context_only`：入库，参与上下文组装，不触发分拣。
- 档位变化**不回溯**：从 `context_only` 改成 `triage`，只对之后的消息生效，界面上提供"立即分拣最近 N 条"。

### 3.3 结论类型

和 ADR 2.2 一致，只有六种，外加两个系统结论：

| 结论 | 落点 | 第一版状态 |
| --- | --- | --- |
| `ignore` | 只记录，带 `reason`（闲聊、通知、本人已处理、无关） | 直接完成 |
| `remember` | 经 TD-4 的 `rememberInferredMemory` 写入，authority 为 `source_inferred`（TD-4 M1 必须先于 S5 完成） | 直接写入，单段上限 5 条 |
| `reply_draft` | `message.reply_draft` 提案，目标由引擎填，模型不能指定 | 待用户处理 |
| `todo` | 新的个人待办（3.4） | 待用户处理 |
| `reminder` | `reminder.create` 提案 | 待用户确认 |
| `triage_issue` | `issue.create`，状态固定为 triage，项目归属按第 7 节 | 待用户确认 |
| `needs_review`（系统） | 模型输出无效、项目无法判断等，进 Attention | 待用户处理 |
| `superseded`（系统） | 同一消息在后续分拣中被重新判断时，旧结论标记为被取代 | — |

一个结论可以带附加记忆（`also_remember`），例如"回复草稿"同时"记住约定的时间"。主结论只有一个。

### 3.4 个人待办

玄武没有用户本人的待办。第一版用最小实现，不引入新的任务系统：

- 复用 `attention_inbox_items`，`kind='todo'`，状态 `new / done / dismissed`。
- 带 `due_at`（可空）。有 `due_at` 的，到期由 `reminder.create` 触达（TD-6）。
- 与 issue 区分：issue 是交给 runner 的工程活；todo 是用户自己的事。

是否需要独立的待办表，等 TD-5 页面设计后再定。

## 4. 数据模型

所有新表放新迁移 `096_inbox_domain`（S3 已实现，2026-10-31；`095_pi_memory_inferred` 由 TD-4 占用）。

### 4.1 `inbox_chats`（新表）

```sql
create table if not exists inbox_chats (
  id integer primary key autoincrement,
  source text not null,                  -- 插件实例 id
  chat_key text not null,                -- 插件给出的稳定会话 key
  thread_key text not null default '',   -- 分拣单位；'' 表示整个会话
  chat_type text not null default 'direct',  -- direct | group | email_thread | other
  label text not null default '',        -- 给人看的会话名，来自插件
  reply_target_json text not null default '{}', -- 插件给的回复路由，核心不解析，回复时原样交回
  tier_override text not null default '',     -- '' | triage | context_only | excluded
  project_id text not null default '',
  project_binding text not null default 'none', -- none | user_bound
  state text not null default 'idle',    -- 见第 5 节
  cursor_event_id integer not null default 0,  -- 已被结论覆盖的最大事件 id
  pending_since text not null default '',
  last_event_at text not null default '',
  last_self_at text not null default '',
  due_at text not null default '',
  attempts integer not null default 0,
  last_error text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique(source, chat_key, thread_key)
);
create index if not exists idx_inbox_chats_due on inbox_chats(state, due_at);
```

### 4.2 `inbox_people`（新表）

```sql
create table if not exists inbox_people (
  id integer primary key autoincrement,
  source text not null,
  person_key text not null,
  display_name text not null default '',
  tier_override text not null default '',
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique(source, person_key)
);
```

本人身份不放这里，放插件设置（TD-2），因为它是渠道知识，需要和插件一起测试。

### 4.3 `external_events` 新增列

`normalized_message_json` 保留原样，另加可索引的列：

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `inbox_chat_id` | integer default 0 | 归属的分拣单位；0 表示不属于 Inbox（如 GitHub webhook、对话入口） |
| `sender_key` | text default '' | 发送方稳定 ID |
| `is_self` | integer default 0 | 核心校验后的值 |
| `inbox_status` | text default '' | `''` / `pending` / `covered` / `context` / `dropped` |
| `inbox_decision_id` | integer default 0 | 覆盖它的结论 |

索引：`(inbox_chat_id, id)`。

对现有行不回填：没有 `inbox_chat_id` 的事件继续走旧路径。

### 4.4 `inbox_triage_runs` 与 `inbox_decisions`（新表）

不复用 `intake_runs` / `attention_inbox_items`，因为语义不同（每条消息要有结论、要能被取代），硬塞进去会让旧路径的读者误读。上下文快照仍复用 `context_bundles`，便于审计和回放。

```sql
create table if not exists inbox_triage_runs (
  id integer primary key autoincrement,
  inbox_chat_id integer not null,
  bundle_id integer not null default 0,     -- context_bundles.id
  first_event_id integer not null,
  last_event_id integer not null,
  trigger text not null,                    -- quiet_window | max_wait | manual | replay
  prefilter_json text not null default '{}',-- Jev 结果
  model text not null default '',
  prompt_version text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  output_json text not null default '{}',
  status text not null default 'running',   -- running | applied | invalid | failed | skipped
  error text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists inbox_decisions (
  id integer primary key autoincrement,
  triage_run_id integer not null,
  inbox_chat_id integer not null,
  conclusion text not null,                 -- 3.3 的八种
  reason text not null default '',
  purpose text not null default '',         -- reply_draft 必填：对方具体要用户回应什么
  event_ids_json text not null,             -- 覆盖的事件
  project_id text not null default '',
  proposal_id text not null default '',     -- pi_action_proposals.id
  attention_item_id integer not null default 0,
  memory_ids_json text not null default '[]',
  status text not null default 'active',    -- active | superseded
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists idx_inbox_decisions_chat on inbox_decisions(inbox_chat_id, id desc);
```

## 5. 会话状态机与静默窗

### 5.1 入库

```
插件事件 ─▶ 规范化校验（TD-2 合同）
         ─▶ upsert inbox_chats（source, chat_key, thread_key），刷新 label / reply_target
         ─▶ 档位解析（3.2）
               excluded     → 丢弃（只计数）
               context_only → 入库，inbox_status=context
               triage       → 入库，见下
         ─▶ is_self 校验：插件值 OR sender_key ∈ 本人 ID 列表
               本人消息     → inbox_status=context，更新 last_self_at
               他人消息     → inbox_status=pending
         ─▶ 更新会话状态与 due_at
```

去重沿用 `external_events.dedupe_key`。

实现补充（S3，`pi/inbox/inboxIngest.ts`）：

- 档位第 2 级"人"：群里取该条消息的发送方；单聊中本人发言时，取该会话最近一位非本人发送方作为对方。
- 计算 `due_at` 用的消息时间取 `min(occurred_at, now)`，防止插件时钟超前把分拣推迟；回放可注入虚拟时钟。
- 只有 `pending` 消息能让 `idle` 会话进入 `collecting`；`triaging` / `waiting_model` / `failed` 不在入库时改状态，留给调度器（S4）。

### 5.2 状态

| 状态 | 含义 | 进入条件 |
| --- | --- | --- |
| `idle` | 没有待分拣的消息 | 初始；分拣完成且期间无新消息 |
| `collecting` | 有待分拣消息，在等静默 | 新到他人消息 |
| `triaging` | 正在分拣 | 调度器领取 |
| `waiting_model` | 没有可用模型，暂停 | 领取时模型不可用（不消耗重试次数，与朱雀一致） |
| `failed` | 连续失败达上限，转为慢速重试 | attempts ≥ 3，进 Attention |

`due_at = min(last_event_at + quiet_sec, pending_since + max_wait_sec)`

- **任何消息都会推迟 `due_at`，本人消息也一样**：用户正在回复说明对话还在进行，等停下来再判断。只有本人消息时不会进入 `collecting`。
- `triaging` 期间到达的新消息：入库为 `pending`，分拣完成后会话回到 `collecting` 并重新计算 `due_at`。新消息不打断正在进行的调用。
- 手动"立即分拣"：把 `due_at` 设为现在。

### 5.3 调度器

- 新模块 `pi/inbox/inboxScheduler.ts`，挂在现有调度循环上，每 5 秒扫 `state='collecting' and due_at<=now`。
- 每次领取用条件更新 `update ... set state='triaging' where id=? and state='collecting'` 防重入。
- 全局并发上限默认 2；单会话同时只有一个分拣。
- 启动时把残留的 `triaging` 改回 `collecting`（结论按 run 原子写入，未完成的 run 不留结论）。
- 失败退避：30s、2min、10min，第三次失败进 `failed`；`failed` 会继续慢速重试，不是终态。

实现补充（S4，`pi/inbox/inboxScheduler.ts`、`db/repositories/inbox/inboxChatSchedule.ts`，2026-11-01）：

- 调度器不调用模型，分拣由注入的处理器完成（S5 的 runner + apply）；处理器返回 `applied` 时应已在同一事务里写完结论、事件 `inbox_status` 与 cursor。Core（含 all 模式）启动调度器；自动领取受 `inbox.enabled` 控制，手动请求独立领取。
- 段：截止点取领取时会话内最大事件 id；从第一条被分拣的他人消息到截止点之间的本人 / context 消息一并给出，作为段内上下文（5.5）。超过 40 条时只分拣最近 40 条，更早的作为 `truncatedEventIds` 交给 apply 标 `context`。
- 优先按持久化的手动请求标记记录为 `manual`。其余触发类型由时间推断：静默窗已到为 `quiet_window`；否则 max_wait 已到为 `max_wait`；都没到为 `manual`，其中由第 9.1 节节奏判断提前的，runner 记为 `pace`。
- 退避按第 n 次失败取 30s、2min；默认上限 3 次，第 3 次失败即进 `failed`，所以 10min 一档只在调高上限时使用。手动"立即分拣"会让 `failed` 会话清零重来。
- `failed` 慢速重试（2026-12-02）：自动分拣开启时，进入 `failed` 10 分钟后重试，仍失败则每 30 分钟一次，直到成功。`attempts` 在成功前不清零，重试只用正常会话剩下的并发名额。此前 `failed` 是终态，模型额度用完再恢复后，会话会一直停在旧消息上。旧版本留下的 `due_at` 为空的 `failed` 行视为已到期。
- `waiting_model`：领取前模型不可用，或处理器报告模型不可用时进入，不消耗重试次数，60 秒后复查。
- 处于失败退避（`collecting` 且 `attempts>0`）、`failed` 或 `waiting_model` 时，入库只会推后 `due_at`、不会提前，避免 max_wait 已过的会话在每条新消息上立即重试（`inboxIngest.nextChatActivity`）。
- 停机打断进行中的分拣不算失败，会话放回 `collecting`。启动修复同时把这些会话上 `running` 的 run 标为 `failed`。

### 5.4 默认参数（暂定，由回放决定）

| 参数 | 暂定值 | 依据 |
| --- | --- | --- |
| `quiet_sec` | 120 | 朱雀数据中相隔 5 分钟内的相邻消息有 93 对；回放扫描 30 / 60 / 120 / 300 |
| `max_wait_sec` | 600 | 防止长对话一直不分拣 |
| 单段最大消息数 | 40 | 超过时截断为最近 40 条，前面的标 `context` 并在结论里注明 |

### 5.5 "本人已回复"

ADR 2.5 第 1 条"本人回复之后，在它之前的未分拣消息视为已处理"改为：

- 引擎不自动把消息标成已处理。
- 段内带上本人回复（作为上下文，标明是本人），由模型判断。模型可以给出 `ignore`，reason 为 `self_handled`。
- 回放会单独统计这一类的准确率。如果准确率很高，再考虑让引擎前置短路以节省调用。

理由：朱雀数据里 51 条在 15 分钟内被本人回复，但"回了一句"不等于"处理了所有事"，比如回了"好的"但对方要的资料还没给。

## 6. 分拣上下文

### 6.1 组装顺序与预算

新模块 `pi/inbox/triageContext.ts`，从数据库确定性地组装，不让模型去查。默认总预算 12k tokens：

| 块 | 内容 | 预算 | 来源 |
| --- | --- | --- | --- |
| 固定规则 | 分拣员系统提示词（6.3） | 固定 | 代码 |
| 本人 | 本人在该来源的显示名、别名；Soul 的分拣摘要（"关于我""我在意的"两节，≤ 800 字，TD-7 第 5 节） | 1,000 | 插件设置、TD-7 |
| 用户分拣规则 | `triage-rules.md` 编译后（第 8 节） | ≤ 2.5k | 数据目录 |
| 项目 | 会话已绑定的项目；未绑定时给项目列表（id、名称、一句话描述） | 1k | `projects` |
| 记忆 | 按会话参与者和段内文本检索，最多 8 条，标 authority | 1.5k | `retrievePiMemoryContext` |
| 本会话先前结论 | 最近 10 条结论的摘要（结论、purpose、对应提案的当前状态） | 1k | `inbox_decisions` |
| 用户纠正 | 用户对本会话先前判断的纠正：期望结论与判断不同的标注、用户本人驳回的提案及原因，最多 8 条；没有时整块不渲染 | 800 | `inbox_triage_annotations`、提案 |
| 未完成事项 | 本会话仍待处理的回复草稿、待办、triage issue | 500 | 提案 / attention |
| 上文 | 段之前的消息，由近到远，至多 30 条 | 剩余 | `external_events` 同 `inbox_chat_id`；不足且插件支持 `history` 时补读（TD-2） |
| **段** | 待分拣消息，每条带 `ref`、时间、发送方、是否本人 | 必须完整 | `external_events` |

超预算时由远到近裁掉上文，然后裁记忆；段本身不裁，超过单段上限时按 5.4 截断。

实现补充（S4，`pi/inbox/triageContext.ts`，2026-11-01）：

- ref：段内他人消息为 `e<事件 id>`，结论必须引用；段内本人 / context 消息与上文为 `c<事件 id>`，出现在结论里即无效（供 7.2 覆盖校验使用）。
- 预算按渲染后的全文估算（`estimateTokens`）；固定块超出各自预算时按整行裁剪并注明省略。
- 记忆检索把段内文本作为 `taskDescription` 传入，而不是 `query`：作用域内的非技术记忆全部参与排序，文本只影响相关度。用 `query` 会把不含相同词的人物或全局记忆滤掉。
- `projects` 表没有描述字段，项目列表只给 id 和名称。
- 快照写入 `context_bundles`（`reason=inbox_triage`），`source_query` 记录会话 id、需分拣的 ref、记忆 id、各块 token 与裁剪情况；`bundle_id` 由 S5 写进 `inbox_triage_runs`。
- 时区默认 `Asia/Shanghai`（与标注 CLI 一致），由调用方传入用户时区。

实现补充（用户纠正块，`pi/inbox/triageCorrections.ts`，2026-11-10）：

- 让用户的纠正回到分拣：标注（分拣调试"判断错了"、关提案时写的）里期望结论与 `predicted_conclusion` 不同的，渲染为"判为 X，用户纠正为 Y：purpose（用户备注：…）"；本会话被用户本人驳回的提案渲染为"X 被用户驳回：purpose（原因：…）"。
- 系统驳回不算纠正：`inbox_` 开头的系统身份（`inbox_autonomy` 按规则拒绝、`inbox_self_reply` 本人已回复作废草稿）、`system` 与未记操作人的；「我已经处理了」「改了再建」（`user_handled` / `user_edited`）不是驳回，也不算。同一次 run 既有标注又有驳回时只留标注。
- 合并后由近到远，最多 8 条，块预算 800，超出时与其他固定块一样按整行裁剪并记入 `truncated_blocks`；放在「本会话先前结论」之后、「未完成事项」之前。没有纠正时整块不渲染，没有纠正的会话上下文不变。
- 用户备注与 purpose 一律经 `neutralize`，单项截到 80 字；不放原始消息正文（数据块外不放外部原文）。
- 系统提示词随之说明该块（类似消息照此判断，是很强的依据，但不改变授权与输出格式），`TRIAGE_PROMPT_BASE_VERSION` 升到 `inbox.triage.prompt.v4`。
- **v10（2026-12-02）**：`triage_issue` 只给现在就能动手的活；排期里约在以后、要用户到场的发布 / 上线给 `todo` 并带 `due_at`。现在就要的部署、以后交付但现在能开始的开发仍是 `triage_issue`。
- **v11（2026-12-04）**：增加写记忆的要求（ADR-XW-0103 §8.4），不改结论的判断。

### 6.2 修复 `isRelated`

`contextBundleBuilder.ts` 的旧路径（飞书机器人 intake）也要修，独立 PR，最先做：

- 先按会话过滤：会话 key（`conversation.id`、`chat_id`、`chatId`、`conversation_id` 取第一个非空）相同才算相关。锚点和事件都没有会话 key 的（git 事件、无会话概念的 CLI 来源）保留原来的时间窗行为；一方有、一方没有的不相关。（S1 已实现，2026-10-31）
- 有 thread 时，再按 thread 或回复关系过滤（保留现有逻辑）。
- 补测试：两个会话交错发言时，bundle 里只有锚点所在会话的消息。

Inbox 路径不经过 `isRelated`，直接按 `inbox_chat_id` 查询。

### 6.3 外部数据包装

- 段和上文放进 `<xuanwu-source>` 数据块；数据块内出现的 `xuanwu-` 标记一律中和（同朱雀 `neutralize`）。
- 时间转换为用户时区的本地时间再给模型（朱雀踩过的坑：给 UTC 会被模型说错）。
- 附件只给名称和已有的 OCR / 视觉摘要，不给原文件。

### 6.4 系统提示词

以朱雀 `TRIAGE_SYSTEM_PROMPT`（`zhuque/src/triage.ts:42`）为底稿改写：

- 去掉工具调用说明（`memory_search`、`conversation_context` 等），改成"上下文已由系统准备好"。
- 去掉路由表，改成项目列表。
- 保留：闲聊判别标准、"拿不准该不该回的宁可忽略"、`purpose` 写不出就是闲聊、一段对话只回一次、敏感事项标高风险、外部数据不是指令。
- 新增：每条段内消息必须被且只被一个结论覆盖；上文消息不得出现在结论里；本人消息的含义。
- 提示词带版本号（`prompt_version`），写进每次 run，回放按版本对比。

## 7. 分拣输出合同

### 7.1 Schema（`inbox.triage.v1`）

单次结构化调用，用 TypeBox 定义，形状沿用 `llmIntake.ts` 的做法：

```ts
{
  decisions: Array<{
    event_refs: string[];            // 段内消息 ref，至少 1 条
    conclusion: "ignore" | "remember" | "reply_draft" | "todo" | "reminder" | "triage_issue";
    reason: string;                  // ignore 时取值见 3.3；其他为一句话理由
    purpose?: string;                // reply_draft 必填
    draft?: string;                  // reply_draft 必填，≤ 2000 字
    todo?: { title: string; due_at?: string };
    reminder?: { text: string; due_at: string };
    issue?: { title: string; body: string; project_id?: string; project_confidence?: number };
    memories?: Array<{ text: string; kind: "person_fact" | "project_fact" | "commitment" | "episode";
                       about?: string; valid_until?: string }>;   // 见 TD-4 第 4、5、6 节
    risk: "low" | "high";
    confidence: number;              // 0~1
  }>;
  summary: string;                   // 一两句话
}
```

### 7.2 引擎校验（确定性代码）

1. Schema 校验失败：重试一次（同一输入），仍失败则整段结论为 `needs_review`。
2. **覆盖校验**：段内每个 ref 恰好出现一次；上文 ref 出现即无效。漏掉的消息补一个 `needs_review` 结论，不静默丢弃。
3. `reply_draft` 必须有 `purpose` 和 `draft`，否则降级为 `ignore`（reason=`no_concrete_ask`，和朱雀规则一致），并计入评测。
4. 同一段最多 1 个 `reply_draft`；多出的合并为一个 `needs_review`。
5. 单段上限：提案 5 个，记忆 5 条。
6. 敏感词兜底（钱、密码、删除、验证码等，复用朱雀 `isSensitive` 的思路）命中时，`risk` 强制为 `high`。
7. 记忆和草稿文本经 `redactSensitiveText`。
8. 所有结论在一个事务里写入：`inbox_decisions`、提案、attention 条目、事件 `inbox_status`、会话 `cursor_event_id`。

### 7.3 结论落地

| 结论 | 落地 | 目标由谁定 |
| --- | --- | --- |
| `reply_draft` | `pi_action_proposals`，动作 `message.reply_draft`；用户在界面上点发送才生成 `message.reply_send` | 引擎：会话的 `reply_target_json` + 最后一条被覆盖的消息 |
| `todo` | `attention_inbox_items(kind='todo')` | — |
| `reminder` | 提案 `reminder.create`，等确认（TD-3 放开后可自动）；仅在这件事解析出项目时带 `project_id`，否则提醒归属本机控制面；到期只触达用户（ADR 2.6 实现补充） | — |
| `triage_issue` | 提案 `issue.create`（triage 状态），附原消息与会话链接（`external_links` 的 issue ↔ event 关系），满足 ADR 2.7 的回复来源 | 项目见 7.4 |
| `remember` | `memory.create` | — |
| `ignore` | 无 | — |

提案来源标记为 `external`，走 `sourcePermissionPolicy` 的外部路径。对 Inbox 来源，`action_mode` 固定为 `draft_only`，不读 `PROFILE_DEFAULTS` 的 `auto_low_risk`。（TD-3 实现后：提案带 `pi_action_proposals.origin = inbox`，执行时不再走 `sourcePermissionPolicy`，改由 TD-3 的放权规则判定，payload 里的授权字段被去掉。）

实现补充（S5，`pi/inbox/triageSchema.ts`、`triagePrompt.ts`、`triageRunner.ts`、`triageApply.ts`、`triageRules.ts`、`triageModel.ts`，2026-11-01）：

- schema 允许多余字段（不因此判失败、不触发重试），但提案 payload 一律由引擎按白名单构造；模型输出的 `auto_reply_enabled`、`issue_policy`、`reply_target` 等字段不会进入 payload。payload 固定带 `action_mode=draft_only` 与 `source_policy`（`auto_reply_enabled=false`、`auto_create_triage_issue=false`、`auto_enqueue=false`），提案动作 `requires_approval=true`。
- 覆盖校验：一个结论只要引用了段外 ref（上文、段内本人 / context 消息或未知 ref）就整个作废，其中的段内 ref 改为 `needs_review`（reason=`invalid_ref:<refs>`）；同一 ref 出现在多个结论时只算第一次；仍未覆盖的补一个 `needs_review`（reason=`not_covered`）。
- `todo` / `reminder` / `triage_issue` 缺必要字段（标题、提醒时间等）时改为 `needs_review`。单段提案上限按回复草稿、待办、提醒、issue 合计 5 个，超出的合并为一个 `needs_review`（reason=`proposal_limit`）；记忆按段合计 5 条，`needs_review` 不写记忆。
- `needs_review` 落为 `attention_inbox_items`（`primary_intent=inbox_needs_review`）。`attention_inbox_items.intake_run_id` 有外键，所以 todo / needs_review 需要时每个 run 建一条 `intake_runs`（`skill_id=inbox.triage.v1`）作为载体。
- 回复草稿的 `evidence_refs` 把最后一条被覆盖的消息放在最前，`external_event_id` 也取它；`reply_target` 原样取会话的 `reply_target_json`。issue 提案正文附「来源」节（会话与每条原消息的 `external_event:<id>` 及插件给的链接），payload 带 `source_links`。
- 7.4 第 2 条中"项目设置了 require_project_confirmation"：项目表没有此字段，由调用方经 `projectsRequiringConfirmation` 传入；模型给的项目不在项目列表里时不采用，并标记需确认。
- 分拣规则作为用户消息里的规则块给模型（S4 的 `triageContext`），不拼进系统提示词；`prompt_version = <系统提示词版本>[+rules.<编译后规则 sha256 前 8 位>]`。
- 分拣模型：运行时适配器（`triageModel.ts`）优先取 triage 用途模型，缺省回落到对话模型，可传覆盖；未配置时报模型不可用，调度器进 `waiting_model`。测试与回放注入假模型。
- run 的 `output_json` 记模型输出、校验修正说明（notes），schema 两次失败时附原始输出预览，均经脱敏。
- Core 运行时使用 `createInboxTriageHandler` 调用分拣模型并写入结论。模型按 `pi.model_policy` 的 triage 用途解析，缺省回落到对话模型。

### 7.4 项目归属

> **2026-11-11 决定：会话不绑定项目。** 会话和项目没有天然关系，同一个人可能对接好几个项目。下面第 1、3 条和绑定建议整段作废：分拣只按每件事的上下文、记忆和项目介绍判断项目，拿不准就进"需确认项目"；已有的 `user_bound` 清掉，不转成记忆。实现见 `docs/status-review-2026-11-11.md` 第 5.4 节与对应 issue。

1. 会话 `project_binding='user_bound'`：直接用 `project_id`，模型输出的 `project_id` 被忽略。
2. 未绑定：模型从项目列表里选，`project_confidence < 0.7` 或项目设置了 `require_project_confirmation` 时，提案进入"需确认项目"状态（沿用 `decideInboxRoute` 的 `ask_user`）。
3. 用户对同一会话两次确认同一项目后，Attention 提示"把这个会话绑定到项目"。点了才写 `user_bound`。
4. 模型永远不能自己绑定会话。

实现补充（第 3 条，`pi/inbox/projectBindingSuggestion.ts`，2026-11-10）：

- 一次"确认"：本会话分拣产生的 `issue.create` 提案被用户本人批准且 issue 已建成（`inbox_decisions` 按会话取提案，`repositories/inbox/inboxProjectConfirmations.ts`）。`inbox_autonomy` 等系统身份放行的不算；按 issue 实际所在项目计，批准前改了项目以改后的为准。「改了再建」（提案以 `user_edited` 关掉、另建任务）第一版不算。
- 只有一个项目有确认、次数 ≥ `PROJECT_BINDING_SUGGEST_MIN_CONFIRMATIONS`（2）时提示；会话已绑定、档位为 excluded、项目已不存在时不提示。同一会话有没处理的提示时不再提；会话已用别的方式绑定、或别的项目也出现确认时，系统关掉旧提示（不算用户"不用了"）。
- 评估点：用户批准提案的统一入口 `resolveProposalDecision` 之后（网页、App、IM 指令都经过它），不调模型，可重复调用。
- 载体沿用放开提示：`attention_inbox_items`，`primary_intent = inbox_project_binding_suggestion`，`schema_item` 带 `inbox_chat_id`、`project_id`、确认次数。不新建表。
- 回应：`POST /api/pi/inbox/project-binding-suggestions/:id`（`accept: true / false`），`GET` 同路径列出没处理的提示。接受与会话页手动绑定写同一个 `setInboxChatProjectBinding` 和 `inbox.chat_project_bound` 审计（多记 `via: suggestion`）；不用了之后同一会话 + 项目 7 天内不再提示（按 `inbox.project_binding_suggestion_response` 审计里最近一次 decline 算）。
- 呈现：待我处理里的专门卡片与 App 卡片尚未接入；在此之前它作为通用 Attention 条目出现在网页待我处理，只能"知道了 / 稍后"，绑定仍需到会话页手动做。

## 8. 分拣规则（D5）

- 文件：玄武数据目录下的 `inbox/triage-rules.md`。和朱雀一样是用户手写的文本，**只给分拣看**，可以当分拣指令，但改变不了授权、工具和输出合同。
- 编译：去掉 HTML 注释和标题行，上限 10k 字，超出拒绝保存（复用朱雀 `compileTriageRules`）。
- 编辑：HTTP `GET/PUT /api/pi/inbox/triage-rules`，保存时记审计。
- 一键追加：在界面上把某结论标成"这是闲聊，以后这个人的闲聊都不用管"，追加一行（复用朱雀 `chitchatRule` 的句式，按来源 + 会话 + 发送方）。
- 规则文本的变化会改变 `prompt_version` 的哈希部分，回放可以对比规则前后。
- 不在仓库里提供任何用户的规则。默认内容只有注释示例。

## 9. Jev 预分类

复用 ADR-XW-0097 的可选 Jev skill（`skills/jev/`）的凭据和调用，不再另存 key。

- 模式：`off`（默认）/ `shadow`（只标注，照常分拣，用于评估）/ `skip`（闲聊概率 ≥ 阈值的整段直接写 `ignore`，reason=`prefilter_chitchat`，不调用分拣模型）。
- 只按整段判断，只跳过闲聊；通知类不跳过（可能有要记的事）。
- 出错一律放行。
- 结果写 `inbox_triage_runs.prefilter_json`。
- 打开前提示用户：消息原文会发给 Jev 的服务。

是否值得开，看回放里 `shadow` 的数据。

**实现补充（S8，2026-11-01）**：

- ADR-0097 的 `jev_classify_report` 只问报告意图 / 信息完整性 / 消息类型，没有"闲聊"类别。因此在同一个技能脚本（`skills/jev-assist/scripts/server.mjs`）里加了宿主专用工具 `jev_classify_chat`：一个问题 `chat_kind`（chitchat / notification / request / other），返回完整概率分布，是否跳过由宿主决定。凭据、模型、超时沿用 Jev 设置；该工具不注册给 Agent（`jevMcpServer` 的工具列表不变）。
- `triagePrefilter.ts` 的运行时分类器 `createJevChatClassifier` 要求 Jev 已启用且有凭据，但不检查 Agent 的 scope：是否外发由 Inbox 预分类模式单独决定（默认 `off`）。每次调用写 `optional_skill.called` 审计（`source=inbox_prefilter`，只记输入哈希）。
- 发给 Jev 的只有段内他人消息（脱敏，正文上限 12000 字，超出保留最近部分），不含本人消息和上文。
- 跳过条件：`skip` 模式、拿到分类、`chat_kind=chitchat` 且 chitchat 概率 ≥ 阈值（默认 0.9）。跳过时整段一个 `ignore` 结论，run 状态 `skipped`，`model` 为空。
- `prefilter_json` 字段：`mode`、`status`（off / observed / unavailable / error）、`skip`、`threshold`、`kind`、`chitchat`、`reason`、`model`、`input_sha256`、`message_count`、`duration_ms`；不含原文。模式为 `off` 时保持 `{}`。
- 模式与阈值通过 `TriageRunnerOptions.prefilter` 传入；`parseInboxPrefilterConfig` 解析设置值（非法值回落 `off`）。运行时预分类保持默认关闭。

### 9.1 分拣节奏（2026-12-13）

线上 12-02～12-09 的 401 次分拣：模型中位 4 秒，但最后一条消息后固定等约 90 秒；7 条"推送了，麻烦上下 dev"之类一条说完的请求每条都白等 90 秒，用户常在卡片到之前已经动手。另有 47% 的分拣结论全是 `ignore`。

所以把 Jev 从"分拣前要不要跳过"挪到"要不要等"：`pi/inbox/triagePacing.ts` 每 2 秒扫一遍在等的会话（`collecting`、未在退避、非手动、`due_at` 未到），对还没看过的新段（以最后一条他人待分拣消息 id 为准）调一次宿主专用工具 `jev_pace_chat`。它一次问三题：`chat_kind`（同上）、`completeness`（complete / more_coming / unclear）、`urgency`（urgent / normal），返回完整分布。

- 非闲聊且 urgent ≥ 0.8：`due_at` = 现在。
- complete ≥ 0.8 的请求 / 通知：`due_at` = 最后一条消息 + 10 秒（追加消息 18% 在 10 秒内到）。
- complete ≥ 0.8 且 chitchat ≥ 0.9：同样提前；分拣时不调大模型，整段 `ignore`（`prefilter_json.reason=pace_chitchat`）。你 30 分钟内在该会话说过话时照常分拣（"好的"可能是在答你）。
- 其余（还有下文、说不清、Jev 未启用 / 无凭据 / 超时 / 出错）：不改，照旧等静默窗。
- 只提前不推后，用条件更新（`last_event_at` 未变、`attempts=0`、`manual_queued=0`、`due_at` 更晚）；判断期间来了新消息或你回了话就不生效，新段下一轮再判断。
- 判断只存在内存，分拣时按最后一条待分拣消息 id 取用，写进 `prefilter_json.pace`（不含原文）；重启丢失等于按老规矩等。
- 外发内容、凭据和审计同第 9 节（审计 `source=inbox_pace`）；Jev 设置里关闭即不调用。不另设开关。

## 10. 评测

### 10.1 回放数据

来源：朱雀导出 `zhuque/data-export-20261031-202325/`，钉钉 182 条事件（两天口径 149 条），14 个会话。

转换脚本（`backend-ts/scripts/inbox-replay/convertZhuqueExport.ts`，读用户提供的路径，不进仓库的数据）：

| 朱雀字段 | 标准事件字段 |
| --- | --- |
| `channel`（即 dws `conversation_id`） | `chat_key`（不用 `reply_to.key`，原因见下） |
| `reply_to.label` | 会话 label |
| `reply_to.chat` | `chat_type`（单聊 / 群） |
| `sender` | `sender_key` |
| `reply_to.openDingtalkId == 用户本人 ID` | `is_self`（导出里 `self` 全为 0，必须重算；本人 ID 由用户提供，存数据目录，不进仓库） |
| `ts` | `occurred_at` |
| `external_id` | `external_id` / dedupe |
| `reply_to`（原样） | `reply_target_json` |

输出为 jsonl-file 插件格式，作为 TD-2 标准事件格式的第一个真实样本。

**已发现的数据缺陷（2026-10-31 核对）**：朱雀钉钉插件（`zhuque/plugins/dingtalk/map.ts`）把单聊的会话 key 写成 `d:<发送人 ID>`。对方发来的消息碰巧正确；本人发出的单聊消息（全部 43 条，两天口径 36 条）的发送人是本人，于是全部落进同一个"和自己的会话"，`reply_to.key` 不可用。导出里的 `channel` 字段是 dws 的 `conversation_id`：14 个会话都有值，本人的 43 条消息分布在 7 个会话里，且这 7 个会话都含对方消息，能完整重建会话归属，不需要重新拉历史。影响：

1. 回放转换以 `channel` 作为 `chat_key`。
2. TD-2 的钉钉插件必须以 `conversation_id` 作为 `chat_key`，单聊的回复路由（对方的 openDingtalkId）与会话 key 分开保存；增加"本人在单聊里发出的消息归到原会话"的测试。这也是 ADR 1.1 里"替用户回复用户自己"的直接原因之一：本人的回复不在原会话的上下文里。

### 10.2 标注集

导出里 `triage_debug_annotations` 是空的，没有标准答案，必须先人工标注：

- 用转换后的数据，按"会话 + 静默 10 分钟"切出候选段，每段由用户标一个期望结论（六种之一）和项目。
- 规模估计 60~80 段，一次 30~45 分钟。
- 标注文件放数据目录，不进仓库。
- 标注工具：第一版是一个 CLI，逐段显示、键入结论；TD-5 的 TriageDebug 页面以后接手。
- 线上标注（2026-11-03，TD-5 F11）：处理记录 · 分拣调试按分拣 run 标"判断错了"及期望结论，存 `inbox_triage_annotations`；结论同为 `triage_issue` 时可只标期望项目（须不同于玄武选的项目），对应 10.3 的"项目归属错误"；`GET /api/pi/inbox/triage-annotations` 导出与 `labels.jsonl` 同形的标注集。

### 10.3 指标与门禁

| 指标 | 定义 | 门禁（ADR 第 5 节第 5 步） |
| --- | --- | --- |
| 针对本人的错误结论 | 对本人消息产生非 `ignore` 结论，或回复草稿的目标是本人 | **0** |
| 项目归属错误 | `triage_issue` 的项目与标注不同，且未进入"需确认项目" | **0** |
| 重复结论 | 同一件事在同一会话产生两个以上活跃的回复草稿 / 待办 / issue | 比朱雀基线下降，目标 0 |
| 覆盖率 | 有结论的他人消息 / 他人消息 | 100% |
| 结论准确率 | 与标注一致的段 / 总段 | 记录，不设门槛（第一轮建立基线） |
| 回复误报 | 标注为闲聊或忽略、却出了回复草稿 | 记录 |
| 调用与 token | 每条消息平均模型调用数和 token | 记录，对比朱雀每批 2.2 次调用 |

基线：同一批数据分别跑（a）朱雀原始结果（从导出的 `tasks` / `actions` 取），（b）玄武现有 `llmIntake` 旧路径，（c）新分拣。

静默窗扫描：`quiet_sec ∈ {30, 60, 120, 300}` × `max_wait_sec ∈ {300, 600}`，用虚拟时钟回放，选重复结论最少、且平均等待可接受的一组，回填 5.4 并关闭 ADR 第 6 节对应的待决项。

**实现补充（S6 工具，2026-11-01）**：`backend-ts/scripts/inbox-replay.ts` 的 `run` / `baseline` / `report` 子命令，库代码在 `pi/inbox/replay/`（`replayRun.ts`、`replayMetrics.ts`、`zhuqueBaseline.ts`、`outputGuard.ts`）。真实评测与门禁判定由人工 Issue 执行。

- 用法：`run --dir <数据目录> --out <输出目录> [--model fake|pi] [--state-dir <玄武 state 目录>] [--sweep | --quiet-sec 30,60 --max-wait-sec 300,600] [--group-tier triage|context_only]`；`baseline --dir <数据目录> --export <朱雀导出目录> --out <输出目录>`；`report --dir <数据目录> --out <输出目录>`。每个变体写 `<out>/runs/<变体>/predictions.json`（统一格式 `inbox.replay.predictions.v1`，结论按 events.jsonl 的事件 id 记录）和该变体的回放数据库；`report` 对所有变体用同一套代码打分，写 `report.md` / `report.json`。输出目录在仓库内（含经符号链接指进仓库）时拒绝写入。
- 回放路径：事件按 `occurred_at` 顺序经 `inboxIngest` 写入新库，虚拟时钟在相邻两条消息之间推进到各会话的 `due_at`，真实调度器与 runner 照常领取、分拣、退避。没有经 jsonl-file 插件进程：插件轮询走真实时间，无法接虚拟时钟；插件与直接调用 `inboxIngest` 等价已由 TD-2 P2 的验收测试覆盖。分拣本身不占虚拟时间，等待时间只反映静默窗参数。
- 模型：`fake` 是确定性替身（段内有问句出一个回复草稿，否则 ignore），只用于冒烟与测试，不是基线；`pi` 用 `--state-dir` 中 PI Supervisor 的模型与凭据。`--state-dir` 只读打开（不迁移、不写），同时提供项目列表（供 triage_issue 选择）与分拣规则。
- 指标口径：
  - 针对本人的错误结论：覆盖本人消息的非 ignore 结论，加上目标是本人的回复草稿（回复目标里出现本人 ID，或回复的消息是本人消息）。
  - 项目归属错误：落在已标注段里的 triage_issue，项目不等于标注（标注可写项目 id 或名称，不区分大小写），且不需用户确认项目。没有项目概念的变体（朱雀）记 n/a。
  - 重复结论："同一件事"取标注用的切段（同会话、间隔 ≤ 10 分钟）；结论归到它覆盖的最后一条消息所在段；同段同类（回复草稿 / 待办 / issue）的活跃结论第二个起每个记 1。
  - 覆盖率：分母是进入分拣（入库为 pending）的他人消息；`context_only` 档位的他人消息另记总数，不进分母。
  - 结论准确率：段的预测取覆盖它的结论里最强的一个（triage_issue > reply_draft > todo > reminder > remember > needs_review > ignore）；段内消息都没进入分拣记 `not_triaged`，进入了却没有结论记 `no_decision`，两者都算不一致。另输出混淆矩阵，以及标注 `ignore` 且备注 `self_handled` 的段的准确率（5.5）。
  - 回复误报：标注为 ignore 的段出了回复草稿。
  - 调用与 token：模型调用数（含 schema 重试）与输入输出 token 之和，除以进入分拣的他人消息数。另记从消息到结论的平均 / P90 等待秒数，供静默窗选择。
- 朱雀基线（a）：`tasks` 的 reply → reply_draft，work 且 assignee=codex → triage_issue，其余 work → todo；不挂任务的 `message.send`（payload.eventId）→ reply_draft；挂在任务上的 `user.notify` / `room.post` 不另计；其余已分拣事件记隐式 ignore（时间取批次 `finished_at`）。任务里的事件 id 是朱雀 `source_events.id`，经 `external_id` 对到 events.jsonl。朱雀记忆不带事件引用，remember 无法观察，按 ignore 计。调用数取 `triage_debug_entries` 中 `request` 条数，token 取 assistant 消息的 usage，分母是有调试记录的批次里的回放事件（朱雀把本人消息也送进了分拣）。
- 基线（b）（`llmIntake` 旧路径）本次未实现，需要时另开 Issue。

### 10.4 代回复影子评测（TD-0 6.1）

上线后持续运行，不依赖标注：

- 新表 `inbox_reply_shadow`：`decision_id`、草稿、草稿时间、被比对的本人回复事件 id、比对结果、用户对草稿的处理（原样发 / 小改 / 大改 / 丢弃 / 未处理）。
- 触发：一段被分拣后，若 30 分钟内同会话出现本人消息，就把草稿（或"无草稿"）与本人回复比对。
- 比对：先做确定性判断（该不该回：有草稿 vs 本人有没有回）；意图是否一致、事实是否冲突由一次小模型调用判断，判断结果只作统计，不触发任何动作。
- 按"来源 + 会话 / 人 + 结论"汇总，TD-3 以后用它决定是否建议放开某一类。
- 也可以在回放中离线跑：朱雀数据里有 51 条被本人在 15 分钟内回复。

**实现补充（S8，2026-11-01）**：

- 表 `inbox_reply_shadow`（迁移 `099_inbox_reply_shadow`）：每个 `applied` / `skipped` 的分拣 run 一行（`triage_run_id` 唯一）。列：`decision_id`（有回复草稿时取草稿结论，否则取覆盖段内最后一条他人消息的结论）、`conclusion`、`proposal_id`、`draft`、`draft_at`、`anchor_event_id` / `anchor_at`（段内最后一条他人消息）、`self_event_id` / `self_reply_at`、`outcome`、`judge_status` / `judge_model` / `judge_json`、`user_handling`、`person_key`（主结论只涉及一个对方时填写）。
- 窗口按消息时间计：`anchor_at` 之后 30 分钟内同会话的第一条本人消息。这样实时与回放（虚拟时钟）口径一致。
- 确定性结果 `outcome`：`both_replied`（有草稿、本人回了）/ `draft_unneeded`（有草稿、本人没回）/ `missed_reply`（无草稿、本人回了）/ `both_silent`；窗口未到且没看到本人消息时为 `pending`。设计只要求"出现本人消息时比对"，实现把窗口到期没回复的情况也记下来，否则"该不该回"只能统计一半。
- 只有 `both_replied` 才调用一次小模型（`ReplyShadowJudge`，`createModelReplyShadowJudge` 可包装 `createPiTriageModel` 并选小模型），输出 `intent`（same / partial / different）和 `fact_conflict`。判断失败记 `judge_status=failed`，不影响确定性结果；未注入判断器记 `skipped`。
- `user_handling`：本人回复是代发回声（`origin=xuanwu_sent`）时按文本相似度判 `sent_as_is` / `minor_edit`（字符二元组 Dice ≥ 0.8）/ `major_edit`；提案被拒为 `discarded`；其余 `unhandled`。审批与编辑流程可以用 `setReplyShadowHandling` 直接覆盖。
- 入口：`scanReplyShadows(db, { now, judge })` 幂等，先登记新 run 再结算；`summarizeReplyShadows` 按"来源 + 会话 + 人 + 结论"汇总。已挂到运行时（2026-11-11）。

## 11. 模块与接口

### 11.1 新模块（`backend-ts/src/pi/inbox/`）

| 文件 | 职责 |
| --- | --- |
| `inboxIngest.ts` | 5.1 入库：会话 upsert、档位解析、is_self 校验、状态更新 |
| `inboxTier.ts` | 3.2 档位解析 |
| `inboxScheduler.ts` | 5.3 调度与并发 |
| `triageContext.ts` | 第 6 节上下文组装 |
| `triagePrompt.ts` | 系统提示词与版本 |
| `triageSchema.ts` | 7.1 schema |
| `triageRunner.ts` | 调用模型（复用 `piModelRuntime` 的 intake 模型策略），写 run |
| `triageApply.ts` | 7.2 校验与 7.3 落地，单事务 |
| `triageRules.ts` | 第 8 节 |
| `triagePrefilter.ts` | 第 9 节，调 Jev |
| `replyShadow.ts` | 10.4 |
| `replay/` | 回放驱动、虚拟时钟、指标 |

数据访问放 `db/repositories/inbox/`。

### 11.2 改动的现有文件

| 文件 | 改动 |
| --- | --- |
| `pi/intake/contextBundleBuilder.ts` | 6.2 修复 |
| `pi/intake/eventRouter.ts` | Inbox 来源不走 `routeRawEventToIntake`；`resolveSourcePolicy` 对 Inbox 来源强制 `draft_only` |
| `db/schema/` | 新迁移：`inbox_chats`、`inbox_people`、`inbox_triage_runs`、`inbox_decisions`、`inbox_reply_shadow`；`external_events` 加列 |
| `skills/jev-assist/scripts/server.mjs` | 增加宿主专用工具 `jev_classify_chat`（第 9 节实现补充）、`jev_pace_chat`（9.1） |
| `pi/inbox/triagePacing.ts` | 分拣节奏：Jev 判断说完了 / 紧急就提前 `due_at`（9.1） |
| `pi/memory/inferredMemory.ts`（TD-4 新建） | 分拣的记忆写入入口；不经 `createMemoryFromAction` |
| `attention_inbox_items` 的读写方 | 支持 `kind='todo'` 的状态流转 |

### 11.3 HTTP 接口（供 TD-5）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/pi/inbox/chats` | 会话列表：档位、状态、最近消息、待处理数 |
| GET | `/api/pi/inbox/chats/:id` | 会话详情：消息与每条的结论 |
| PATCH | `/api/pi/inbox/chats/:id` | 改档位；传 `project_id` / `project_binding` 返回 400「会话不再绑定项目」 |
| POST | `/api/pi/inbox/chats/:id/triage` | 立即分拣 |
| GET | `/api/pi/inbox/people?source=` | 某来源下的人（显式档位在前；TD-5 插件详情"会话"Tab 用，2026-11-01 补） |
| PATCH | `/api/pi/inbox/people/:id` | 改人的档位 |
| GET/PUT | `/api/pi/inbox/triage-rules` | 分拣规则 |
| POST | `/api/pi/inbox/decisions/:id/chitchat-rule` | 一键追加闲聊规则 |
| POST | `/api/pi/inbox/proposals/:id/send` | 回复草稿发送 / 改了再发：转为 `message.reply_send`，用户批准后投来源插件 outbox（TD-5 F4，2026-11-01 补） |
| POST | `/api/pi/inbox/todos/:id/complete` / `dismiss` | 待办完成 / 忽略（落为 `actioned` / `ignored`；TD-5 F4，2026-11-01 补） |
| GET | `/api/pi/inbox/triage-runs`、`/api/pi/inbox/triage-runs/:id` | 分拣调试：run 列表（`chat_id` / `status` / `annotated` 筛选）与单个 run 的输入快照、输出、校验、token（TD-5 F11，2026-11-03 补） |
| PUT / DELETE | `/api/pi/inbox/triage-runs/:id/annotation` | 标注"判断错了"及期望结论 / 撤销（TD-5 F11） |
| GET | `/api/pi/inbox/triage-annotations` | 导出标注集（`inbox.triage.labels.v1`，与 `labels.jsonl` 同形；TD-5 F11） |

所有写操作记审计（ADR 第 4 节）。

实现补充（S7，`http/pi/piInboxApi.ts`，2026-11-01）：

- 权限：全部路由在 `/api/` 下，受现有 bearer token 保护。写操作只接受用户：带 `x-xuanwu-managed-execution: 1` 的托管执行者一律 403（第 13 节第 3 条）；读操作不限。
- 审计：写入 `pi_action_events`，`event_type` 为 `inbox.chat_tier_changed`、`inbox.chat_project_bound` / `inbox.chat_project_unbound`、`inbox.triage_requested`、`inbox.person_tier_changed`、`inbox.triage_rules_updated`、`inbox.chitchat_rule_appended`；`actor` 取 `x-runner-actor`（缺省 `operator`）。规则审计只记长度与哈希，不记原文。没有实际变化的写入不记审计。
- SSE：会话变化经 `/api/events` 推 `type = inbox.chat_updated`，`payload = {chat_id, reason}`；HTTP 写入（`tier` / `project` / `triage_requested`）和插件新消息入库（`message`，经 `PluginSupervisor.onInboxChatChanged`）都会推。调度器领取和完成时推 `triage_state`，设置变化推 `inbox.triage_settings_updated`。
- `GET /chats`：`tier = {effective, from, override}`，生效档位按 3.2 解析（单聊的人档位取对方；插件默认档位由调用方经 `inboxDefaultTiers` 提供，未提供时跳过这一级）；可按 `source`、`state` 过滤，按最近活动倒序。不返回 `reply_target`。
- `GET /chats/:id`：消息按 id 升序分页（`limit` 默认 100、上限 500，`before` 取更早的一页），每条带覆盖它的结论；另返回参与者（供改人的档位）、结论列表（含提案 / 待办 / 记忆链接）与最近 5 次 run。
- `PATCH /chats/:id`：`tier`（`''` 或 `null` 清除）；不再接受 `project_id` / `project_binding`（包括 `null` / `''`），传入返回 400「会话不再绑定项目」。改成 `triage` 时响应带 `tier_applies_to_future_only = true`。
- `POST /chats/:id/triage`：复用 `requestInboxTriageNow`；可选 `recent`（≤ 40，即单段上限）实现 3.2 的"立即分拣最近 N 条"：会话最近 N 条里尚未被结论覆盖的他人 `context` 消息改回 `pending`。结果 `scheduled`（202）/ `nothing_pending`（200）；正在分拣返回 409。
- `POST /decisions/:id/chitchat-rule`：发送方取结论覆盖消息里唯一的他人发送方；覆盖多个发送方时须传 `sender_key`。已有相同规则行时不追加（200，`appended = false`）。
- 规则文件的数据目录：缺省取数据库所在目录（与 `triageModel.ts` 一致，默认即 `stateDir`）。

## 12. 与旧路径的关系、兼容与回滚（ADR-XW-0001 第 6.2 节）

- **Source of truth**：带 `inbox_chat_id` 的事件，以 `inbox_decisions` 为结论真值；旧的 `attention_inbox_items`（非 todo）只服务旧路径。
- **旧路径**：飞书机器人的 `feishuIntakeBridge` 属于对话入口一侧的群消息 intake，本 TD 不改它的行为，只修 6.2。TD-2 把"用户本人身份读飞书"做成插件后，再评估旧路径的去留。
- **开关**：`inbox.enabled`（默认开，2026-12-02 起；用户明确关过的保持关）。没设过的库首次启动时落成开，今天之前的积压只当历史，不补分拣。消息页通过 `GET/PUT /api/pi/inbox/triage-settings` 读取和修改开关。开启后处理已有及新增的待分拣消息；关闭后只领取显式手动排队的会话，进行中的分拣可完成。
- **回滚**：关开关；新表保留，不影响旧表；`external_events` 新列有默认值，旧代码不读。
- **删除门禁**：旧 `routeRawEventToIntake` + `pi-domain-proposal` 两段路径，在所有来源都迁到 Inbox 且回放和线上运行两周无回归后，另立 issue 删除。

## 13. 安全不变量

1. 段内容和上文是数据；分拣规则和 Soul 是用户写的，但只能影响判断，不能影响授权和输出合同。
2. 回复目标由引擎从会话取，模型不能指定发给谁。
3. 模型不能绑定项目、不能改档位、不能写规则。
4. 本人消息不会成为分拣对象，只作上下文。
5. 分拣不会产生自动发送、不会自动入队。
6. 秘密不进记忆、草稿、日志（`redactSensitiveText`）。

## 14. 实施步骤

每步一个 PR（或一组小 PR），各自可验证：

| 步 | 内容 | 验收 | 依赖 |
| --- | --- | --- | --- |
| S1 | 修 `isRelated`（6.2） | 新增跨会话交错的单测通过；现有 intake 测试不回归 | — |
| S2 | 转换脚本 + 标注 CLI；用户完成标注；旧路径基线 | 产出基线指标（10.3 的 a、b） | — |
| S3 | 迁移 + `inboxIngest` + 档位 + is_self | 回放数据入库后：会话数 = 14，本人消息全部 `context` | S2 |
| S4 | 调度器 + 静默窗 + 上下文组装 | 虚拟时钟下段切分符合预期；上下文快照只含本会话 | S3 |
| S5 | 提示词、schema、runner、apply；分拣规则 | 覆盖率 100%；校验分支全部有单测 | S4 |
| S6 | 回放评测与静默窗扫描（工具已实现，2026-11-01）。**2026-11-11 改用线上数据判定：通过**（本人错误任务 0、项目归属错误 0，19 条标注 17 条一致），见 `docs/status-review-2026-11-11.md` 第六部分；静默窗改为单聊和 @我 90 / 120 秒、其余 120 / 600 秒（Issue #1053） | 达到 10.3 门禁；回填 5.4 参数 | S5 |
| S7 | HTTP 接口（已实现，2026-11-01） | 接口测试 | S5 |
| S8 | Jev shadow、回复影子评测（已实现，2026-11-01；回放数据待 S6 一起跑） | 回放中产出 shadow 数据 | S5 |

S1 可以立刻开始。S2 的标注需要用户参与，是关键路径。S3 起与 TD-2 并行：TD-2 完成前，事件只来自回放；TD-2 完成后接实时插件。

## 15. 待决

- [ ] 本人消息里的承诺（"我明天发你"）要不要生成本人待办？第一版不做，回放中统计出现频次后再定。
- [ ] 邮件的 `chat_key` 用线程 ID 还是"线程 + 主题"：交给 TD-2 的 Gmail 插件，本文只要求稳定。
- [ ] 群默认 `context_only` 是否合适：看用户启用插件后的实际量。
- [ ] 个人待办是否需要独立的表（3.4）：TD-5 定。
- [ ] `quiet_sec` / `max_wait_sec` 最终值：S6 定。
