# ADR-XW-0100：coding agent 运行数据的存储——Core 只存事实与摘要，过程以 agent 原生会话为准

- 状态：Accepted（2026-11-11，采纳方案 B，决定见第 6 节；实施按 4.4 节，第一步只做 codex）
- 日期：2026-11-07
- 决策范围：Core 跑 codex / claude 等 coding agent 时，运行过程写进 Core 数据库的内容、保留期、读取方式，以及与桌面会话 hooks（ADR-XW-0099 §2.11）的关系
- 相关：ADR-XW-0009（事件摘要投影）、ADR-XW-0099（手机 App，`external_agent_turns`）、`docs/claude-herdr.md`（Claude herdr 原生终端模式）
- 不涉及：Provider 的控制方式（Codex 仍走 app-server，Claude 仍走 SDK / herdr）；审批、打断、续跑的语义

## 1. 背景与现状数据

### 1.1 线上数据（Mac mini，2026-11-07 清理前）

库 771MB + 磁盘日志附件 124MB，其中与 agent 运行过程相关的约 440MB：

| 内容 | 大小 | 说明 |
|---|---|---|
| `issue_events.type='issue.log'` | 187MB / 10.9 万行 | 每条 provider 事件一行；同一事件存 `raw_payload`、`text`、`payload`、`run_event` 四份，其中 `raw_payload` 占 84MB |
| `event_summary_projection_*` + 索引 | 约 130MB | 从 `issue_events` 派生；96% 的行是旧删除流程遗留的孤儿 |
| `artifacts/issue-logs/*.json.gz` | 124MB | 超过阈值的大日志外置成 gzip 文件；1.38 万个文件全部无引用 |

按 raw_method 统计 codex 日志：`item/completed` 115MB、`item/started` 37MB、`outputDelta` 27MB、`agentMessage/delta` 5MB、`turn/diff`/`tokenUsage` 8MB，真正的轮次事实（`turn/completed` 等）不到 1MB。同期 claude（herdr，事件来自 hooks）只有 250 行、0.8MB。

时间分布：大头集中在 2026-05～07（当时日志按 debug 全量记录，后来才改为 normal 模式）。10～11 月每月新增约 10MB。

### 1.2 已经做了的（本 ADR 之前）

- `xuanwu maintenance events prune`：按保留期清理（终态且超过 30 天的 Issue 只保留每轮回复与终止事件；孤儿投影与附件；只读 Pi 动作结果；调试快照）。线上执行后库降到 142MB。
- Core 每天 04:00 自动执行一次 prune（`XUANWU_EVENT_PRUNE=off` 可关闭），库不再随时间无界增长。

这两项是「事后清理」。本 ADR 讨论的是「写入时就不该存这么多」——即日志副本的正确形态。

### 1.3 当前写入路径

```
provider 事件（codex app-server 通知 / claude SDK 流 / herdr hooks）
  → providerEventSink.push
      ├─ 发布到内存总线（网页 / App 实时显示）
      ├─ createIssueLogPersistence：normal 模式过滤、合并 delta、采样、预算标记（约 1000 行代码）
      └─ recordIssueLogEventAsync → issue_events（大于阈值的外置为 gzip 附件）
  → BackgroundProjectionWorker → event_summary_projection_compact / payloads（约 4000 行，含归档、删除、恢复工具）
```

codex 自己在 `~/.codex/sessions/*.jsonl` 里保存了完整会话（rollout），并通过 app-server 的 `thread/read`、`thread/turns/list` 提供分页读取；claude 在 `~/.claude/projects/*.jsonl` 保存原生历史。Core 里这份 `issue.log` 本质上是第二份、经过裁剪的副本。

### 1.4 `issue.log` 的读取方（2026-11-07 代码）

| 类别 | 读取方 | 读什么 | 什么时候读 |
|---|---|---|---|
| 运行中控制 | `runner/providerOutcome.ts`、`providerTerminalSignals.ts`、`activeRunProgressWatch.ts`、`db/repositories/runProgress*.ts` | 终态事件、run_event、命令和文件变更的计数、进度阶段 | 运行中和刚结束时 |
| 验收 | `domain/acceptance/completionCard*.ts` | 本次 Run 执行过的命令（命令、退出码、输出摘要）、最后一条回复、会话 items | Run 结束、生成验收卡时，只生成一次 |
| Supervisor / Pi 工具 | `pi/runnerTools/sessionObserver.ts`、`pi/reports/projectSnapshotErrors.ts` | 近期进度与错误 | 运行中、Supervisor 判断时 |
| 展示 | `http/work/runApi.transcriptResponse.ts`（对话记录）、`http/app/appRunApi.ts`（手机 Run 时间线）、`domain/work/timelineModel.ts`、事件摘要投影 | agentMessage、命令和文件 item、摘要 | 用户查看历史时 |
| 维护 | `events/*`（投影、归档、压缩、保留期） | 全部 | 后台 |

