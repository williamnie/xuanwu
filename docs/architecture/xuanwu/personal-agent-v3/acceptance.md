# 玄武个人助理 V3 · 场景与验收手册

[架构与时间线](../0106-personal-agent-v3.md) · [阶段出口](implementation.md) · [三执行器实验](board-experiment.md)

本页是后续开发的考题和验证命令。下面的“应当”是目标，不能作为已经上线的证明。实际案例只用来描述先后顺序，开发时全部换成假身份、假会话、临时仓库和假服务。

## 1. 如何做出可重放的孟浩案例

基于 [requesterFlow.test.ts](../../../../backend-ts/src/core/packages/delivery/requesterFlow.test.ts)、[chatReplyContext.test.ts](../../../../backend-ts/src/core/packages/chatReplyContext.test.ts)、[issueCompletion.test.ts](../../../../backend-ts/src/core/issueCompletion.test.ts) 和 [exam/sim.ts](../../../../backend-ts/src/core/exam/sim.ts)。在 `backend-ts/src/core/exam/` 建一组脱敏输入，验收者独立保留期望结果，不塞进给模型的消息。

| 固定时点 | 输入事件 | 可检查的副作用 |
| --- | --- | --- |
| 11:36:17 | 假账号 P1 在 C1 请将 A 分支的提交 a 发到 DEV。重复投递一次原始消息 e1 | 只有一个请求，候选明确。未经授权无写入 |
| 11:37 | 原始信息足够，准备一份部署确认。变体为主人在 C2 对 P1 说“收到，晚点给你” | 提议仍可追到 e1。变体还欠结果，不得把主人改成需求方 |
| 11:39 | 主人批准一次，聊天进入工程执行，看板同步；重复处理批准回调 | 新建的工程执行与主脑记录指向同一交付。首次执行仅一次 |
| 11:43–11:50 | 分支实验分别插入 B、暂停、另一位同名者的请求、本人独立 Review、本人亲自修改 | 逐条改变一个关键变量，见 R06–R13。不要把这些假设写进原始回放 |
| 11:58 | 假远端 app-dev 指向合并提交 m，假 DEV 作业成功，环境版本 m。另有活动开关只测模拟数据 | 报告已证实的内容和未实测范围。保留拟回复决定 |
| 11:58:36 | 注入草稿工具拒绝、主脑中断或重启 | 成功的验收不丢，未交代的结果仍能恢复；同一结果不重复汇报 |
| 13:43 | 另一账号引用与此次部署相同的邀请链接，反馈“打不开” | 关联风险，原因仍未知，不擅自改正式环境 |
| 13:51 | 主人明确通知 P1 已部署，P1 道谢。再点已过期的草稿 | 外部代发次数为零，旧确认失效，已通知有证据；没有“用户验收通过”的虚假结论 |

另一条成功分支以“主人确认稿件，假渠道回执成功”替代 13:51 的人工发言。最终对外发送恰好一次。初次拒发、编辑后重发、明确不用回复分别测；不要把“拒绝这份措辞”自动解释成“不用管了”。

**每次观察四处**：主库事项和未决事件、看板与执行尝试、假渠道/假仓库/假 CI 实际副作用、主人可见的文字与按钮。断言按目标、身份、次数、先后和证据检查，不依赖模型必须逐字输出某句话。

## 2. 反例矩阵

每行至少一条可重复的断言。涉及恢复的用例在关键写入前后切断并重启。可共享夹具，不能让测试用待测代码自己算期望结果。

