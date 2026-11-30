# TD-6：联系我、用户作息、值守与早晚报

- 状态：Draft（C1–C5 已实现，见 9.1）
- 日期：2026-10-31
- 上游：ADR-XW-0098 第 2.3、2.6 节；TD-0 第 1 节 D3、D4，第 5.4、5.5 节；TD-3 第 5.1 节第 4 行
- 参考：朱雀 `src/contact.ts`、`src/schedule.ts`、`src/brief.ts`

## 1. 目标与范围

**目标**：

1. **联系我**：玄武有一个固定的、用户指定的渠道主动找用户：汇总等用户决定的事、转达 Pi 要用户拍板的话、发简报；用户在这个渠道里能用一句话批准或驳回，也能直接跟 Pi 说话。
2. **用户作息**：上班 / 下班是用户级的设置，切换整个 Inbox 与通知的行为。
3. **值守**：下班后照常收消息、分拣，但不打扰用户（紧急除外），攒到早报。
4. **早晚报**：引擎取事实、Pi 只负责写成几段话；没有模型时直接发事实清单。

**不在本文**：通知管线本身（沿用 `unifiedNotificationPipeline`）；项目生命周期通知的路由（不变）；提醒到期触达（沿用 `reminder.create` → automation，到期由提醒执行器写 Attention 并推送到用户配置的 `notify_route`，见 ADR 2.6 实现补充；本文只规定它在值守时的行为）。

## 2. 现状（已核）

| 能力 | 玄武现状 | 差距 |
| --- | --- | --- |
| 用户在 IM 里跟 Pi 说话 | 飞书机器人、Telegram 是原生 channel（对话入口），`feishuAgentBridge` / `telegramAgentBridge` 把用户消息交给 Pi 会话 | 已有，复用 |
| IM 里审批 | 飞书卡片按钮（`feishuPiActionCards`）、Telegram 回调按钮（`telegramCallbackCodec`），经 `imApprovalResolve` 校验回调令牌 | 没有文本指令（"批准 12"）；按钮在钉钉等渠道不可用 |
| 主动发消息 | 一切外发都是 notification intent → `routeNotification` → 通知 Agent（LLM 决定发不发、改写措辞）→ outbox | 没有固定的"联系我"目标：目标靠 issue / 会话 / 项目的外部链接反推，找不到时退回渠道的 `defaultChatId` |
| 汇总 | intent 的 `aggregate` 决策 + `flush_after_at`；`digestFlushScheduler` | 机制可复用 |
| 作息 | `project_pi_policies.working_hours_json` / `quiet_hours_json`，按项目 | 没有用户级作息 |
| 日报 | `notifications/dailyDigest.ts`（按项目汇总通知，默认 09:00）；`guardianOperationsDailyReport.ts`（运维日报） | 没有面向用户的、含 Inbox 的简报 |
| 每日外发上限 | 未找到 | 需要新增（仅联系我渠道） |
| Pi 主动找你 | 只有 issue 级的 `piNeedsUserAction` 升级 | 没有通用的"找你"动作 |

## 3. 联系我

### 3.1 渠道

联系我渠道由用户在设置里指定一个，两种形态：

| 形态 | 例子 | 往外 | 往里（用户的话） |
| --- | --- | --- | --- |
| **A. 原生 channel**（推荐） | 飞书机器人单聊、Telegram | 走现有 channel 投递 | 已经是对话入口：文本交给 Pi，按钮走现有回调，**新增文本指令**（3.4） |
| **B. 来源插件的一个指定会话** | 钉钉里一个只有用户本人的群 | 经插件 `send` | 只认该会话里 `is_self=true` 的消息为指令；其他会话里用户说的话一律不算 |

形态 B 让一个来源插件的某个会话变成对话入口，与 ADR 2.3"对话入口与 Inbox 分离"有张力。约束：

- 必须由用户在设置里显式指定该会话（`contact.plugin_chat_key`），且该会话的 Inbox 档位强制为 `excluded`（不入 Inbox，不分拣）。
- 只接受 `is_self=true` 且宿主校验过本人 ID 的消息；对方（如果有）的消息丢弃。
- 外发消息带前缀 `【玄武】`，并用 `send` 回执的 `provider_message_ref` 标记回声，回声不当指令。
- 这条路径的指令能力与形态 A 完全相同，不多不少。

