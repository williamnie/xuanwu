# 仓库只读审查结论（2026-11-10）

- 审查基线：分支 `docs/adr-0098-technical-designs`，提交 `b462fc06`，工作区干净。
- 审查方式：实际运行各套检查，再人工核对可疑点。没有逐行读完全部 3845 个文件。
- 没有验证的部分：`mobile/` 的 111 个 Flutter 测试（本机没有 Flutter）、前端 build、依赖安全审计。
- 本文只记录结论，审查过程中没有修改任何代码。

## 给执行者的硬性规则

1. 一次只做一个编号的事项，一个事项一个提交。
2. 不要改动没有测试覆盖的代码。事项里写了"先补测试"的，必须先提交测试，再改实现。
3. 标了"需要用户确认"的事项，没有得到确认之前不要动。
4. 不要删除任何 HTTP 路由。第四节列出的路由即使在仓库里找不到调用方，也可能被 webhook、curl 或外部代理调用。
5. 不要为了让测试通过而修改生产代码的行为。第 1、2、3 项只允许改测试、测试夹具和审计脚本。
6. 每个事项做完后运行该事项的"验收"命令，并把实际输出写进提交说明或汇报里。失败就如实说失败。
7. 不要使用 git worktree（见根目录 `AGENTS.md`）。

## 复现命令

```bash
cd backend-ts && bun test --timeout 60000          # 后端测试，约 6 分钟
cd backend-ts && bunx tsc --noEmit -p .            # 类型检查
cd frontend && bun test                            # 前端测试，必须用 bun，不能用 node --test
node --test scripts/*.test.mjs                     # 脚本测试
node scripts/repository-hygiene-audit.mjs          # 仓库 hygiene 审计
cd frontend && npx eslint .                        # 前端 lint
```

审查时的结果：

| 检查 | 结果 |
|---|---|
| 后端测试 | 3787 通过，5 失败（625 个文件） |
| 类型检查 | 180 个错误 |
| 前端测试（bun） | 998 通过，0 失败（220 个文件） |
| 脚本测试 | 35 通过，1 失败 |
| hygiene 审计 | 失败（40 个 CSS 误报 + 1 个真孤儿） |
| 前端 lint | 通过 |

---

## 一、已损坏（均已复现）

### 1. 后端测试 5 个失败

都是测试落后于生产代码，不是生产 bug。只改测试。

| 失败测试 | 原因 | 位置 | 改法 |
|---|---|---|---|
| `backend modules stay within their line budget` | 14 个文件超过行数预算 | `backend-ts/src/sourceSize.test.ts:48` | 见下方说明 |
| `runs the base schema migration on an empty runtime database` | 预期表清单缺 17 张新表（`app_*`、`external_agent_*`） | `backend-ts/src/db/databaseBootstrapCases.ts:72`，表清单在 `backend-ts/src/db/databaseTestSchema.ts` | 把缺的表补进预期清单 |
| `real schema: indexed FK migration, dry-run file hashes, ...` | 断言最新迁移是 `116_projection_payload_ref_index`，实际是 `121_delivery_range_index` | `backend-ts/src/events/maintenance/prunePerformance.test.ts:22` | 改成不依赖"最新迁移编号"的断言，例如断言 `116_…` 这条迁移存在 |
| `writes UI alert before durable Feishu delivery and records its sent receipt` | 断言旧文案 `项目 PI Runtime 不可用`，实际是 `项目助手运行环境 不可用` | `backend-ts/src/pi/guardian/guardianWatchdogDetectsOldReadyDigestsWithoutActive.cases.ts:92` | 断言改成新文案 |
| `routes an alert only after PI handling time is exhausted` | 断言 `PI 处理：PI 会重试摘要生成和发送`，实际是 `PI 处理：玄武会重试摘要生成和发送` | `backend-ts/src/integrations/feishu/feishuGuardianAlerts.test.ts:71` | 断言改成新文案 |

行数预算超限的 14 个文件：