关键事实：**运行中和刚结束时**需要的数据较细（进度、终态、命令结果）；**事后**几乎只用于展示，而展示需要的完整过程 agent 自己已经存了一份。

## 2. 问题

1. 存储：过程数据的体积与使用量成正比；保留期清理能控住总量，但每个 Run 在保留期内仍然写入大量迟早要删的数据。
2. 复杂度：为了「存一份裁剪过的副本」，Core 维护了裁剪、外置附件、投影、归档/恢复几套机制，读取方普遍用 `json_extract` 直接查日志 JSON，读路径分散且慢（本轮性能优化中多个 N+1 和慢查询来自这里）。
3. 两套模型：Core 自己跑的 Run 走 `issue.log`，桌面会话走 hooks 上报的 `external_agent_turns`；手机上看到的两类「跑完了」卡片背后是两种数据形态。

## 3. 选项

### A. 维持现状 + 保留期清理（已落地）

- 优点：不动读取方，零风险。
- 缺点：问题 2、3 不变；保留期内仍写入大量过程数据。

### B. 只存事实与每轮摘要，过程按需从 agent 原生会话读（推荐）

- 运行中：provider 事件照常进内存总线，供实时显示和控制判断；**不再逐条落库**。
- 落库的只有：
  1. **轮次记录**（每轮一行，见 §4.1）；
  2. **运行事实事件**：终态、错误、审批请求和结果、中断、计费。数量是每轮常数级，继续写 `issue_events`，但只写规范化字段，不写 raw 副本；
  3. **命令摘要**：每条命令的命令行、退出码、耗时，以及输出末尾不超过 2KB，作为验收证据。
- 展示完整过程时，按需读：codex 用 app-server `thread/turns/list`（节点上的 Run 通过节点代理），claude 读原生 jsonl。
- 删除：日志裁剪（`issueLogPersistence*`）、大日志外置附件、事件摘要投影及其维护工具中只服务于 `issue.log` 的部分。

### C. 完全改用 hooks

- 不可行：codex hooks 目前只有 `UserPromptSubmit`、`Stop`，没有工具前拦截与审批回调；Core 对 codex 的审批、打断、实时进度必须走 app-server。hooks 只适合 Core 不控制的桌面会话（现状即如此）。

## 4. 推荐方案（B）的设计

### 4.1 轮次记录

一张表承载 Core 跑的 Run 的每一轮，以及 hooks 上报的桌面会话轮次（与 `external_agent_turns` 合并或共用结构，见 §6 待定 1）：

| 字段 | 说明 |
|---|---|
| `id` | `<provider>:<session_id>:<turn_id>` |
| `origin` | `core_run` / `desktop_hook` |
| `run_id`、`attempt_id`、`issue_id` | Core 跑的 Run 才有 |
| `provider`、`session_id`、`turn_id`、`node_id`、`cwd`、`branch` | 定位原生会话 |
| `status` | `completed` / `failed` / `interrupted` |
| `started_at`、`ended_at`、`duration_ms` | |
| `user_text` | 本轮输入（截断） |
| `final_message` | 本轮最后回复（截断，脱敏） |
| `commands_json` | 命令摘要数组：命令、退出码、耗时、输出末尾不超过 2KB |
| `files_changed_json` | 改动文件与增删行数 |
| `usage_json` | token 与费用 |
| `error` | |

单行预计 1～5KB，与 Run 数线性、与过程长短基本无关。

### 4.2 写入

- `providerEventSink` 在内存中按轮累积（命令完成时追加摘要、文件变更计数、最后一条 agentMessage），在 `turn/completed`（claude 为 Stop + idle）时写一行。
- 运行事实事件保持现有 `run_event` 规范化契约，直接写，不再经过裁剪管线。
- 进程崩溃时未完成的轮次：恢复流程按会话 id 从原生会话补读最后一轮（rollout 恢复已有类似能力）。