选哪种由用户决定（第 10 节待决）。两种都实现，形态 A 先做。

### 3.2 发什么

| 类型 | 触发 | 内容 | 值守时 |
| --- | --- | --- | --- |
| 待决汇总 | 有新的待用户决定的动作（含 Inbox 提案、回复草稿）后防抖 30 秒 | 编号列表 + 指令提示 | 攒着，进早报 |
| Pi 找你 | Pi 调用新工具 `notify_user`（3.3） | Pi 的原话 | 非紧急攒着；紧急照发 |
| 早报 / 晚报 | 第 5 节 | 简报正文 | 早报本身就是值守结束的出口 |
| 提醒到期 | `reminder.create` 的 automation | 提醒内容 | 照发（用户自己设的时间） |
| 现有生命周期通知 | 不变 | 不变 | 按现有项目静默时段 |

### 3.3 `notify_user` 工具

- 对话会话、分拣之外的 Pi 会话（如 supervisor）可用；**分拣不可用**（分拣只产生结论，不直接找人）。
- 参数：`text`（≤ 1000 字）、`urgent`（布尔）、`related`（可选：issue id、action id）。
- 生成一个 notification intent，`kind = pi_user_notice`，`requires_user = 1`，路由固定到联系我渠道。
- 不需要授权（与朱雀一致：找用户本身不是外部写操作）；受每日上限约束。
- `urgent` 由 Pi 判断，但同一会话每天最多 3 次紧急，超出降为非紧急。

### 3.4 文本指令

只在联系我渠道、只对已认证的用户本人生效：

```
批准 12 | 同意 12 | 通过 12 | 可以 12 | ok 12
驳回 12 | 拒绝 12 | 不行 12 | 不要 12
批准 12 以后自动 | 批准 12 以后同类自动
```

- 解析沿用朱雀 `parseCommand` 的正则，**整条消息必须完全匹配**，否则当普通对话交给 Pi。
- 编号是短号，不是动作 id：新表 `pi_contact_refs` 把短号映射到动作，短号 7 天有效，过期或已处理时回复"#12 已失效 / 已处理"。
- "以后自动"走 TD-3 的 `approve_always`，范围默认会话级；动作类型被锁定为"问"（如 `message.reply_send`）时回复"这类动作暂不支持自动"，只做本次批准。
- 指令执行结果用一句话回执（"已批准 #12：……"）。
- 每条指令记审计，`actor = contact:<渠道>`。

### 3.5 外发规则

- 待决汇总、简报、Pi 找你这三类**不经过通知 Agent 改写**：内容里的编号和指令格式必须原样送达。实现上给 intent 加 `delivery_mode = verbatim`，`agentCommunicationGateway` 对这类 intent 直接放行（等同现有的"显式订阅投递不能被压掉"，再加"不改写"）。
- 每日上限：联系我渠道每天 100 条（按用户时区自然日），超出后攒到下一份简报，并在第 100 条时附一句"今天先不发了"。
- 内容经 `redactSensitiveText`。

## 4. 用户作息与值守

### 4.1 设置

```jsonc
{
  "timezone": "Asia/Shanghai",
  "workdays": [1, 2, 3, 4, 5],
  "work_start": "09:00",
  "work_end": "19:00",
  "morning_brief": "08:45",      // null 表示不发
  "evening_brief": "19:15",
  "off_duty": {
    "hold_notices": true,         // 下班攒着，紧急除外
    "hold_pending_digest": true
  }
}
```

存设置表（`pi_settings` 或现有用户级设置，实现时以现有存储为准），在设置页编辑。

### 4.2 与项目静默时段的关系

- 用户作息只作用于**联系我渠道**的投递。
- 项目生命周期通知仍按项目的 `quiet_hours_json`；若这些通知也被路由到联系我渠道，两者取并集（任一处于安静时段就聚合）。
- 实现：`quietResumeAt` 增加用户作息作为一个来源，返回两者中更晚的恢复时间。

### 4.3 值守时的行为