```
runtime/core.startup.ts: 304 > 300
skills/registry.ts: 302 > 300
http/server.ts: 340 > 316
pi/inbox/triageRunner.test.ts: 437 > 300
pi/inbox/replyShadow.ts: 308 > 300
pi/inbox/inboxScheduler.test.ts: 431 > 300
pi/memory/inferredMemory.test.ts: 355 > 300
providers/claude/herdrProvider.test.ts: 303 > 300
providers/claude/herdrProvider.ts: 308 > 300
providers/claude/herdrTerminals.ts: 311 > 300
http/pi/piInboxApi.test.ts: 377 > 300
http/pi/piInboxAutonomy.test.ts: 372 > 300
http/work/automationApi.ts: 303 > 300
integrations/github/issueDelivery.test.ts: 301 > 300
```

行数预算的处理方式需要用户确认，两种做法二选一：

- 做法 A：在 `sourceSize.test.ts` 的 `retainedLimits` 里登记这些文件当前的行数。改动小，但等于放宽预算。
- 做法 B：拆分文件。测试文件可以直接拆；生产文件（`core.startup.ts`、`registry.ts`、`server.ts`、`replyShadow.ts`、`herdrProvider.ts`、`herdrTerminals.ts`、`automationApi.ts`）拆分属于改生产代码，其中 `herdrTerminals.ts` 没有测试直接引用，拆之前要先补测试。

没有确认之前先做另外 4 个失败，这一个留着。

验收：`cd backend-ts && bun test --timeout 60000`，失败数只剩行数预算这一项（或为 0）。

### 2. 脚本测试 1 个失败

- 失败测试：`release installer can repeat an atomic macOS upgrade without replacing state`，`scripts/daemon.test.mjs:101-153`。
- 报错：`[install] ERROR: release asset does not contain source plugins`。
- 原因：`scripts/install-release.sh:316` 自提交 `ad491b47` 起要求发布包里有 `xuanwu.source-plugins` 目录，测试夹具（`daemon.test.mjs:118-125` 一带）没有创建它。
- 改法：在夹具里创建 `join(fixture, 'xuanwu.source-plugins')` 目录（放一个占位文件）。不要改 `install-release.sh`。
- 验收：`node --test scripts/*.test.mjs` 全部通过。

### 3. hygiene 审计失败，会阻断发布打包

- 原因：`scripts/repository-hygiene-audit.mjs:139` 这一行 `if (extname(path) === '.css') continue;` 让审计不跟踪 CSS 文件里的 `@import`。提交 `bcf339a3` 把样式拆成了由 `frontend/src/index.css` 等文件用 `@import` 引入的子文件，于是 40 个 CSS 被误报为孤儿。
- 影响：`scripts/package-release.sh:177` 会在这一步停下，CI 和 Release 工作流也跑这个审计。
- 改法：
  1. 先在 `scripts/repository-hygiene-audit.test.mjs` 加测试：一个被 CSS `@import` 引入的 CSS 文件不算孤儿，一个没人引入的 CSS 文件算孤儿。现有测试只覆盖后端。
  2. 再让审计跟踪 CSS 的 `@import`。注意 `index.css` 里有一条指向 `../../docs/design-system/tokens.css` 的导入，在 `frontend/src` 之外，解析不到时跳过即可。
  3. 把 `frontend/src/pages/sessions/sessionTestSources.js` 移到 `frontend/test-support/`，并更新 9 个引用它的测试文件。它是只被测试引用的辅助文件，是这次唯一的真孤儿。
- 验收：`node scripts/repository-hygiene-audit.mjs` 退出码 0，`cd frontend && bun test` 仍然全过。

### 4. `redeploy.sh` 把失败的 API 校验当成成功

- 位置：`redeploy.sh:43-49`。

  ```bash
  if curl -fsS --config "$curl_config" "$url" -o "$output"; then
    rm -f "$curl_config"
    return 0
  fi
  curl_status=$?      # 这里恒为 0：if 条件为假且没有 else 时，if 语句自身的退出码是 0
  ```

- 影响：`redeploy.sh:72` 的 `/api/projects` 校验即使返回 401 或 500，脚本也会打印 `verified: health, system status, projects API`。`/api/system/status` 失败时只是碰巧被后面的 Python 解析空文件拦住。
- 验证：`bash -c 'f(){ if false; then return 0; fi; s=$?; echo $s; }; f'` 输出 `0`。
- 改法：先补测试。现有的 redeploy 测试只对脚本文本做正则匹配，不执行脚本。加一个用假 `curl`（放进临时 `PATH`，返回非零）实际执行 `curl_api` 的测试，确认它失败，然后把写法改成 `curl ... || curl_status=$?` 这类能拿到真实退出码的形式。
- 注意：`redeploy.sh` 开头会 `source scripts/assert-external-deploy-context.sh` 并操作真实部署目录，测试里必须用临时目录和假命令，不能碰真实环境。

