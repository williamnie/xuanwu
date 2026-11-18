# ADR-XW-0101：业务技能——从经验到自动执行

- 状态：Draft（待用户确认第 9 节的待定项后实施）
- 日期：2026-11-17
- 上游：ADR-XW-0098 TD-3（Inbox 放权规则）、TD-8 B 部分（知识型与可执行技能）、ADR-XW-0058（可执行 Skill Runtime）
- 已先行落地（同一分支）：Web 聊天页内批准待批动作；技能脚本改由玄武经 `host_shell` 直接运行（见第 2 节末）

## 1. 背景与目标

玄武现在能写、装技能，但只停在"说明书"：

- 技能里的脚本一律交给 Coding Provider，哪怕只是跑一条已有命令。
- 分拣的结论只有建工程任务、回复草稿、提醒和忽略，没有"按某个技能去办"。
- 经验模板（`skill_template_draft`）要求两个不同 Work 的可信通过证据，只适合代码经验；业务经验永远凑不够。
- 放权只到动作类别（`reminder.create`、`issue.create`）和程序名（`host_shell` 的「以后都允许」），没有"这件事整体以后不用问"。

目标：同一类事情，第一次由用户带着做，Pi 总结成技能；之后分拣识别到同类请求时按技能办，先问后放，越用越少打扰；出错立刻收回。

非目标：不新建 Workflow 引擎，不让技能文本授予权限，不放开自由拼接的 Shell 命令，不替代 Coding Provider 写代码。

## 2. 现状（已核，2026-11-17）

| 能力 | 位置 | 本 ADR 的用法 |
| --- | --- | --- |
| 技能库：不可变版本、项目/实例作用域、启停、回滚 | `skills/managedStore.ts`、`skills/libraryService.ts` | 业务技能照常存放，版本即授权的锚点 |
| `host_shell`：只读直接跑，其余批准卡，「以后都允许 <程序>」 | `pi/tools/hostShellTool.ts` | 技能命令的执行通道 |
| 放权规则：`ask / auto / deny`，`suggest_streak`（默认 5），范围 chat / person / source，"做错了"回退，每日上限，值守时间，敏感词升级 | `pi/actions/inboxAutonomy*.ts`、`db/repositories/pi/autonomyRules.ts` | 自主等级直接复用，新增一个可放开动作 `skill.run` |
| 分拣审议（R5）：`off / shadow / on` | `pi/brain/inboxReview.ts` | 分拣命中技能后的二次核对 |
| 待批动作：App 消息流、指挥中心、Web 聊天页 | `app/feedProjection.ts`、`AttentionSection.jsx`、`PiChatPendingActions.jsx` | 采纳卡、执行卡、升级提示都走这里 |

已先行落地：

1. Web 聊天页在输入器上方显示本会话的待批动作，可拒绝、批准一次或「以后都允许 <程序>」（`/api/pi/actions?conversation_id=…&status=pending` + `/api/pi/actions/:id/decision`）。
2. 规则改为：技能自带脚本由玄武用 `host_shell` 运行（`cwd` = `skill_use` 返回的 `base_directory`）；只有改代码仓库、跑测试、做新功能交给 Coding Provider。个人与业务技能默认装到实例级（App 对话不绑项目，看不到项目级技能）。

## 3. 决策一：技能的两条来源

**用户驱动**：在对话里说"把刚才这件事总结成技能"。Pi 读本会话的工具记录（`pi_action_events` 中的 `host_shell`、回复、建单）和结果，起草 `SKILL.md` 与行动清单（第 4 节），以**采纳卡**交给用户。

**Pi 发现**：分拣时同一类请求反复出现，Pi 提议总结。判定只用确定性信号，不用模型自评：

- 同一发送人（或同一会话）在 30 天内 ≥ 3 次被分拣到相近结论；
- 每次之后用户都做了相近的处理（同一程序的 `host_shell`、同类回复）；
- 同一类别 7 天内最多提议一次，被拒后 30 天不再提。

提议同样是一张采纳卡，卡上列出依据（哪几次、做了什么）。

业务技能**不再要求 Work 证据**，采纳即生效；代码经验模板保持 `skill_template_draft` 原规则不变。

## 4. 决策二：行动清单（`actions.json`）

业务技能在 `SKILL.md` 旁放一份 `actions.json`（`schema_version: "xw.skill-actions.v1"`），声明它会做的全部事：

```json
{
  "schema_version": "xw.skill-actions.v1",
  "trigger": {
    "summary": "有人请我上线某个服务",
    "people": ["inbox_person:42", "inbox_person:57"],
    "chats": []
  },
  "params": {
    "service": { "enum": ["order-service", "user-service"] },
    "env": { "enum": ["staging", "prod"] }
  },
  "commands": [
    { "id": "deploy", "argv": ["./deploy.sh", "{service}", "--env", "{env}"], "cwd": "~/work/ops", "timeout_seconds": 600 }
  ],
  "replies": [
    { "id": "done", "to": "requester", "template": "{service} 已上线到 {env}，版本 {output.version}" }
  ],
  "limits": { "on_duty_only": true, "daily_cap": 5 }
}
```

规则：

- **命令是 argv 模板，不是 Shell 字符串。** 参数只能来自 `params`，且必须命中 `enum` 或 `pattern`（锚定的正则，最长 128 字符，禁止换行与 Shell 元字符）。执行器逐个转义后交给 `host_shell`，不允许 `;`、`&&`、管道、重定向，与 `host_shell` 的"单条简单命令"判定一致。
- **回复只能发给请求人**（`to: requester`），正文是模板，模板变量只能取参数和命令输出里声明过的字段（`output.<key>` 从命令 stdout 最后一行 JSON 读取，取不到则整个回复改为草稿）。
- **触发范围**用分拣已有的人 / 会话标识，不用自由文本。
- `actions.json` 是技能版本的一部分，文件摘要进入技能 revision。