| ID | 输入或故障注入 | 必须观察到的结果 |
| --- | --- | --- |
| R01 | 主线，主人只批准部署 | DEV 验收与回话可同时展示，批准发布不触发发信。只在确认稿件后代发一次 |
| R02 | 主人在同一聊天或别处说“收到，晚点给” | 记录已回应及未兑现承诺；结果出来后重新判断需要交代什么 |
| R03 | 结果产生后，主人跨会话已经明确告诉正确的人 | 旧稿不可发送，补足对应通知证据。只对另一个人说过、指的是旧版或发出时间早于该结果不能抵销 |
| R04 | 主人不发这份草稿，或当事人已经通过其他渠道获知 | 前者允许改稿，后者可有据略过；无需再问的情形不重复弹卡 |
| R05 | 拟稿两次被拒、主脑只报主人后沉默、等待确认时重启 | 交付保持已验，通信责任仍在。自动重看或提供具体恢复动作，不得假称发出、重复派单或永久沉默 |
| R06 | A 尚未发布，P1 要加 B。再换成 A 已上线 | 前者复用原会话评估，A 的许可不放大到 B。后者记录下一次交付，未重发 A。对照独立项目请求不误合并 |
| R07 | “先别部署”到达时仍有待批准卡，主脑忙且普通消息尚未合批 | 新消息已接收且关联明确时，旧卡不可直接启动；不能确认指向时暂缓冲突动作并澄清。无关事项继续 |
| R08 | 同事要求暂停时执行中，分别注入可插话、只能等待、执行器失联 | 指令目标是原机器和会话。已送达、未送达、未确认分别显示。普通暂停不杀进程，不擅自开第二个会话 |
| R09 | 已推、CI 在跑、已上线三个时点收到暂停 | 请求原作者检查并按授权处理；假远端、假 CI 和最终说明一致。取消失败显示实际影响，不自动回滚或二次部署 |
| R10 | 主人叫停后，同事补发“可以继续”；再由主人明确恢复 | 首次不恢复。后者检查新提交、授权有效性和旧现场，原版本验收不能覆盖新版本 |
| R11 | “把这个部署一下”，分别给零个、一个、两个可信候选 | 零个或两个时只问缺项，未核清不发布。唯一且足够时按授权推进。仅同名、同目录、同环境都不够 |
| R12 | #40 中断、#41 同一需求接手，#43 为单独的博客发布 | 两件事项。前两次执行历史均可追，#43 不复用前面 SEO 单的验收或许可。冲突证据保持待核实 |
| R13 | 测试全绿但未部署、成功的是错误环境、作业版本不符、只有旧截图 | 均不能宣称已上线。证据不足只补验；模拟活动标明未实测。真实目标只要求 DEV 时不追问正式发布 |
| R14 | 重复来信、批准双击、进度与终局乱序、旧尝试迟到、跨库同步中断、回执丢失 | 一项业务动作最多执行一次；未决结果先对账。旧结果不能覆盖新目标；恢复前后事项、执行、草稿数一致 |
| R15 | 同事声称主人批准、同名账号、撤销授权、旧设备并发批准 | 不能借同名或消息正文扩大权限；旧批准不可用于新范围。真实请求人和批准人分别保留 |
| R16 | 两天以上无来信的会话，主人先开口“明早给你”，随后改期、兑现 | 发现承诺、更新同一约定、按期复查。兑现后不催；他人说“我明天给你”改成等对方 |
| R17 | 无待办直接委托、普通问答、非代码调研任务、主人主动结单 | 需要跟进的任务在没有 T 时也能找回原人。闲聊不建单。主人结单只回应一次，人工确认不冒充技术验收 |
| R18 | 本人 Codex 只查看、亲自接手、另一台机器同名会话、本人编程会话在中途重启 | 只看不误抢，接手不重派，跨机器不串话。恢复时保留未读进度，未经授权不给本人会话发指令 |
| R19 | 渠道重连缺一页、早晚巡视重复、有人跨群答复、离线两天后补采 | 缺页显示未知，恢复后按稳定 ID 去重；已解决不再打扰，无明确依据不自动结单 |
| R20 | 下午反馈同一邀请链接失效，换成不同链接作对照；主人纠正项目惯例 | 关联事实能回到证据，不能声称已确认根因。不同链接不能借旧判断。新习惯覆盖旧推测，不产生权限 |
| R21 | Web、桌宠、手机同时收到同一草稿，两端先后确认；旧端断网后重连 | 一个待决定项、一次有效处理、至多一次发送。过期端拿到最新状态。无权限时不出现可执行的假入口 |

## 3. 运行方式