### 5. `deploy-bun-preview.sh` 指向不存在的脚本

- `deploy-bun-preview.sh:5` 执行 `scripts/deploy-bun-preview.sh`，这个文件不存在，仓库里也没有任何地方引用根目录的 `deploy-bun-preview.sh`。
- 建议删除，需要用户确认。

### 6. 类型检查 180 个错误，没有任何门禁跑 `tsc`

- 大约一半在测试夹具和 `*.cases*.ts` 里。常见的几类：
  - `Type 'string' is not assignable to type 'ProviderId'`（夹具没用品牌类型）。
  - 夹具对象缺 `credential_source` 等新字段（`backend-ts/src/http/pi/piRuntimeSmoke.cases-*.ts`）。
  - `SupervisorProvider` / `InitializeTimeoutProvider` 没实现完整的 `ExecutorProvider`（`backend-ts/src/http/pi/piActionDispatch.testFixture.ts:66`、`backend-ts/src/runner/piAutoManageSchedulerTestFixtures.ts:226`）。
- 生产文件里的错误，抽查过的 7 处都只是类型不一致，运行时行为正确：

| 位置 | 问题 |
|---|---|
| `backend-ts/src/skills/intentAudit.ts:92-101` | `AuditRow` 用了不带 `_json` 的键，SQL 列（第 25-27 行的 `COLUMNS`）实际带 `_json` |
| `backend-ts/src/security/secrets/piProviderRuntime.ts:9` | async 函数声明返回 `void`，应为 `Promise<void>` |
| `backend-ts/src/providers/pi/provider.ts:71,157` | 传入的对象缺 `issueId` |
| `backend-ts/src/pi/reports/reports.ts:203` | `findLastIndex` 需要 ES2023，`backend-ts/tsconfig.json` 的 `lib` 是 ES2022 |
| `backend-ts/src/events/eventSummaryProjectionService.ts:51` | `source_of_truth` 被后面的 `...projection` 覆盖，值相同 |
| `backend-ts/src/integrations/im/imConversationContext.ts:189` | `satisfies` 把 `included` 收窄成了 `false`，后面赋 `true` |
| `backend-ts/src/pi/intake/contextBundleBuilder.ts:168-170` | 数组被推断成 `ContextBundleTrigger[]`，却往里放别的字符串 |

- 其余生产文件的错误没有逐个确认，改之前要逐个判断是不是只是类型问题。完整清单用 `bunx tsc --noEmit -p .` 重新生成。
- 改法：先清测试夹具里的错误（风险低），再清生产文件。生产文件只改类型标注，不改运行时行为；如果某处必须改行为才能通过，停下来报告。全部清零后再把 `tsc` 加进 CI（见第 8 项）。
- 验收：`cd backend-ts && bunx tsc --noEmit -p .` 无错误，且 `bun test` 结果不变差。

---

## 二、不一致

### 7. 收件箱放权（TD-3）的自动执行/禁止在生产中没有接线（需要用户确认）

- `backend-ts/src/runtime/inboxTriage.startup.ts:20` 创建分拣处理器时只传了 `model` 和 `dataDir`，没有传 `onProposalsCreated`。
- 所以 `backend-ts/src/pi/inbox/triageRunner.ts:173` 的钩子永远不触发。
- `backend-ts/src/http/pi/piInboxAutonomyExecution.ts:28,55`（`runInboxProposalAutonomy`、`runInboxProposalsAutonomy`）只被测试引用，生产代码不可达。
- `docs/architecture/xuanwu/0098-td3-autonomy-rules.md:194` 把它写成既有的判定入口。
- 目前只有用户修订提案时会做放权判定：`backend-ts/src/http/app/appDecisions.ts:95`。
- 结论：用户配置的"自动"和"禁止"规则，在分拣产生提案时不生效，所有提案都停在等用户批准。
- 需要用户确认这是有意分阶段上线，还是漏接。如果要接线：先加一个从启动入口到提案自动执行的端到端测试（现有测试都直接调用 `runInboxProposalAutonomy`，绕过了接线），再接线。如果是有意的，就把 ADR 第 194 行改成"尚未接入运行时"。

