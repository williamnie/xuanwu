# 从纠正学习规矩（#1095）

每晚整理第一步后，`rule_learn` 使用记忆模型策略读取最近七天的驳回、修改、告诉玄武事件和分拣标注，以及这段时间的 pending `rule_candidate`。
候选本身不算证据。每条规则至少需要两次纠正；重复引用、同一提案的重复记录、同一分拣轮次的标注与提案驳回不能凑足次数。
模型输入经 `neutralize`，只接收结构有效、出处存在且时间符合窗口的「以后……」规则。每晚最多产生 20 条候选，纠正材料最多 350 条、单条 2000 字，第一步候选最多 200 条。

卡片复用 Attention（`primary_intent=rule_suggestion`），规则、范围、原始依据随卡保存；网页待我处理和手机动态读取同一条记录。

- 「记下这条规矩」通过用户 HTTP 操作，事务中创建 `workflow / user_explicit` 记忆、记录授权者和出处、结束卡片并立即刷新规则版小抄。重复操作返回 409。
- 「不对」不写记忆。以 NFKC、去空白与标点、转小写后的文本去重，七天内跨 scope 不重复建议；到期可重新提。
- 待确认、已经接受的相同文本不重复出卡。Scope 必须存在，确认时再次检查。
- `memory.rule_response` 记录决定，`rule_learn` 账本事件记录归纳数量和模型错误。候选永远不能自动成为用户规则。

分拣新增「用户定的规矩」块：只读未禁用、未过期的 workflow + user_explicit 记忆，作用域为全局、本会话、当前段/本会话最近 100 条消息的人，以及本会话最近消息或最近 10 个有效结论关联的可能项目。
先匹配 scope，再取最多 20 条；具体 scope 优先，块预算 1500 tokens，计入既有总预算。内容经 `neutralize`。提示词基础版本由 v4 升到 v5。
对话继续复用 #1091 小抄第四段；确认后强制刷新，避免模型版小抄缓存延迟生效。

## 偏差与兼容

设计文件当前分支不存在，按 Issue 指定从 `origin/claude/side-work` 读取；实现沿用当前分支已有 nightly extraction/consolidation/digest 链路。
分拣块实现单独放在 `triageUserRules.ts`，避免已有模块膨胀。
Attention 的 context bundle 原本强制引用外部消息；规则出处来自纠正表，因此只对 `source=memory, reason=rule_suggestion` 且至少两条合法纠正引用允许空 `event_refs`，不制造虚假消息。
复用现有 Attention 存储，无新增表和迁移。

App 合同新增 `rule_suggestion` subject，Dart 模型、导出 schema、共享 fixture 同步更新。旧 App 按原有未知卡片策略跳过此类卡，需升级 App 才能处理新卡；网页不受影响。
手机复用现有动态卡、依据展开、主次按钮，截图 `28-rule-{dark,light}.png`。相对设计 06，采用现行 26 动态页结构，只替换规则与确认文案，没有新增视觉令牌。
网页复用 Request card 和 secondary 按钮，浅深 × 980/760/390px 隔离 SSR 夹具截图在 `/tmp/issue-1095-visual/`，手机另有 320px widget 测试。

## 验证记录

先写失败测试，再改实现：

- 后端核心首次 0 通过 / 4 失败，补充独立纠正与范围匹配各复现 1 条失败，最终该文件 7 通过。
- HTTP/投影首次 1 通过 / 2 失败，最终 3 通过。
- 网页卡片首次 0 通过 / 2 失败，最终 2 通过。
- 手机首次 0 通过 / 3 失败，最终 3 通过；另新增日夜 golden 2 条通过。
- 最终核心、HTTP 和 App 合同定向测试 15 通过 / 0 失败；回放、分拣规则和 runner 测试 52 通过。

全套命令和基线对照见本次提交的 Issue 汇报。日志保存在本机 `/tmp/issue-1095-*.log`。
没有调用真实模型做质量评测、部署、重启服务、连接 Mac mini 或修改线上数据。

### 全套真实输出

| 命令（各子目录） | 干净基线 | 改后 |
| --- | --- | --- |
| backend-ts: `bun test src/pi src/http src/app src/db --timeout 60000` | 2483 pass / 4 fail | 2493 pass / 4 fail |
| frontend: `bun test` | 1029 pass / 0 fail | 1031 pass / 0 fail |
| frontend: `bun run lint` | 2 errors | 同文件同规则 2 errors |
| frontend: `bun run build` | 未执行（前置 lint 非零） | 通过，2556 modules |
| mobile: `flutter analyze` | No issues found | No issues found |
| mobile: `flutter test` | 267 pass / 1 skip / 2 fail | 272 pass / 1 skip / 2 fail |
| backend-ts: `bun run scripts/export-app-contract.ts --check` | — | 通过（exit 0） |
| backend-ts: `bunx tsc --noEmit -p .` | — | 172 条仓库旧诊断，所有本次修改/新增文件 0 诊断 |
| backend-ts: `bun test src/pi/inbox/replay src/pi/inbox/triageRules.test.ts src/pi/inbox/triageRunner.test.ts src/sourceSize.test.ts` | — | 52 pass / 1 fail，仅既有 sourceSize 超限 |

后端既有失败（名称与基线一致）：

1. `Bun SQLite database connection > runs the base schema migration on an empty runtime database`
2. `Bun SQLite database connection > keeps migrations idempotent across repeated runtime opens`
3. `Bun SQLite database connection > upgrades the current live 069 schema through the P0 query indexes`
4. `the circle groups people and shows relation, open items and what you have been talking about`

网页 lint：`RunCompletedTranscript.jsx:20:32` 的 `react-hooks/preserve-manual-memoization`，attempt / page 两条；文件未改。
手机：`mobile/test/golden/thread_golden_test.dart` 的「25 交付卡划走中 (day)」和「25 交付卡划走中 (night)」；未更新这两条基线。
`sourceSize.test.ts` 的 12 个超限文件逐一与 HEAD 比对行数一致；本次改动全部在 300 行以内，未修改测试上限。

### 改动文件

- 后端归纳与分拣：`pi/memory/{ruleLearn,ruleLearnSources,ruleSuggestions}.ts`、`memoryExtract.ts`、`pi/brain/brainPurposes.ts`、`pi/inbox/{triageUserRules,triageContext,triagePrompt}.ts`。
- 卡片与确认：`http/pi/{piRuleSuggestions,piInboxItemsApi}.ts`、`http/work/commandCenterInboxItems.ts`、`app/{ruleSuggestionCard,feedProjection,appContract}.ts`、`http/app/appDecisions.ts`、`db/repositories/contextBundles.ts`。
- 后端测试：`pi/memory/ruleLearn.test.ts`、`http/pi/piRuleSuggestions.test.ts`、`app/appContract.test.ts`。
- 网页：`frontend/src/api/inboxItems.js`、`pages/command-center/{InboxItemCard.jsx,inboxItemsModel.js,InboxItemCard.test.jsx,ruleSuggestion.test.jsx}`。
- 手机：`mobile/lib/contract/app_contract.dart`、`contract/app.v1.schema.json`、`contract/fixtures/rule_suggestion_card.json`、`test/rule_suggestion_test.dart`、`test/golden/rule_suggestion_golden_test.dart`、两张 `28-rule-*.png`、`mobile/README.md`。
- 本运行说明：`docs/runbooks/pi-rule-learning.md`。