| 行为 | 上班 | 下班（值守） |
| --- | --- | --- |
| 插件收消息、分拣 | 照常 | 照常 |
| 待决汇总 | 发 | 攒着（intent 决策为 `aggregate`，`flush_after_at` = 下一个上班开始时间） |
| Pi 找你 | 发 | 非紧急攒着，紧急照发 |
| 自动执行（TD-3 已放开的类别） | 照常 | 照常；TD-3 判定第 4 行的"下班改为问"列表第一版为空（代回复本来就锁定为问） |
| 提醒到期 | 发 | 发 |
| 卡住的工程任务巡查 | 现有 guardian / supervisor | 不变，不新增巡查 |

下班转上班时：如果当天早报已经发出，攒着的内容视为已告知，不再补发；否则发一条"下班期间攒下的"汇总。

## 5. 早晚报

### 5.1 事实

由新模块 `pi/briefs/briefFacts.ts` 从数据库确定性地取，时间窗为上一份简报到现在（首份为过去 24 小时）：

| 块 | 来源 |
| --- | --- |
| 等你决定 | 待处理的 `pi_actions`（含 Inbox 提案），带短号 |
| Pi 找过你 | 攒着的 `pi_user_notice` intent |
| 自动做了 | TD-3 放行的动作（`decision_reason = rule_auto`） |
| 没做成 | 失败的动作、结果未知的发送 |
| Inbox | 新消息数、各结论数量、今天到期的待办与提醒、失败的会话 |
| 工程 | 完成的 issue、卡住的 issue（复用 `reportIssueSummary`、guardian 的数据） |
| 健康 | 不健康的插件、断档 |
| 记忆 | 待确认的推断记忆数（TD-4） |

### 5.2 生成

- Pi 写正文：独立的无工具会话，`promptProfile = brief`，输入是事实清单（包在数据块里，外部来的标题和内容中和标签），要求几段人话、适合手机阅读、不编造事实清单里没有的内容。
- 没有模型或生成失败：直接发事实清单（`formatFacts`）。
- 存 `pi_briefs`：`kind`（morning / evening / manual）、事实 JSON、正文、生成方式（model / facts_only）、投递结果。
- 仪表盘展示最近一份，可手动生成（`manual`，不改变"已告知"状态以外的任何东西）。

### 5.3 排期

- 只在工作日发；到点后 3 小时内没发出就不补发（关机一夜后不应收到昨晚的晚报）。
- 调度复用现有 cron 层（`schedule/cronSchedule.ts`），每分钟检查一次。
- 早报发出后：攒着的 Pi 找你和待决事项标为已告知。

### 5.4 与现有日报的关系

- `dailyDigest`（项目通知日报）和 guardian 运维日报继续存在。
- 设置项 `briefs.replace_daily_digest`（默认开）：简报启用时，项目通知日报不再发到联系我渠道，避免一早收到两份。
- 合并或删除现有日报另立 issue，按 ADR-XW-0001 第 6.2 节处理。

## 6. 数据模型

```sql
create table if not exists pi_contact_refs (
  short_no integer not null,
  action_id text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at text not null,
  primary key (short_no)
);

create table if not exists pi_briefs (
  id integer primary key autoincrement,
  kind text not null,              -- morning | evening | manual
  window_start text not null,
  window_end text not null,
  facts_json text not null,
  body text not null,
  generated_by text not null,      -- model | facts_only
  delivery_status text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
```

短号循环使用 1~999，分配时跳过 7 天内仍有效的号。

`pi_notification_intents` 新增：`kind = pi_user_notice`、`pending_digest`、`brief`；payload 新增 `delivery_mode`、`urgent`。不加列。

## 7. 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET/PUT | `/api/pi/contact/settings` | 联系我渠道、每日上限 |
| POST | `/api/pi/contact/test` | 发一条测试消息 |
| GET/PUT | `/api/pi/schedule` | 用户作息 |
| GET | `/api/pi/briefs` | 简报列表 |
| POST | `/api/pi/briefs` | 手动生成 |

## 8. 安全不变量

1. 文本指令只在联系我渠道、只对已认证的用户本人生效；其他会话里的同样文字只是数据。
2. 形态 B 的指定会话不进 Inbox。
3. 回声不当指令。
4. 简报的事实由引擎取，Pi 不能调用工具，不能声称事实清单之外的事。
5. `notify_user` 不能被分拣调用，因此第三方消息不能直接触发"找你"。

## 9. 实施步骤