### 8. CI 覆盖有缺口

- `.github/workflows/ci.yml:3-4` 只有 `workflow_dispatch`（手动触发），所以第一节的红灯一直没人发现。
- 前端 220 个测试文件不在 CI、`scripts/package-release.sh` 和 README 的校验步骤里，`frontend/package.json` 没有 `test` 脚本。
- 前端测试混用两种运行器：186 个文件用 `node:test`，34 个用 `bun:test`。用 `bun test` 全过，用 `node --test` 会挂 40 个。
- `mobile/` 的测试不在 CI 里。
- 没有任何地方跑 `tsc`。
- 改法（需要用户确认触发方式）：给 CI 加 `push` / `pull_request` 触发；加一步 `cd frontend && bun test`；第 6 项清零后加一步 `bunx tsc --noEmit -p .`；给 `frontend/package.json` 加 `"test": "bun test"`。
- 注意：`scripts/release-workflow.test.mjs` 里有 `manual CI is read-only, frozen, and runs every required gate` 这个测试，它断言了 CI 文件的内容。改 CI 必须同步改这个测试，而且"手动触发"可能是有意设计，所以要先确认。

### 9. CORS 允许的方法里没有 PUT（需要用户确认）

- `backend-ts/src/http/cors.ts:27` 是 `GET,POST,PATCH,DELETE,OPTIONS`。
- 路由层支持 PUT（`backend-ts/src/http/router.ts:15`），前端也在用，例如 `frontend/src/api/githubSettings.js:5`、`backend-ts/src/http/settings/sourcePluginsApi.ts:52`。
- 同源访问和 Vite 代理不受影响。真正跨源的 PUT 请求预检会失败。
- 需要确认是否有意。要改的话先在 CORS 的测试里加一条 PUT 预检用例。

### 10. 文档引用了不存在的路径

共 41 处，多数在历史 ADR 里，历史 ADR 不用改。当前文档里需要修的：

| 位置 | 引用的路径 | 说明 |
|---|---|---|
| `docs/runbooks/sqlite-single-writer-wal.md:19` | `backend-ts/src/domain/work/migrationService.ts` | 文件不存在 |
| `docs/architecture/README.md:140` | `docs/design.md` | 文件不存在，现在是 `docs/design/` 目录 |
| `docs/architecture/xuanwu/0098-td1-inbox-domain-and-triage.md:446` | `backend-ts/scripts/inbox-replay/convertZhuqueExport.ts` | 文件不存在 |
| `docs/architecture/xuanwu/0098-td8-models-and-skills.md:125,128,171-176` | `skills/managedStore.ts` 等 8 处 | 少了 `backend-ts/src/` 前缀 |
| `docs/architecture/xuanwu/0098-td0-zhuque-gap-inventory.md:43` | `skills/libraryService.ts` | 同上 |
| `docs/architecture/xuanwu/0098-td4-memory-authority.md:26` | `skills/builtinDomainProposal.ts` | 同上 |

改之前逐个确认真实路径是否存在；找不到对应文件的，报告出来，不要猜。

### 11. 分支名与内容不符

`docs/adr-0098-technical-designs` 领先 main 155 个提交，大量是 feat/fix。只是提醒，不需要执行者处理。

---

## 三、低效（置信度较低）

### 12. 前端轮询定时器没有统一的可见性判断

前端有 17 个各自独立的 `setInterval`。按关键字扫描，下面这些文件里看不到标签页可见性判断：

| 位置 | 间隔 |
|---|---|
| `frontend/src/store/useProjectNodes.js:14` | 15 秒 |
| `frontend/src/components/GuardianAlertBanner.jsx:55,87` | 见文件内常量 |
| `frontend/src/pages/command-center/useInbox.js:15` | 30 秒 |
| `frontend/src/pages/command-center/AttentionSection.jsx:54` | 30 秒 |
| `frontend/src/pages/Automations.jsx:68` | 30 秒 |
| `frontend/src/pages/ReleaseUpdatePanel.jsx:51` | 2 秒 |
| `frontend/src/components/ReleaseUpdateDialog.jsx:32` | 见文件内常量 |
| `frontend/src/pages/onboarding/OnboardingReturnBar.jsx:25` | 4 秒 |
| `frontend/src/pages/onboarding/OnboardingContactBind.jsx:35` | 3 秒 |

