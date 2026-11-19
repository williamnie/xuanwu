# ADR-XW-0101：业务技能——从经验到自动执行

- 状态：Accepted（第 9 节已定；P1 起实施）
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

**Pi 发现**（用户 2026-11-17 定：多总结、由用户筛）：Pi 积极总结，产出的是**候选技能**，不安装、不启用，由用户留下、删除或讨论修改。

- 触发：同一发送人或同一会话在最近 2 天内 ≥ 2 次被分拣到相近结论，且用户之后做了相近的处理（同一程序的 `host_shell`、同类回复、同类建单）。用户在对话里处理过的同类事情同样计入。
- 节奏：每 2 天总结一次（用户 2026-11-18 定），回看这 2 天的分拣和对话；候选汇成一张"新总结的技能"卡，单张最多 5 个，多出的留到下一次。
- 候选卡列出：技能名、做什么、依据（哪几次、做了什么）、`SKILL.md` 与行动清单全文。每个候选三个操作：
  - **留下**：等同采纳（第 5 节），安装为实例级技能，L1 起步；
  - **删除**：丢弃候选，同一模式在出现新依据（再发生 2 次）之前不再提；
  - **讨论**：打开一个带着候选全文的对话，用户说要改什么，Pi 改草稿再给用户看，直到留下或删除。讨论期间候选不安装、不生效。
- 候选存为草稿（`pi_skill_candidates`：内容、依据、状态 `draft / kept / deleted`、讨论会话 ID），14 天无人处理自动归档，可在技能页找回。
- 已安装的技能也能用"讨论"修改：改动经同样的差异卡确认，动作清单变了需重新采纳。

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
- **回复只能发给请求人**（`to: requester`），正文是模板，模板变量只能取参数和命令输出里声明过的字段（`output.<key>` 从命令 stdout 最后一行 JSON 读取，取不到就留空让用户补）。回复一律生成草稿，由用户发送（第 9 节）。
- **触发范围**用分拣已有的人 / 会话标识，不用自由文本。
- `actions.json` 是技能版本的一部分，文件摘要进入技能 revision。

没有 `actions.json` 的技能仍是纯说明书，行为与今天相同。

### 4.1 派活（`issues`，2026-11-19 补充）

用户的「上线」「改一下页面」实际是给 coding agent 建任务，只有命令和回复的清单接不上这一步。清单增加 `issues`（最多 3 个）：

```json
"issues": [
  { "id": "dev", "project": "movo-website", "provider": "codex",
    "title": "部署 {branch}@{commit} 到 Dev",
    "body": "把 {branch} 上已确认的提交 {commit} 合并到 app-dev，并部署 Dev。",
    "acceptance": "Dev 上能看到 {commit} 的改动", "start": true }
]
```

- `project` 写死一个已登记项目，不能用参数；`provider` 可省，省略时用项目的执行器。
- `title` / `body` / `acceptance` 是模板，只能取 `params` 和 `output.<键>`；**对方消息原文不进任务正文**（第 8 节第 2 条的同一道理：别人的一句话不能变成 coding agent 的指令）。任务正文末尾自动附上本技能 `SKILL.md` 的步骤（用户采纳过）和触发消息的引用。
- 回复模板可用 `{issue.<id>}` 写任务号。
- 建任务后 `start` 为真时入队开工；用户点的执行和放权自动执行一样（见 12.6，用户同日改为"留下的技能直接办"；最初的版本是自动执行只出计划卡）。
- 没有派活的清单摘要与加这一节之前相同，已有授权不失效。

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
4. R5 审议不作为闸门（见 12.1）；它在 `on` 模式下给出 drop 时降为 L1。

任一不过，降为普通 `reply_draft` 或 `ignore`，并写明原因。

**自主等级直接复用 TD-3 放权规则**，新增可放开动作 `skill.run`，规则范围为"技能 + 发送人"：