| 步 | 内容 | 验收 | 依赖 |
| --- | --- | --- | --- |
| C1 | 用户作息设置与 `quietResumeAt` 扩展 | 作息边界的单测（跨午夜、非工作日） | — |
| C2 | 联系我设置（形态 A）、`delivery_mode=verbatim`、每日上限 | 汇总原样送达；超限进简报 | C1 |
| C3 | 待决汇总与短号、文本指令 | 指令解析与失效分支的测试；"以后自动"接 TD-3 | C2、TD-3 A3 |
| C4 | `notify_user` 工具 | 分拣不可用的测试；紧急降级 | C2 |
| C5 | 早晚报：事实、生成、无模型降级、排期、仪表盘 | 3 小时不补发；无模型时发事实清单 | C1、TD-1 S5 |
| C6 | 形态 B（钉钉指定会话） | 只认本人消息；回声过滤；该会话不进 Inbox | C3、TD-2 P4 |

## 9.1 C1–C5 实现说明（与上文的细化或偏离，2026-11-01）

代码：`db/schema/103_pi_contact_briefs.ts`、`pi/contact/*`（作息、联系我设置、短号、待决事项、投递、待决汇总、`notify_user`、调度）、`pi/briefs/*`、`http/pi/piContactCommands.ts`、`http/pi/piContactApi.ts`；接入点：`unifiedNotificationPipeline.*`（`quietResumeAt`）、`agentCommunicationGateway.dispatch.ts`（verbatim 放行）、`dailyDigest.ts`、`guardianMissedIntentQueries.ts`、飞书 / Telegram 对话桥、`runner/piAutoManageScheduler.cycles.ts`。