没有 `actions.json` 的技能仍是纯说明书，行为与今天相同。

## 5. 决策三：采纳即授权

技能文本仍然不能授权；授权来自用户在**采纳卡**上的一次决定：

- 采纳卡显示：技能名、触发范围、每条命令（展开后的 argv 模板与参数取值范围）、每条回复模板、限制。
- 批准后写一行授权（复用 `pi_mcp_approval_grants` 的模式新建 `pi_skill_grants`）：`skill_key`、`revision`、`actions_digest`、`granted_by`、`granted_at`、`level`（初始 L1）。
- 技能更新出新 revision 时，若 `actions_digest` 变了，授权失效回到待采纳；只改说明文字不影响授权。
- 卸载、停用技能或用户在设置里撤销，授权同时失效。

## 6. 决策四：分拣命中技能与自主等级

新增分拣结论 `run_skill`：分拣提示词里列出已授权业务技能的 `trigger.summary` 与触发范围；模型只能选一个技能并给出参数取值。宿主核对：

1. 发送人 / 会话在 `trigger` 范围内；
2. 参数全部合法；
3. 授权有效、revision 与摘要一致；
4. R5 审议（`inboxReview`）在 `on` 模式下复核；不是 `on` 时视为 L1。

任一不过，降为普通 `reply_draft` 或 `ignore`，并写明原因。

**自主等级直接复用 TD-3 放权规则**，新增可放开动作 `skill.run`，规则范围为"技能 + 发送人"：

| 等级 | 对应规则 mode | 行为 |
| --- | --- | --- |
| L1 建议 | `ask` | Pi 准备好执行计划（展开后的命令和回复），发一张执行卡，用户点一下执行 |
| L2 自动 | `auto` | 直接执行，结果进消息流；卡上可"做错了"（回退为 ask）和撤销 |
| 禁用 | `deny` | 命中也不执行，只记录 |

- 升级：沿用放开提示。`skill.run` 的阈值单独设为 **3**（`inbox.autonomy.settings.skill_suggest_streak`，默认 3），即同一规则连续 3 次批准且未修改，提示一次"以后这种直接办？"，用户同意才升 L2。用户在对话里明确说"以后这种直接干"等同同意。
- 自动降级：命令非零退出、超时、用户点"做错了"或撤销、出现清单外的需要 → 回到 L1，并通知用户原因。
- 沿用 TD-3 的每日上限、值守时间和敏感词升级；技能自己的 `limits` 只能更严。

## 7. 决策五：越用越聪明

每次执行后记一条 `skill_runtime.completed`（沿用 ADR-XW-0058 的 `xw.skill-run.v1` 事件）：参数、退出码、用户是否改过、"做错了"的说明。

- 用户在 L1 卡上改了参数或回复再执行，或执行后补充说明，Pi 汇总后提议新版本（新 revision 的采纳卡，只列差异）。
- 动作清单不变的修订（只改说明）不需要重新采纳，但仍通知用户。
- 一个技能 30 天没被命中，在周报里提一句，用户可选择停用。

## 8. 安全边界（不可放宽）

分拣读的是别人发来的消息，L2 等于别人的一句话驱动用户机器上的命令，并以用户名义回话。因此：

1. 触发人必须在 `trigger.people` / `trigger.chats` 内；不在名单内一律最多到回复草稿。
2. 命令只能来自 `commands` 的 argv 模板，参数只能取白名单值；模型输出的任何自由文本都不进入命令。
3. 回复只发给请求人、只用模板；模板缺值时降为草稿。
4. 授权绑定 revision 与 `actions_digest`；改清单必须重新采纳。
5. 敏感词、值守时间、每日上限沿用 TD-3，只会更严。
6. 所有执行写 `pi_action_events` 审计，与今天的 `host_shell` 一致。

## 9. 待定（需用户确认）

1. **`message.reply_send` 的锁定**：TD-3 把代回复锁定为必须问。本 ADR 建议只对"技能清单里声明、发给请求人、模板生成"的回复放开到 L2，其他回复仍锁定。若不同意，L2 技能执行后回复保留为一键发送的草稿。
2. **R5 审议切到 `on`**：`run_skill` 依赖审议复核。shadow 试用（2026-11-11 起）的结果需要先复盘再切。
3. **Pi 发现的阈值**：30 天内 3 次、7 天一提，是否合适。

## 10. 分期

| 阶段 | 内容 | 依赖 |
| --- | --- | --- |
| P0 | Web 聊天页待批卡；脚本经 `host_shell`；业务技能默认实例级 | 已完成 |
| P1 | 对话里"总结成技能"：起草 `SKILL.md` + `actions.json`，采纳卡，`pi_skill_grants` | — |
| P2 | `run_skill` 分拣结论与宿主核对；L1 执行卡；argv 执行器 | P1，待定 2 |
| P3 | `skill.run` 接入放权规则：阈值 3、L2 自动、自动降级 | P2，待定 1 |
| P4 | 执行记录驱动修订提议 | P2 |
| P5 | Pi 从分拣中主动发现并提议 | P2，待定 3 |

每期都在 Mac mini 上用一个真实业务（建议先用"上线请求"）验证，以真实数据判断效果。

## 11. 验证

- 单测：`actions.json` 校验（非法参数、元字符、模板缺值）、授权与 revision 绑定、分拣核对四步、等级升降。
- 回放：用已录制的分拣样本，确认不在触发名单内的人无法触发命令。
- 实机：一个技能从采纳 → L1 三次 → 升 L2 → 故意失败一次回到 L1 的完整链路，记录在本 ADR 的实施节。
