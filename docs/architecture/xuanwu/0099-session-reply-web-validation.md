# §2.11 G1–G3 / P3 网页续聊验证记录

2026-11-08。当前工作区修改，未提交、推送或部署。没有向用户已有会话发消息。

## 行为与取舍

- G1：`isInjectedAgentPrompt` 是集中、可测的保守谓词；整条跳过 ocs / cross-session / 来自 agent 的信封，不选择其后工具指令。`agentSessionHeadline` 支持按新到旧的人类 prompt 回退，再到过滤后的 session.title，最后通用标题。会话详情与 App 卡/推送同源，脱敏、路径过滤及 Unicode 截短保留。历史轮次原文不删，只改变标题选择。
- G2：`agent_session_questions` 直接使用 App unseen 会话投影，筛出 decide，保持两分钟等待、已读和提问判定一致。计数纳入 total、分页/游标、来源失败隔离与前端来源验证。网页 Request card 使用已有样式，两个动作都是 secondary；看会话不标已读，先不看复用 markAgentSessionSeen，并在事务核对 expected_updated_at，旧卡不能消除新轮次。手机处理也发布同一刷新事件；网页合并事件刷新并保留 30 秒时间兜底。
- G3：入口 `#/runs?externalSessionId=<agent:session_id>` 与原有 provider session 区分，避免落到本机 Sessions 适配器；返回/刷新/深链可用，不新增一级导航。
  桌面 `GET /api/agent-sessions/:id`、`POST .../messages` 与 App 共用详情序列化和 SessionContinuations，继续按本机/节点归属投递。发送体仅 text/client_message_id，App/agent_report token 不获得桌面路由权限，原 App 发送路由仍拒绝桌面 token，托管执行者不可发话/标已读。
- 网页发送立即乐观插入，七种状态与原因和 App 一致；传输失败重试沿用编号，已确认业务失败可编辑成新消息。30 秒未知结果可手动重试；轮询已确认状态不被迟到 HTTP 结果覆盖。按 message_id 合并为原生轮次，保留草稿、离线原因和复制命令；草稿/本地消息仅存内存，换桌面凭据清空。隐藏页面停轮询，刷新保留旧数据。滚动在用户停留底部时跟随，向上阅读时不拉回。
- Markdown 使用已有 react-markdown / remark-gfm 与规范令牌，包含任务列表/表格/代码/链接；不执行原始 HTML、不加载图片，链接只允许 http/https/mailto，超长回复可展开。没有新增视觉令牌、权限/模型选项；此页面隐藏全局玄武 composer，避免双输入区。

- 启动恢复：SessionContinuations 构造不写库。`openCoreDatabase` 在 Core 启动（含 all 兼容模式）的写连接上、服务请求前恢复旧在途消息，标记失败并记录恢复时间；终态消息不变、不合成轮次、不重发。Agentic/Web、普通数据库打开、路由重复构建不会恢复消息；恢复遇暂时写锁仍沿原启动退避重试，失败连接关闭。

## 改动文件

- G1：`backend-ts/src/app/agentSessionSummary{,.test}.ts`、`externalAgentSessions.ts`、`appContract.ts`（title 注释）、`src/http/app/agentSessions.test.ts`。
- G2/G3 后端：`backend-ts/src/http/app/agentSessionApi.ts`、`appDecisions.ts`、`desktopAgentSessionApi.test.ts`；`src/http/work/commandCenterInbox.ts`、`commandCenterInbox.test.ts`、`commandCenterApi.attentionDecisionDetails.ts`；`src/http/__snapshots__/readApiParity.test.ts.snap`（仅新增来源的零计数）。
- 启动修正：`backend-ts/src/app/sessionContinuations.ts`、`sessionContinuationStore.ts`、`src/runtime/coreDatabase{,.test}.ts`、`src/http/app/sessionContinuationReadonly.test.ts`。
- 网页入口：`frontend/src/{App.jsx,useAppNavigation.js,appRouteModel.js,appRouteModel.test.js}`；`src/api/agentSessions{,.test}.js`。
- 网页卡片：`frontend/src/pages/command-center/AgentSessionQuestionCard{.jsx,.test.jsx}`、`TaskRequestsSection.jsx`、`taskRequestsModel.js`、`inboxController.js`；`src/i18n/{zh-CN,en-US}/interface.js`。
- 会话页：`frontend/src/pages/external-sessions/ExternalAgentSession.{jsx,css}`、`ExternalSessionMarkdown{.jsx,.test.jsx}`、`externalSessionController{,.test}.js`；`src/Global.typescale-contract.json` 纳入新样式，没有放宽视觉例外。
- 文档：ADR-XW-0099 §2.11、`0099-session-reply-draft.md` 索引、设计 README、本记录，以及截图目录。

## 验证结果

- 后端交付固定门禁（后续每次均执行并报告完整范围数字）：`cd backend-ts && env -u LD_LIBRARY_PATH bun test src/http src/app`：**869 pass / 0 fail，141 文件，17 snapshots**。
- Core 启动/入口：`env -u LD_LIBRARY_PATH bun test src/runtime/coreDatabase.test.ts src/runtime/webImportGraph.test.ts src/mainWiring.test.ts`：**10 pass / 0 fail**。另对原始复现及新增只读/Core 恢复用例定向跑 **12 pass / 0 fail**，包含原 `workApi.source.test.ts` 的 **7 项**全部恢复；真实 readonly、query_only、可写库的重复路由构建均零写入、不取消在途消息。
- `cd frontend && bun test src`：**945 pass / 0 fail，210 文件**，含全部全局样式/字号/图标合同。`bun run lint`、`bun run build` 通过。
- `cd backend-ts && bun run scripts/export-app-contract.ts --check`、`git diff --check` 通过。
- TypeScript 全仓检查仍有 **176 项既有诊断，均在本次未改文件**；本次顺手修正了触及的 Inbox 测试空数组推断诊断（此前全仓 177 项），未将全仓 tsc 列为通过门禁。
- 浏览器：隔离临时数据库、真实 HTTP 路由和模拟 executor，有窗口 Chrome/Xvfb。实测卡片导航、草稿跨页面、一次乐观发送→等电脑空闲→完成、模拟后端 delivery=1、先不看后 Web/App 计数均 2→1。不是对线上机器/原生会话的再次实发验证；远程路径由既有共用 continuation RPC 集成测试覆盖。
- 浅深色 × 1280/980/760/390 × Inbox/Session 共 **16** 组布局检测无横向溢出、卡片操作不越界，会话页始终只有一个 composer。目检浅深色卡片、会话页、排队/完成和 390px 离线状态；共 **13 张 PNG**，见 [截图与验收说明](../../design-system/screenshots/session-reply/README.md)。临时服务与浏览器实例均已收尾。