- **存储**：用户作息存 `app_preferences` 的 `pi.user_schedule`，联系我设置存 `pi.contact.settings`（4.1 "以现有存储为准"）。`briefs.replace_daily_digest` 放在作息设置的 `briefs` 对象里。工作日用 0=周日 … 6=周六；`work_end` 早于 `work_start` 表示跨午夜的班，班次属于开始那天。
- **联系我设置**：`channel`（`feishu` / `telegram`，空表示未设置）、`chat_id`、`user_id`、`daily_limit`（默认 100）、`urgent_per_day`（默认 3）、`notify_pending`。设置渠道时 `chat_id` 与 `user_id` 都必填：文本指令要求"联系我会话 + 发送者是 `user_id`"同时成立（第 8 节第 1 条），飞书同时比对 open_id 与 user_id。
- **quietResumeAt（4.2）**：新增 `contactRoute` 选项，路由指向联系我会话时把用户作息作为第二个来源，返回两者中更晚的恢复时间；`routeOne` 按路由自动判断。
- **verbatim（3.5）**：联系我内容不走 `routeNotification`（它会套用显示名前缀），由 `sendContactMessage` 直接写 intent（payload `delivery_mode = verbatim`、`content`、`urgent`）并原样写 outbox；网关遇到 `agent_pending` 的 verbatim intent 也不调用通知 Agent，直接原样投递。intent kind：`pending_digest`、`pi_user_notice`、`brief`，另加测试消息 `contact_test`。
- **每日上限**：按用户时区自然日统计已发出的 verbatim intent；第 `daily_limit` 条末尾附"（今天先不发了，后面的事攒到下一份简报。）"，之后的 intent 记 `aggregate` + error `daily_cap_reached`，进下一份简报。简报本身不受上限约束（它是出口）。
- **待决事项与短号（3.2、3.4、第 6 节）**：待决 = `pi_action_proposals.status = proposed`（含 Inbox 提案、回复草稿）+ `pi_actions.status = pending`。`pi_contact_refs.action_id` 存与 Attention 决策一致的引用 `proposal:<id>` / `pi_action:<id>`。"给过短号"即视为提过，不另建已告知表。防抖实现为：未编号事项中最新一件出现满 30 秒才发（无状态，按 `created_at`）。分配短号从最近一次分配的号往后循环，跳过 7 天内仍有效的号；同一事项已有有效短号时复用。
- **文本指令**：`驳回 12 以后自动` 没有意义，不认作指令（交给 Pi）。指令执行放在 `http/pi/`（TD-3 约束：改放权规则的函数只能从用户操作的处理器调用），由运行时注入飞书 / Telegram 对话桥；actor 为 `contact:<渠道>`。"以后自动"开放给可放开的 Inbox 动作（TD-3 第 1 节）与有项目的 MCP 工具调用，其余回复"这类动作暂不支持自动，只批准了这一次。"。回执："已批准 #12：…" / "已驳回 #12：…" / "#12 已失效。" / "#12 已处理：…。" / "#12 没办成：…"。
- **notify_user（3.3）**：放在 chat 与 manager_cycle 工具面；分拣本身是一次无工具的模型调用（`triageModel.ts`），另外工具在来源为 triage 时不创建、执行时再校验一次，并有扫描测试保证 `pi/inbox/` 不引用它。紧急的原话前加"紧急："，带 issue 时加"（任务 #N）"。对话工具面因此为 40 个，两处工具数量上限测试从 `< 40` 调为 `≤ 40`。
- **值守（4.3）**：下班攒着的 intent 记 `aggregate`，`flush_after_at` = 下一个上班开始时间。上班后若当天早报已发出，攒着的标为已告知（`suppressed`，error `informed_by_morning_brief`）；否则发一条"下班期间攒下的"汇总（Pi 找过你的原话 + 仍待决的编号事项）。联系我内容不进项目通知日报，也不被 guardian 漏发巡查当作漏发。TD-3 "下班改为问"列表第一版为空，自动执行判定按作息传入 `off_duty`。
- **简报（5.1–5.3）**：事实"工程"块额外给出"攒着的项目通知"条数——路由到联系我会话、因作息聚合的项目通知在 `replace_daily_digest` 开启时不进日报，由简报告知并在简报发出后标为已告知。"健康"块取已启用插件的健康状态与未结束 / 已放弃的断档；"结果未知的发送"取 `sync_outbox.status = unknown`。正文由 `promptProfile = brief` 的无工具会话写（模型按 TD-8 `pi.model_policy` 的 brief 用途），只取公开正文、不用 thinking 兜底；生成失败或返回空时发 `formatFacts`。任何一份简报（含手动）发出后，攒着的内容都标为已告知。
- **排期（5.3）偏离**：没有用 `schedule/cronSchedule.ts` 的 cron 任务（旧 cron 调度在 W3 切换后已不再调用），改为在调度层的 agentic 周期（约 30 秒一次）里按顺序跑：到点的简报 → 上班补发 → 待决汇总。到点后 3 小时内没发出不补发。未设置飞书 / Telegram 时，只要有未撤销、登记了推送 token 的 App 设备且 App 推送 worker 已启动，仍按点生成；两者都没有时不生成。App 简报以 app_delivered 表示已进入 App feed（不表示 FCM 已送达或用户已读），app_brief intent 与简报同事务持久化时段去重。只有这条 App 投递路径的未读简报会登记推送；沿用 appPush 的作息、在线宽限、合并、重试和结果未知不重发逻辑，FCM 仅含通用提示和标识，不含正文。已有联系我渠道时仍走原投递路径。Web 对新状态保留原值兜底；App feed 不读取 delivery_status。
- **前端**：按 TD-5 F10 实现（设置 · 通知与外部连接里的"联系我与作息"、待我处理顶部的简报卡片），见 TD-5 第 10 节 F10 实现说明。
- **未做**：形态 B（C6）按第 10 节推后。提醒到期仍按 ADR 2.6 推送到 `reminders.notify_route`，未改为联系我渠道。

## 10. 待决

- [x] **联系我用哪个渠道**（2026-10-31 定）：用玄武已配置的飞书机器人或 Telegram（形态 A），在设置里选其一。形态 B（钉钉指定会话）第一版不做，C6 推后。
- [ ] 作息默认值沿用朱雀（周一到周五 9:00–19:00，早报 8:45，晚报 19:15）是否合适。
- [ ] 每日 100 条上限、紧急每天 3 次的默认值。

### 2026-11-04 联系目标合并与投递责任修正

按用户明确要求，收敛重复的个人通知配置；下述约定替代上文关于另填本人 ID、短号即已告知及入队即 sent 的描述。