### 4.3 读取方迁移

| 读取方 | 改为 |
|---|---|
| 运行中控制（进度、终态） | 内存状态 + 运行事实事件；`runProgress` 从轮次记录与事实事件重建 |
| 验收卡 | 轮次记录的 `commands_json`、`final_message`、`files_changed_json` |
| Supervisor / Pi 工具 | 轮次记录 + 事实事件 |
| 对话记录 / 手机 Run 时间线 | 已结束的轮次：轮次摘要；展开详情时按需读原生会话。进行中的轮次：内存总线 |
| 事件摘要投影 | 对 `issue.log` 不再需要；其余事件类型是否保留投影另议 |

### 4.4 迁移步骤

1. 新增轮次记录，双写：新 Run 同时写轮次和现有 `issue.log`。
2. 读取方逐个切换到轮次记录，每切一个用现有快照测试对比结果。
3. 停止写入 `issue.log` 的过程事件（保留事实事件）；旧数据由保留期清理逐步淘汰。
4. 删除裁剪管线、外置附件、只服务于 `issue.log` 的投影和维护代码。

每一步都可以单独上线和回滚。

## 5. 代价与风险

- 原生会话成为过程的唯一来源：节点上的 `~/.codex/sessions` 或 `~/.claude/projects` 被删除、迁机后，只剩摘要。
- 节点离线时看不到远程 Run 的完整过程（摘要仍在中心）。
- app-server 的 thread API 是 codex 的外部契约，版本变化需要适配（已有 adapter 层与版本握手）。
- 验收证据从「完整日志」变成「命令摘要 + 输出末尾」，需要确认验收和 Supervisor 的判断不依赖完整输出。

## 6. 决定（2026-11-11 用户确认）

1. 轮次表与 `external_agent_turns` **合成一张**，用 `origin`（`core_run` / `desktop_hook`）区分。
2. 命令输出：成功的命令留末尾 2KB，失败的命令留末尾 8KB。它是核对 agent 说法的旁证（命令与退出码来自 provider 事件流，不是 agent 自报），不是功能正确的证明；"项目配验证命令、玄武自己跑一遍"暂不做。
3. 原生会话不可用时：**只显示摘要**，并提示"完整过程在 <机器> 上，现在读不到"；不在中心另存完整副本。
4. 事件摘要投影（ADR-0009）这次不动，0100 只处理 `issue.log`。
5. 保留 debug 模式（全量过程落库），用环境变量开，默认关。
6. 第一步只做 codex；claude 之后再定。

原待讨论问题（保留作记录）：


1. 轮次表与 `external_agent_turns` 合并为一张，还是共用字段结构、各自一张？
2. 命令输出保留多少：末尾 2KB 是否够验收和排查？是否需要对失败命令多保留一些？
3. 原生会话不可用（文件被删、节点离线）时的展示策略：只显示摘要，还是在 Run 结束时把关键轮次的完整内容归档一份到中心（体积可控的折中）？
4. 事件摘要投影（ADR-XW-0009）对 `issue.log` 以外的事件是否还有价值，还是一并简化？
5. 是否保留 debug 模式（全量过程落库），仅用于排查 provider 问题？
6. 第一步只做 codex，还是 codex 和 claude 同时做？

## 7. 实现记录

### Issue #1079：桌面 Codex 轮次切换

- 按本 Issue 的已认证人类决定，本次仅迁移桌面 Codex：hooks、手机续聊及其 hooks 去重、会话详情、卡片与推送标题统一读写 `agent_turns`，限定 `provider=codex`、`origin=desktop_hook`。Core Run 不参与桌面读取或保留期清理。
- 桌面 Claude 暂时继续读写 `external_agent_turns`；它原本就走该表，而非 Core Claude 的 `issue.log`。本次“旧表不再新增记录”验收仅适用于 Codex。旧表保留，Codex 历史行也不再由桌面清理逻辑改写。
- 迁移 130 添加可空 `desktop_seq` 与桌面会话序号唯一索引，保留原 `seq`（包括间隙）以及 `external_agent_messages.turn_seq` 关联。迁移 129 后旧代码仍可能更新旧表，因此切换时以旧表为准重建 **仅 Codex 的 desktop_hook 副本**，同步期间新增、完成和已清理的轮次；不重复展示 129 的副本，不修改 Core 或 Claude 新表记录，也不修改旧表。
- 新轮次在 prompt 时保存 `running`，stop 时保存 `completed`、最终回复和可计算的耗时；原生 turn ID 缺失时以 seq 定位，ID 冲突时添加序号后缀。外部会话接口、原有截断与脱敏、20 轮/7 天保留规则及续聊关联保持不变。
- 回滚旧程序前需另行处理切换后仅存在于新表的 Codex 轮次；本次不实现反向同步，也不迁移 Core Claude 的日志链路。