| 等级 | 对应规则 mode | 行为 |
| --- | --- | --- |
| L1 建议 | `ask` | Pi 准备好执行计划（展开后的命令和回复），发一张执行卡，用户点一下执行 |
| L2 自动 | `auto` | 直接执行命令，结果进消息流；回复只生成草稿等用户发送（第 9 节）；卡上可"做错了"（回退为 ask）和撤销 |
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
3. 回复只发给请求人、只用模板，且一律是草稿，由用户发送（第 9 节）。
4. 授权绑定 revision 与 `actions_digest`；改清单必须重新采纳。
5. 敏感词、值守时间、每日上限沿用 TD-3，只会更严。
6. 所有执行写 `pi_action_events` 审计，与今天的 `host_shell` 一致。

## 9. 已定（用户 2026-11-17）

1. **回复先不自动发。** `message.reply_send` 保持 TD-3 的锁定：技能里的回复在 L1、L2 都只生成草稿，用户一键发送。L2 只自动执行命令。
2. **先复盘 R5 shadow 再切 `on`。** 已复盘（12.1）：审议对回复草稿无拦截能力，暂不切 `on`；`run_skill` 不依赖 R5。
3. **Pi 发现改为多总结、由用户筛**：见第 3 节（每 2 天总结一次、2 天内 2 次即起草、留下 / 删除 / 讨论）。

## 10. 分期

| 阶段 | 内容 | 依赖 |
| --- | --- | --- |
| P0 | Web 聊天页待批卡；脚本经 `host_shell`；业务技能默认实例级 | 已完成 |
| P1 | 候选技能：`pi_skill_candidates`，对话里"总结成技能"，候选卡（留下 / 删除 / 讨论），留下即采纳并写 `pi_skill_grants` | — |
| P2 | Pi 每 2 天从分拣和对话中发现并起草候选（2 天内 2 次） | P1 |
| P3 | `run_skill` 分拣结论与宿主核对；L1 执行卡；argv 执行器；回复为草稿 | P1 |
| P4 | `skill.run` 接入放权规则：阈值 3、L2 自动执行命令、自动降级 | P3 |
| P5 | 执行记录驱动修订提议（走"讨论"） | P3 |

每期都在 Mac mini 上用一个真实业务（建议先用"上线请求"）验证，以真实数据判断效果。

## 11. 验证

- 单测：`actions.json` 校验（非法参数、元字符、模板缺值）、授权与 revision 绑定、分拣核对四步、等级升降。
- 回放：用已录制的分拣样本，确认不在触发名单内的人无法触发命令。
- 实机：一个技能从采纳 → L1 三次 → 升 L2 → 故意失败一次回到 L1 的完整链路，记录在本 ADR 的实施节。

## 12. 实施记录

### 12.1 R5 shadow 复盘（2026-11-18）

数据：Mac mini 线上 `pi_brain_events`（`origin=inbox_review`）对照同期 `pi_action_proposals` 的用户处理结果。shadow 虽自 2026-11-11 开启，审议记录最早只到 2026-11-17 06:06，共 14 条，样本只有一天半；之前为何没有记录未查明。

| 类型 | 审议结论 | 用户实际处理 |
| --- | --- | --- |
| 工程任务 8 条 | 全部 keep | 批准 7，自己办了 1（`user_handled`） |
| 回复草稿 6 条 | 全部 keep | 全部未用：丢弃 4、忽略 1、自己回复 1 |

结论：

- 审议从未给出 drop / revise，对回复草稿没有拦截能力；切到 `on` 不会改变任何结果，只增加耗时。
- 工程任务的分拣本身准确（7/8），问题出在回复草稿：用户基本自己回复。
- 对本 ADR 的影响：P3 的 `run_skill` **不依赖 R5 作为闸门**，安全只靠第 6 节宿主核对 1–3 条与第 8 节边界；R5 保持 shadow。
- 后续另行处理（不属于本 ADR）：审议输入加入该会话近期草稿的处理结果（例如连续被丢弃），回复草稿按会话降频；之后再复盘一次。

### 12.2 P1–P5 实施（2026-11-18）