- `pi.contact.settings` 是用户明确选定的主联系目标，不自动从唯一默认值或白名单推导本人。设置页提供已有飞书/TG 默认会话候选，采用后保存；目标可以先配置、审批身份可以为空。原项目映射和来源会话回复继续保留。
- 选定主目标后，个人提醒和版本更新通知采用该目标。尚未选择时保留 `reminders.notify_route` 与原版本通知路由，不自动写入/迁移配置。已选平台不可用时不偷偷切到另一平台。
- 审批身份和收件目标独立：更换目标清除原身份，公开 PUT 不能写入新身份。网页生成随机单次绑定口令（仅存 hash，10 分钟有效），用户在目标私聊回发后才绑定可信 sender；飞书须 `p2p`，TG 须 `private` 且 sender 与 chat ID 匹配。绑定指令不进入模型、不合并进正在运行的对话。原完整配置兼容保留。
- 卡片、待决汇总以事项引用和接收目标共享发送责任，检查与入队处于 SQLite IMMEDIATE 事务内。短号只负责引用。群/项目目标与本人目标不同，保留各自通知。待决摘要只占用正文实际展示的事项，超过单条上限留待后续摘要。
- 普通主动通知投到主目标时共用作息与每日预算，预算包含在途预留，避免并发超额；聊天回复、操作回执不进入该预算，定时提醒、简报、关键告警保留明确例外。确定性告警保留现有发送和重试路径，不依赖模型正常运行。
- 联系我消息入 outbox 为 `queued`，只有 outbox 成功回执才成为 `sent`。明确失败可以重试，`unknown` 或在途不能另发。简报及上班补发持有准确成员快照，成功后才结算已涵盖的旧消息；失败不能吞掉成员，后来新增的事项不在该快照内。
- 不新增第二套 outbox 或发送器；继续复用统一通知 intent、`sync_outbox` 与现有渠道适配器。`verbatim` 为展示策略，版本通知也可以直接使用统一管线原样入队。

#### 审查修正：待决接管、回执同步与暂存边界

- 下班暂存的待决卡片若可关联真实决策，简报以中文摘要和短号接管，不再用内部英文 ID 摘要替代审批入口。未映射的求助通知仍保留；超过简报展示上限的事项不提前结算。
- 回执同步先在写事务外以 SQL 筛选状态变化候选，稳定历史不物化、不进入写事务；写锁内按 ID 重读。仅在收到成功回执后结算精确快照，兼容旧父项已标送达但成员未结算的记录，重复周期不重写历史。覆盖关系查询仅返回仍处于 aggregated 的真实成员。
- 每日超限只进入下一份简报，`daily_cap_reached` 不携带自动恢复时间；兼容旧恢复时间但不提前补发。没有工作日的下班暂存是无限期暂存，不把空恢复时间解释成日报立即到期。普通项目路由维持原策略。
- `off_duty` / `daily_cap_reached` 明确表示有意暂存，Guardian 不据此生成故障漏发汇总。回执同步异常记入本轮 errors，其余调度阶段仍分别尝试并记录结果。
- 非目标会话或群里的绑定口令静默处理：不发送文本、不作 reaction、不进入模型、不消费口令。目标可信私聊的成功、错误及过期反馈保留；普通聊天不受影响。

#### 2026-11-05 无简报出口的恢复与绑定咨询

- 若至少配置一个简报时间且有工作日，超限内容仍由下一份简报汇总。若关闭了全部简报，或没有工作日使简报无法运行，超限内容改为在用户时区进入次日后重新检查当天预算和有效作息；有工作日时仍等到允许通知的时段。
- 没有任何工作日的下班暂存也有次日恢复出口。普通新消息先暂存，次日恢复的原消息不再因“找不到下一次上班”无限顺延，仍受每日上限约束。
- 恢复阶段复用原 intent、目标、审批引用和幂等键；只恢复主联系会话中明确的策略暂存。已送达、结果未知、正在投递的消息及被汇总快照覆盖的成员不另发。已暂存的汇总与其成员也不会同时恢复。
- 绑定识别仅接受完整的“绑定玄武 + 32 位十六进制口令”；“绑定玄武 是什么／怎么弄”等咨询按正常聊天处理。完整口令仍隔离于模型和群聊回复。

#### 2026-11-11 只用手机 App 时的联系我（T1）

代码：`pi/contact/appContactDelivery.ts`、`pi/contact/contactDelivery.ts`（`deliverToApp`）、`pi/reminders/reminderDelivery.ts`、`app/appPush.ts`、`app/fcm.ts`。