### Issue #1081：Core Codex 进度与 Supervisor 读取

- 新 Codex Run 以 `run.telemetry_started.v1` 标识读取切换。已有轮次或过程日志的历史 Run，以及 Claude Run，继续使用原读取路径。
- 迁移 131 增加 `agent_turns.progress_json`。完成轮次保存进度投影、命令观察时间与退出码、按发生时间聚合的文件变更事件数，以及最多 20 条近期摘要。命令统计沿用当前日志筛选的结果，文件统计保留事件次数，支持原有时间窗口与重复失败后成功的判断。
- 进行中数据保存在按数据库、Run 和轮次隔离的内存状态中。终态、错误、审批和中断以 `run.provider_fact.v1` 保存规范化字段与有界摘要，不保存 provider raw body。终态轮次摘要持久化成功后释放对应内存，重放已结束轮次不会覆盖原统计。
- Run 进度、活跃卡住观察、执行结果、Supervisor 近期进度和项目错误快照使用上述数据。进度摘要的 `source_event_id=0` 表示来自轮次投影，`source_ref` 保留 provider 引用，事实事件继续使用实际事件 ID。
- 本步骤继续双写既有 `issue.log`，以支持旧读取方。进程丢失后的进行中内存统计不可恢复时，只能读取已经持久化的轮次和事实。

### Issue #1082：Core Codex 轮次摘要展示

- 网页 Run 对话记录、手机 Run 时间线和 Work 时间线按 `core_run`、Codex、Run、Attempt 筛选已结束的 `agent_turns`，显示本轮输入、最后回复、命令/退出码/耗时和文件增删行数。没有适用摘要的旧 Run、Claude 和进行中轮次保留原读取路径。空摘要也不重新展示旧过程日志。
- 经用户确认，“进行中走内存总线不变”指保持当前实时实现：网页沿用现有会话/实时事件，手机仍由总线通知后增量读取 `issue.log`。本 Issue 不迁移实时链路。
- 已结束轮次以会话、轮次和 Attempt 身份替换旧过程条目；网页已结束尝试的摘要视图只读 Run 接口，不依赖原生会话在线。摘要接口分页保留旧字段，摘要分页的 `before_id` 可接受带 `summary:` 前缀的游标，旧 Run 保留数字游标。
- 新增可选 `turn_summary: {session_id, turn_id, node_id, available: false}`；完整过程入口隐藏，本次不实现原生会话按需读取。手机 SSE `run.state` 可选携带 `entry_ids`，供新客户端移除已被摘要替代的过程条目；旧客户端忽略该字段，重新打开时间线即可取得去重快照。

### Issue #1083：按需展开 Codex 原生轮次