这是关键字扫描的结果，回调内部可能另有判断（例如 `useInbox.js` 调的是 `controller.refreshAutomatically`）。动之前必须逐个读代码确认。项目已有带可见性判断的 `frontend/src/utils/useVisibleListRefresh.js`，确认确实缺判断的可以改用它。改前端要先读 `docs/design-system/README.md` 和 `docs/design-system/spec.md`（见 `AGENTS.md`）。

### 13. 多余的 `export`

约 1200 个后端导出只在本文件内使用。价值低，不建议专门清理。

---

## 四、建议删除或移动（都需要用户确认）

| 对象 | 理由 | 风险和正确做法 |
|---|---|---|
| `deploy-bun-preview.sh` | 目标脚本不存在，零引用 | 无风险，可删 |
| `backend-ts/src/pi/inbox/replyShadow.ts`、`backend-ts/src/db/repositories/inbox/inboxReplyShadow.ts` | 只被 `replyShadow.test.ts` 引用 | `docs/architecture/xuanwu/0098-td1-inbox-domain-and-triage.md:525` 写明"影子统计的周期调用暂未挂到运行时"，是有意预留。由用户决定接线还是删除。无论如何，迁移 `099_inbox_reply_shadow` 和表要保留 |
| `backend-ts/src/db/repositories/workLedger.ts`、`workLedgerMapping.ts` | 生产代码不可达 | 7 个测试和夹具靠 `insertWorkRecord`、`insertWorkRelationRecord` 造数据。应挪到测试支持目录，不是删除 |
| `frontend/src/pages/sessions/sessionTestSources.js` | 测试辅助文件放在生产目录 | 移到 `frontend/test-support/`，见第 3 项 |
| `backend-ts/src/integrations/tracker/fakeIssueAdapter.ts`、`backend-ts/src/nodes/testing.ts`、`backend-ts/src/http/fixtures/eventStreamServer.ts` | 测试替身放在生产目录 | 位置问题，可移到测试支持目录，不是删除。`fakeIssueAdapter.ts` 引用了 `issueSync.ts`，移动时保持导入正确 |

### 不要删除的路由

这些路由在前端、手机端、CLI、skills 里都找不到引用，但可能被 webhook、curl、外部代理或文档里的手工流程调用：

- `backend-ts/src/http/ingress/externalEventsApi.ts:12-13`：`/api/external-events/:id`、`/api/external-events/:id/create-issue`。
- `backend-ts/src/http/ingress/gitEventsApi.ts:14`：`/api/integrations/git/:provider/resync`。
- `backend-ts/src/http/ingress/imReplyOutboxApi.ts:27-29`：`/api/im-reply-drafts/:id` 及 `approve`、`reject`。
- 上面三组在 webhook 入口区，`docs/feishu-im-local-smoke.md:74,146,153` 还在用 curl 调它们。
- `backend-ts/src/http/pi/piApi.ts:119-121`：`/api/projects/:id/pi-settings`。`docs/architecture/xuanwu/0086-project-enrollment-automatic-takeover.md:24` 说明是有意保留的兼容路由。
- 运维类接口：
  - `backend-ts/src/http/pi/piMaintenanceApi.ts:12-13`：`/api/pi/maintenance/stale-pending-actions`
  - `backend-ts/src/http/pi/piProjectControlApi.ts:42-43`：`/api/projects/:id/pi/run-once`、`/api/projects/:id/pi/issue-state`
  - `backend-ts/src/http/pi/piHeartbeatApi.ts:17`：`/api/projects/:id/pi/heartbeat/run-once`
  - `backend-ts/src/http/pi/piMemoryApi.ts:46`：`/api/pi/memory/:id/promote`
  - `backend-ts/src/http/pi/piAttentionInboxApi.ts:30,39,40`：`raw-events/:id`、`reintake`、`domain-skill`
  - `backend-ts/src/http/pi/piApprovalRequestsApi.ts:21`：`/api/pi/approval-requests/:id`
  - `backend-ts/src/http/work/workApi.registerWorkRoutes.ts:24`：`/api/works/:id/readiness-requirements`