- **2026-11-25 修订**：用户要求找人、授权都走 App。只要 `hasAppPushRecipient(db)` 为真，联系我消息一律写进 App（即使配了飞书 / Telegram）；没有 App 设备时才走 IM。下面「兜底」一条是修订前的规则。
- **App 是兜底收件处，不是联系我渠道。** `CONTACT_CHANNELS` 不变、设置页不变。只有 `contactRoute(...)` 为空、且 `hasAppPushRecipient(db)` 为真（有未撤销、登记了推送 token 的设备，推送 worker 已启动）时才走 App。配了飞书或 Telegram 的用户行为完全不变。
- **发哪些**：`notify_user`（`pi_user_notice`）、测试消息 `contact_test`，以及到点提醒（没有 `reminders.notify_route` 时）。**不发**：待决汇总（App 首页已有每张待决卡并各自推送）、简报（走 `appBriefDelivery.ts`）。
- **怎么发**：内容（经 `redactSensitiveText`）写成 `app_messages` 一行（`role = xuanwu`，id 为 `contact:<幂等键>`），同一事务写一条 `pi_notification_intents`（`kind = app_contact`、`target_channel = app`、`state = sent`），同一幂等键只写一次。提醒的幂等键是 `reminder:<id>:<到期时间>`，提醒记为 `delivered`，`delivery_detail` 带 `app_message=…`。
- **状态 `app_delivered`**：`sendContactMessage` 的新状态，表示"已写进 App 对话流"，不表示 FCM 已送达，也不表示用户已读。`notify_user` 收到它时告诉玄武"已发到用户的手机 App"。
- **推送**：推送 worker 把最近 24 小时的这类消息加进候选（`group = contact`），标题"玄武有话跟你说"，载荷只有标识，不含正文、人名、项目名。紧急的（`notify_user` 的 `urgent`）下班也推，其余沿用 appPush 的作息、在线宽限、合并、重试和结果未知不重发逻辑。
- **上限**：IM 的 `daily_limit`、`urgent_per_day` 不套用到 App（App 消息的 intent kind 是 `app_contact`，不计入 `pi_user_notice` 的计数）。下班攒着、上班补发（`contactHeld.ts`、`deferredOwnerNotifications.ts`）按目标渠道筛选，没有 IM 渠道时不触发。

#### 2026-11-29 早晚报改成"今天要做什么"的结构

起因：用户看 11-30 早报时觉得"都是 memory，不像早报"。正文只有一句钉钉补收异常，下面 8 条"新记住的"全是从各机器导入的 Claude / Codex 工作笔记（`agent_memory_import`，待确认 3557 条），和用户这一天无关；事实清单也只有"窗口内发生了什么"，没有今天要做的事。

代码：`pi/briefs/briefFacts.ts`、`pi/briefs/briefPeople.ts`、`pi/briefs/briefStructure.ts`、`pi/brain/proactiveTurn.ts`。

- **结构**（早晚报相同，无工具写手、主动回合、`formatFacts` 兜底三条路一致）：开头一句 → 等你的 → 同事那边 → 玄武在替你做的 → 需要注意。早报往前看（今天先做哪件），晚报往回看（今天做成了什么、明天接着什么）。写法放在 `briefStructureRules`，两条模型路径共用。
- **新增事实**：`todos`（开着的待办，含分拣里你应下的事）、`people`（窗口内 `source_type = inbox_triage` 的记忆按人 / 会话归纳，每人最多 3 条）、`engineering.running`（`in_progress` 的 issue）、`own_sessions`（最近 48 小时停在 `blocked` 的自开会话，ADR-XW-0102）。
- **去掉**：`memory`（待确认数与 `recent` 列表）、Inbox 的新消息数 / 各结论数 / 分拣失败数。导入的智能体记忆不进简报，记忆确认只在记忆页做；网页简报卡的"都对 / 不对"和联系我渠道的「都对」「记 N 不对」指令一并删除。
- **健康只讲变化**：每个异常插件带 `since` 与 `is_new`（对比上一份早 / 晚报，状态不变即为持续）；断档只在比上一份多时提（`gaps_new`），不报段数以外的运维数字。持续中的异常不算新事（`factsAreEmpty` 不计），有其他内容时只带一句"从 M/D 起一直降级，还没恢复"。