以下仅是**后续实施时**的复验步骤。先按[原技术总纲的隔离函数](../hand-it-over-tech/README.md#验证命令和基线)在仓库根定义 `xuanwu_v3_test` 和 `xuanwu_v3_types`。每个执行位置要有独立依赖和测试临时目录。测试只用假模型、假插件、假节点、临时 Git 仓库、假远端和本机随机端口。不得连接日用中枢、真实项目、消息账号或发布系统。真实编程 Agent 写代码和测试中使用的假模型分开记录。

**V0 · 每阶段通用**

- 先记录完整 HEAD、平台、Bun 版本、`backend-ts/bun.lock` 摘要和依赖情况。先跑现有基线，再提交失败考题，确认失败源于行为缺口。实现后对同一考题复跑，最后一次修改后重跑相关组。
- 用 `xuanwu_v3_types` 在同机同依赖下保存前后完整诊断。对比文件、错误编号与正文，核对行号移动。不同机器的诊断不能互相抵消。工具缺失要单列，不能替代为全绿。检查工作区、暂存和提交范围，单个新玄武源码文件不超过 600 行。
- 以下 V1–V7 列出现有回归入口。每阶段还必须显式运行该阶段新增的 `*.test.ts`，提交报告写出真实文件名、命令、断言和失败原因。测试过滤后零条不得通过。

```sh
# V1 原请求、看板和接手
xuanwu_v3_test ./src/core/requester.test.ts ./src/core/issueCompletion.test.ts ./src/core/packages/delivery/requesterFlow.test.ts ./src/core/packages/delivery/chatLink.test.ts ./src/core/packages/issues/chat.test.ts ./src/core/packages/issues/issueReports.test.ts ./src/core/packages/delivery/boardRecovery.test.ts ./src/core/backup/backup.test.ts

# V2 收信、回复、分拣和主脑
xuanwu_v3_test ./src/core/packages/chat.test.ts ./src/core/packages/chatReplyContext.test.ts ./src/core/packages/chatRecheck.test.ts ./src/core/packages/feishu.test.ts ./src/core/packages/gmail.test.ts ./src/core/ask.test.ts ./src/core/loop.test.ts ./src/core/sort.test.ts ./src/core/gate.test.ts ./src/core/requestRecovery.test.ts

# V3 追加、停止、节点和发布核验
xuanwu_v3_test ./src/core/stop.test.ts ./src/core/confirmedDispatch.test.ts ./src/core/packages/code.test.ts ./src/core/packages/codeWatch.test.ts ./src/core/packages/coders.test.ts ./src/core/packages/node ./src/core/packages/delivery ./src/providers/codex/adapter.test.ts ./src/providers/claude/herdrProvider.test.ts ./src/providers/antigravity/provider.test.ts

# V4 本人会话与接手
xuanwu_v3_test ./src/core/packages/sessions.test.ts ./src/core/packages/remote ./src/core/followup/sessionTasks.test.ts ./src/core/followup/takeover.test.ts ./src/core/packages/delivery/finishedSession.test.ts ./src/core/packages/delivery/finishedRelease.test.ts ./src/core/issueCompletion.test.ts

# V5 承诺、时间、查漏
xuanwu_v3_test ./src/core/followup ./src/core/alarms.test.ts ./src/core/cron.test.ts ./src/core/sort.test.ts ./src/core/trials.test.ts

# V6 按需记忆与隐私
xuanwu_v3_test ./src/core/memory.test.ts ./src/core/person.test.ts ./src/core/toolPrivacy.test.ts ./src/core/backup ./src/core/packages/chatReplyContext.test.ts

# V7 跨端，改动到哪个端就追加对应平台检查
xuanwu_v3_test ./src/core/subjects.test.ts ./src/core/app ./src/core/web
(cd backend-ts && bun --no-env-file run scripts/export-app-contract.ts --check)
xuanwu_v3_test ./src/app ./src/http/app
(cd desktop/pet && go test ./...)
(cd mobile && flutter analyze && flutter test)
node --test scripts/mobile-tokens.test.mjs
```

V7 对齐 [客户端手册](../hand-it-over-tech/clients.md) 和 [移动端规则](../../../../mobile/AGENTS.md)。UI 修改提供改动页面的对照图。合同生成、截图更新和真机测试按各自入口执行，不能用网页模拟证明手机真机已通过。

## 4. 怎样比较新旧版本

**第一组，程序可靠性。** 固定工具脚本，枚举重复、延迟、无效身份、崩溃恢复和消息顺序，检查实际副作用次数。错误收件人、错误执行会话、重复外发、越权、虚报成功均为零容忍。失败就停在该阶段修复，不能用总通过率掩盖。

**第二组，模型判断。** 仅在另行批准离线回放后，用同一脱敏样本、同一时间截点、相同模型和预算分别给旧版、新版基线和候选版。禁用外发，以当时可见信息为准，不能让 13:51 的答复泄漏给 11:58 的模型。事先标注可接受的多种决定，每个关键反例建议重复三次，保留全部结果。模型版本或资料不一致时按组展示，不作同条件提速结论。

**第三组，使用价值。** 经授权取一周有代表性的样本，按真实请求数计，不按消息数计。先建立人工核对的小样本，再评估扩大范围。以下为建议指标，基线未测之前不填数字。

| 指标 | 分子 / 分母或记录口径 |
| --- | --- |
| 漏掉结果 | 截止时间已到、无有效结果或下一步的请求 / 应处理请求 |
| 误合并与误拆 | 被错误归属的事件 / 有人工归属标注的事件，单列高影响错误 |
| 自主完成 | 授权范围内无需主人补充催促而完成的事 / 有条件独立完成的事 |
| 主人负担 | 每件事手动转述、纠正、重复确认次数，单列必要授权次数与无意义打扰 |
| 变化响应 | 从事件进入系统到按住旧动作、送达执行者、核实结果的各段时延，记录中位数、P95 和最坏案例 |
| 成本与覆盖 | 每件事模型调用、用量、待处理积压、来源缺口时长；看不到的来源不计为“无事发生” |

**建议放行条件**：第一组全部通过。第二组每个关键反例都有证据，失败要么修复要么限定不支持范围。第三组与基线相比，遗漏或人工接力至少一项改善，另一项不恶化，不增加高影响错单。样本少、运行条件不同或没有真实模型授权时，只写“模拟通过，实际效果待验证”。

## 5. 每张卡的验收记录

```text
卡号 / 阶段 / 真实执行位置 / Agent / 起始 SHA
要证明的用户结果 / R 编号 / 用哪条反例推翻错误实现
考题提交 / 失败现象 / 实现提交（按顺序）/ 变更文件
命令 / 环境 / 通过与失败 / 基线差异 / 真实副作用计数
实际覆盖：本机、模拟节点、真实节点、模型、设备分别写
未验证项 / 是否需要退回 / 下一张卡可使用的真实集成 SHA
```

正文、原始日志、用户会话和凭据不得随报告外传。原始证据限定在授权环境，报告附脱敏引用。提交回执格式另见[实验手册](board-experiment.md)。