| 阶段 | 落地位置 |
| --- | --- |
| 数据 | 迁移 `136_pi_skill_business`：`pi_skill_candidates`、`pi_skill_grants` |
| 行动清单 | `skills/business/skillActions.ts`：校验、规范化摘要、参数白名单、argv 展开与逐个转义、回复模板 |
| 候选与授权 | `skills/business/skillCandidates.ts`、`skillGrants.ts`；候选 = `skill.candidate.adopt` 提案（origin 为空，不走 Inbox 放权）。留下时重新校验并以 inline 来源装成实例级技能（`actions.json` 随包），授权绑定 key + revision + 清单摘要；修订走 `changeManagedSkill update`，清单被删则撤销授权 |
| 讨论 | `REVISABLE_PROPOSAL_FIELDS` 加 `skill_md / actions_json / change_summary`，改完重新校验；手机「改一下」和对话里 `proposal_revise` 共用 |
| 用户驱动 | 对话工具 `skill_candidate_propose`（`pi/brain/skillCandidateTool.ts`，分拣会话拿不到），对话提示词加一句 |
| Pi 发现 | `skills/business/skillDiscoveryData.ts`、`skillDiscovery.ts`、`runtime/skillDiscovery.startup.ts`：每 30 分钟检查，满设置天数（默认 2 天）跑一次；模型用途 `skill_discovery`（对话模型档）；每次最多 5 张；`POST /api/pi/skill-candidates/discover` 可立即跑。第 3 节「汇成一张卡」实现为每个候选一张卡（留下 / 删除 / 讨论需要逐个点），单次上限仍是 5 |
| 分拣 | 结论加 `run_skill`（`inbox.triage.prompt.v6`）；上下文只列授权有效、且会话或段内发送人在触发范围内的技能；落地时 `planSkillRun` 再核对，不过关改 `needs_review` 并写原因 |
| 执行 | `skills/business/skillRun.ts`：执行时按已安装技能重新展开命令、核对 revision 与摘要与整树校验值，逐条经 `runHostShellCommand` 运行，任一失败即停；成功后每条回复生成一张 `message.reply_draft` 提案 |
| 放权 | 类别动作类型 `skill.run:<技能名>`，可放开；阈值 `skill_suggest_streak` 默认 3；`limits` 让判定更严（`pi/actions/inboxAutonomySkill.ts`）；自动执行失败时 `revertSkillRuleAfterFailure`（HTTP 层，已登记进 mode 写入方扫描测试）把规则改回 ask 并记账本 |
| 修订（P5） | 发现时收集已授权技能同期的失败、被拒、被标「做错了」，由模型出修订候选（`kind=revision`），卡上带旧内容与改动说明 |
| 展示 | 手机：`app/skillCards.ts`（新技能 / 修订技能卡：留下、改一下、删除、稍后；按技能办卡：执行）。网页：「待我处理」加 `skill_run` 卡；对话页显示本会话的候选卡；「设置 → 高级 → 技能与工具」加业务技能区（候选、在用技能与各处等级、撤销授权、自动总结开关与间隔、找回） |

验证：`bun test src/skills/business src/http/pi/skillBusiness.test.ts`（行动清单越权写法、留下即授权、触发范围与参数核对、L1 执行出回复草稿、连续 3 次出放开提示、L2 自动、失败回到 L1、修订后旧卡不能执行、讨论修改校验、撤销授权、分拣 run_skill 与降级、每 2 天总结与删除后不再提）。

### 12.3 Mac mini 实机（2026-11-18，`f297a9f1`）

- 部署前备份保留，迁移 136 通过；新接口在线，`skill_suggest_streak=3`、总结间隔 2 天生效。
- 真实数据上跑一次总结：最近 2 天 6 个分组，出 2 张候选卡，0 个被校验拒绝，手机信息流按「留下 / 改一下 / 删除 / 稍后」展示：
  - `coordinate-web-website-release`：许威洋提 Web / 官网 MR 请求合并、上 Dev、上正式（9 次）；
  - `release-traffic-landing-pages`：孟浩提流量词页面分支请求上 Dev / 正式（7 次）。
  两者正文抓住了用户实际的确认顺序与回复口吻；都没有出 `actions.json`，因为同期没有经 `host_shell` 跑过的部署命令（用户的上线都是建任务交给 coding agent），符合「命令只能照实际跑过的写」。