要动这些路由，必须先由用户查 Mac mini 上的访问日志确认没有调用。

另外，无鉴权的公开回调只有两个：`POST /api/integrations/feishu/events` 和 `POST /api/integrations/webhook/events`（`backend-ts/src/http/auth.ts:173-179`）。这是有意设计，不要改。

### 不要删除的依赖

| 依赖 | 为什么看起来没用 | 为什么不能删 |
|---|---|---|
| `@anthropic-ai/sdk`（backend-ts） | 源码零引用 | 是 `@anthropic-ai/claude-agent-sdk` 的 peer 依赖 |
| `@qoder-ai/qodercli`（backend-ts） | 源码没有 import | 由打包和部署脚本使用 |
| `@tiptap/extension-bubble-menu`、`@tiptap/extension-floating-menu`（frontend） | 源码零引用 | 是 `@tiptap/react` 的可选依赖 |
| `@floating-ui/dom`（frontend） | 源码零引用 | 推测是 tiptap 菜单扩展的 peer 依赖，没有核实，核实之前不要删 |

---

## 五、动手前要先补测试的回归高发点

1. 部署脚本：`redeploy.sh`、`deploy.sh`、`dev.sh`。现有测试只对脚本文本做正则匹配，不执行。第 4 项的 bug 就是这样漏掉的。
2. 放权接线（第 7 项）：缺从启动入口到提案自动执行的端到端测试。
3. hygiene 审计：`scripts/repository-hygiene-audit.test.mjs` 只覆盖后端孤儿检测，前端 CSS `@import` 路径没有测试。
4. 近 45 天改动频繁、但没有测试文件直接引用的生产文件（按文件名匹配得出，可能有间接覆盖，改之前先确认）：

| 文件 | 改动次数 |
|---|---|
| `backend-ts/src/http/pi/piInboxApi.ts` | 8 |
| `backend-ts/src/providers/claude/herdrTerminals.ts` | 7 |
| `backend-ts/src/notifications/unifiedNotificationPipeline.routing.ts` | 6 |
| `backend-ts/src/integrations/feishu/feishuAgentBridge.runnerReply.ts` | 6 |
| `backend-ts/src/runtime/sourcePlugins.startup.ts` | 6 |
| `backend-ts/src/integrations/telegram/telegramAgentBridge.runConversation.ts` | 5 |
| `backend-ts/src/notifications/agentCommunicationGateway.dispatch.ts` | 5 |
| `backend-ts/src/runner/piAcceptanceApplication.apply.ts` | 5 |
| `backend-ts/src/db/repositories/pi/runGroups.ts` | 5 |
| `backend-ts/src/db/repositories/pi/issueCompletionWatches.ts` | 4 |
| `backend-ts/src/http/settings/runnerSettingsApi.ts` | 4 |
| `backend-ts/src/http/projects/frontendCompatHandlers.ts` | 4 |

---

## 建议的处理顺序

| 顺序 | 事项 | 是否需要用户确认 | 是否改生产代码 |
|---|---|---|---|
| 1 | 第 2 项：补发布安装测试夹具 | 否 | 否 |
| 2 | 第 1 项：修 4 个过时的测试断言（行数预算除外） | 否 | 否 |
| 3 | 第 3 项：hygiene 审计跟踪 CSS `@import`，移动 `sessionTestSources.js` | 否 | 否（只改审计脚本和测试） |
| 4 | 第 10 项：修当前文档里的失效路径 | 否 | 否 |
| 5 | 第 6 项：清类型错误，先夹具后生产 | 否 | 只改类型标注 |
| 6 | 第 4 项：先补测试，再修 `redeploy.sh` | 否 | 是 |
| 7 | 第 1 项的行数预算、第 5 项、第 8 项、第 9 项、第四节的删除和移动 | 是 | 视情况 |
| 8 | 第 7 项：放权接线 | 是 | 是 |
| 9 | 第 12 项：轮询可见性 | 是 | 是 |