- `GET /api/runs/:id/turns/:turnId/detail` 与 `GET /api/app/runs/:id/turns/:turnId/detail` 共用读取器。只接受属于该 Run 的已结束 Core Codex 轮次；可用 `session_id` 消歧，App 保留现有 Run 访问期限检查。完整 items 只在请求中返回，响应禁止缓存，不写中心数据库。
- 本机用现有 provider 的 `listSessionTurns(itemsView=full)` 逐页寻找目标轮次；远程使用 `sessions.turnDetail` RPC（版本 1），由所属节点执行同一读取器，不回退到中心读取远程会话。
- 结果区分节点离线、旧节点需升级、会话不存在/已删、轮次不存在、不支持读取、读取失败。不可用时返回机器名及说明，界面保留摘要并允许重试。摘要引用的 `available=true` 表示有按需读取入口，不保证原生会话仍在；旧 hub 的 `false` 继续隐藏入口。
- 网页复用会话消息、工具与 diff 组件；手机复用 Markdown、文字按钮与折叠输出。手机合同新增 `app.run_turn_detail.v1`，原生 items 保留字段；新客户端连接旧 hub 时保留旧摘要行为。Claude 不改。
- 测试先红后绿：原生读取 3 条、节点 RPC 1 条、Web API 3 条、网页展开 1 条、手机展开 1 条，共 9 条均先确认失败后通过。另补 App 访问控制/合同、网页成功展示、手机浅深主题 320px 完整输出测试。
- 验证：后端 `bun test src/providers/codex src/nodes src/http src/app --timeout 60000` 1156 通过；前端 `bun test` 1022 通过、build 通过；Flutter analyze 通过，完整测试 267 通过/1 跳过/2 既有失败（thread golden「25 交付卡划走中」day/night）。网页隔离夹具浅深 × 390/760/980px 检查，手机摘要与不可用提示浅深 golden 更新并通过。
- 既有检查失败保留：前端 lint 的 `RunCompletedTranscript.jsx` 两条 `react-hooks/preserve-manual-memoization`，用 HEAD 原文复测一致；后端 tsc 177 条既有诊断，本次文件无诊断；sourceSize 检查有 12 个未修改文件超限，本次后端文件均在限额内。不部署、不重启服务、不连 Mac mini；原生读取用本机 provider 夹具和节点处理器夹具验证，没有删除真实会话做试验。

### Issue #1084：Codex 过程日志与手机实时读取

- Codex 默认 `issue.log` 只保存规范化终态、错误、审批请求/结果、中断和用量。过程 `item/*`、delta、diff、状态通知等只进入实时总线与内存投影。用量保留最近一条，在事实边界或 flush 时写入；事实记录省略 `raw_payload` 和 provider `payload`，保留关联字段及 `run_event`。
- `XUANWU_RUN_LOG_DEBUG=1` 在 Runner Core 创建事件接收器时读取，恢复原 debug 全量事件路径及已有合并、采样、预算、附件机制。默认关闭，其他值均不启用；Issue 的 `issue_log_mode=debug` 单独设置不会恢复 Codex 过程落库。Claude 仍走原先按 Issue 模式选择的日志管线，不受此环境变量影响。
- 按本 Issue 已认证人类决定，将手机进行中时间线迁移纳入范围。复用原条目投影，按数据库、Run、Attempt、轮次在内存中维护最多 2000 个条目/轮次；首次 GET、SSE 更新及客户端重连读取同一内存状态。终态摘要事务提交后释放对应内存，SSE `entry_ids` 继续替换旧过程条目。启动恢复和已结束轮次重放也清理旧条目。客户端合同不变。
- 进度、Supervisor 的原裁剪回调保留为内存观察器，停止过程落库不改变统计；显式 memory 引用的记录也从日志落库中独立出来。验收卡、完成后对话记录和时间线继续使用轮次表。历史日志、裁剪/附件/投影实现及 `external_agent_turns` 均保留。
- 保守兼容偏差：#1081 明确把迁移前已开始且没有 `run.telemetry_started.v1` 的旧 Run 固定在旧读取器。此类 Run 恢复时沿用原日志写入直至结束，避免进度/Supervisor 丢失后续命令。新 Run 与已采用轮次遥测的 Run 执行本次默认事实过滤；不批量迁移或修改历史数据。
- Codex 同一夹具的 `issue.log` 行数为旧 normal 82、旧 debug 124、新默认 2、新 debug 124；新 debug 与旧 debug 的完整 payload 数组一致。手机首次读取、更新、重连和摘要替换，以及 Claude 路径均有回归覆盖。
- 运行中缓存随 Core 进程退出丢失，客户端重连同一 Core 可恢复当前条目。Core 重启后仍以已持久化轮次摘要和重新接入后的事件为准，不新增过程持久化副本。
- 验证记录：干净基线指定后端套件 1971 通过/0 失败；首批新增测试在改实现前 3 失败/1 通过，改后 4 通过/0 失败。完整后端套件 1977 通过/0 失败；最后补充无 item ID、终态重放和 SSE 检查后，受影响运行时、手机与 memory 测试 31 通过/0 失败；App 与 sessionObserver 等补充套件 108 通过/0 失败。tsc 仍有 177 条既有诊断，修改文件无诊断。sourceSize 的 `backend modules stay within their line budget` 仍因 12 个未修改文件超限失败，本次文件符合各自上限。