- 发现的问题：手动「立即总结」同步等模型，超过网关等待时间返回 `core_timeout`（后台仍跑完）。已改为立即返回 202、后台执行、同一时间只跑一份。
- 待定（超出本 ADR）：用户的上线是「建任务交给 coding agent」，行动清单目前只有 shell 命令与回复。若要让这类技能也能按分拣出卡执行，需要给清单加一种「建任务」动作（模板化标题 / 正文 / 项目，走现有 issue.create 与入队），另行定。

### 12.4 本机 agent 技能导入保留脚本（2026-11-18）

Mac mini 上 `~/.claude/skills`、`~/.codex/skills`、`~/.pi/agent/skills` 共 66 个可导入候选，24 个在导入时被丢掉文件，其中钉钉日历、邮件、通讯录、AI 表格、会议纪要等技能的 `scripts/*.py` 全被丢弃，导入后不能用。既然技能脚本已改由玄武经 `host_shell` 运行（第 2 节），导入改为保留脚本与 `LICENSE` / `NOTICE`（仍是文字、≤ 256KB、过秘密扫描，含密钥的脚本拦下整个技能），脚本装成可执行；导入前候选上提示「带 N 个脚本…非只读命令仍要你批准」。导入哪些由用户自己选，玄武不代选。TD-8 B3 同步修订。

脚本改用 `skills/scriptSecretScan.ts` 扫描：私钥、AWS / GitHub / sk-live 密钥、JWT 照旧一律拦；名字像秘密的赋值和 Bearer 只在右边是像真值的字面量时才拦，`data.get(...)`、环境变量、模板插值、URL 常量、字段名不算。起因：Mac mini 上 `dingtalk-aitable/scripts/upload_attachment.py` 的 `file_token = data.get("…", "")` 被通用规则误判。文字文件仍用通用规则；`security/redactionRegistry.ts` 不变。

### 12.5 派活（2026-11-19）

起因：用户留下的两个技能（流量词页面发布、官网发布协调）都只有 `SKILL.md`，线上是 `level: knowledge`；用户的实际做法是建任务交给 coding agent，清单没有这类动作，闭环断在这里。实现见 4.1：`skills/business/skillActions.ts`（解析）、`skillRunIssues.ts`（执行）、`app/skillCards.ts`（卡片显示）、`http/pi/piActionDispatch.dispatchPiAction.ts`（按 `approved_by` 区分用户确认与自动）。技能总结的依据增加「同期交给 coding agent 的任务」，总结、出候选、「改一下」三处提示词同步。测试 `http/pi/skillBusinessIssues.test.ts` 覆盖 L1（网页与手机）、L2 只出计划卡、`start: false`、未登记项目失败。

### 12.6 放开权限（2026-11-19，用户："现在执行任何东西都需要我确认，太麻烦了"）

用户选了四项，对别人发消息仍一律只出草稿（第 9 节不变）：

| 放开 | 做法 |
|---|---|
| 用户亲口让玄武派的活直接开工 | 手机对话的 `dispatch_plan_propose`（出计划卡）改为 `dispatch_start`：建任务并入队，动态里可看进度、中止 |
| 留下的技能直接办 | 用户点「留下」（HTTP 处理器里，写入者是用户）时按 `trigger` 的人 / 会话把 `skill.run:<技能名>` 设为 auto（`grantAdoptedSkillAutonomy`，已登记进 mode 写入方扫描测试）；在这之前留下的技能用 `POST /api/pi/business-skills/:key/autonomy` 补。执行失败、"做错了"照旧回到 ask |
| 中心机器上的非破坏性命令 | `host_shell`：引号里的通配符、正则不再算 Shell 元字符；新增"常见开发命令"一档（`pi/tools/hostShellDev.ts`：git fetch、各语言 test / build / lint / typecheck、`tsc --noEmit` 等）直接执行并审计；删文件、push、部署、改系统设置仍要批准。顺带堵上 `rg --pre` |
| 已留下技能的修订自动生效 | `skills/business/skillAutoRevision.ts`：修订（对话里或每 2 天总结）校验通过即装上，卡片标为已批准，账本记 `skill_revision_auto_applied`；不合规的留卡。自动生效的修订不写放权规则 |

另外，每 2 天总结增加「只有说明的技能」：用户留下了但没有行动清单的技能，若同期有用户交给 coding agent 的同类任务，玄武自己出修订补上派活（随即按上一条生效）。
