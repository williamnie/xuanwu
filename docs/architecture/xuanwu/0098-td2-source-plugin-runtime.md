# TD-2：来源插件运行时与合同

- 状态：Draft
- 日期：2026-10-31
- 上游：ADR-XW-0098 第 2.4 节；TD-0 第 3 节、5.2；TD-1 第 3、5、10.1 节（本文按 TD-1 的事件要求定义合同）
- 相关：ADR-XW-0064（Channel 与 Connector 统一契约）、ADR-XW-0076（Health、Secret 引用与诊断）、`docs/design/remote-agent-plan.md`（远程节点）
- 状态合同：ADR-XW-0088；全部 `preview / not live-tested`，直到第 13 节对应步骤完成实测

## 1. 目标与范围

**目标**：玄武能安装、配置、启停"来源插件"，由插件持续收取用户本人渠道里的消息，规范化成 TD-1 要求的标准事件交给 Inbox；插件能按会话读历史；能在 Action Gate 批准后代发消息。插件可以跑在中心机器上，也可以跑在远程节点上（用户的钉钉 `dws` 只在 Mac mini 上授权）。

**本文负责**：

1. 插件的定位：与 ADR-0064 的 `event_source` / `external_target` 的关系，与现有 CLI connector、原生 channel 的边界。
2. manifest 格式。
3. 插件与宿主之间的协议：事件、游标、`history`、`send`、`auth`、`setup`。
4. 插件运行时：进程管理、重启、健康、限流、断档补拉。
5. 插件宿主位置：本机或远程节点。
6. 数据模型、设置与秘密、目录与安装。
7. 首批官方插件的要求与测试。

**不在本文**：会话档位与分拣（TD-1）；授权规则（TD-3）；插件中心页面（TD-5）；"联系我"复用插件发送（TD-6）。

## 2. 现状（已核）

| 现有部件 | 位置 | 能复用的 | 缺的 |
| --- | --- | --- | --- |
| CLI connector manifest `pi-cli-connector.v0` | `pi/intake/cliConnectorManifest.ts` | 命令模板校验（无 shell、`{{input.x}}`）、退出码合同、stderr 摘要、env 声明（禁止写值）、超时 | 只有"工具式"命令，必须有 `commands`；没有常驻、游标归宿主、history、send、setup、settings |
| CLI 运行器 | `pi/intake/cliToolRunner*.ts` | `buildAllowedEnv` 最小环境、秘密值脱敏、stdout 上限、超时 | 只支持一次性 JSON 输出，不支持 JSONL 流 |
| 注册表 | `pi/intake/cliConnectorProvider.ts` | 从配置目录加载 manifest、诊断 | 没有安装状态、启停、设置 |
| 原始事件入库 | `pi/intake/cliRawEventSync.ts` | 字段兼容映射、`dedupe_key` | 不认识会话、本人 |
| Connector 合同 | `integrations/channelConnectorContracts.ts`（ADR-0064） | `event_source` / `external_target` 种类；`InboundEnvelope`；`OutboundEnvelope`（必须带 `action_gate_ref`，authority 只能是确定性策略或人工批准）；`ConnectorHealth` 五态；`ConnectorCursor` | 没有任何实现在用它承载外部来源 |
| Secret | `security/secrets/*`（`secret://` 引用，钥匙串后端） | 插件设置里的秘密项 | — |
| 诊断 | `integrations/connectorDiagnostics*`（ADR-0076） | 健康与诊断展示 | 不认识插件 |
| 远程节点 | `nodes/*`，设计见 `remote-agent-plan.md` | 同一个 `xuanwu` 程序、节点主动连接、SSE 下行 + POST 上行、`req/res` + 带 `seq` 的事件流、断线缓冲与按 `ackSeq` 补发 | 只能跑 provider；明确"不提供任意命令执行通道" |

朱雀协议（`zhuque/src/sources.ts`、`plugins.ts`）已经在钉钉、飞书、Gmail 上跑过两周，本文以它为底稿，按玄武的合同和 TD-1 的要求修改。

## 3. 定位与边界

### 3.1 来源插件是什么

一个来源插件 = 一个目录：manifest + 几个薄脚本。它在 ADR-0064 的分类里同时是：

- `event_source`：收消息，产出 `InboundEnvelope`；
- `external_target`：代发消息，只接受带 `action_gate_ref` 的 `OutboundEnvelope`；
- 加上一个只读能力 `history`。

插件**只做渠道知识**：收、规范化、判断 `is_self`、维护渠道侧游标、读历史、发送。插件不调用 LLM，不做分拣，不决定动作。

### 3.2 与现有部件的边界

| 部件 | 关系 |
| --- | --- |
| 工具式 CLI connector（v0） | 保留，给 Pi 按需调用的工具用。一个插件的 manifest 可以同时声明 `source` 和 `commands`（第 4 节），两者走各自的路径 |
| 原生 channel（飞书机器人、Telegram，ADR-0064 `channel`） | **不迁**。它们是对话入口：用户本人对玄武说话，内容是指令（仍受 Action Gate 约束）。来源插件读到的永远是数据 |
| 飞书 | 拆分：机器人 = 原生 channel，不动；"以用户本人身份读写飞书消息" = 来源插件 `feishu-user` |
| `feishuIntakeBridge` | TD-1 第 12 节已定：本阶段不动 |
| `external_events` | 插件事件写入同一张表（TD-1 4.3 的新列），不另建事件表 |
| outbox / Action Gate | `send` 只是 outbox 的一个投递目标，不新增写路径 |

## 4. Manifest

### 4.1 版本

新版本 `pi-cli-connector.v1`，是 v0 的超集：

- `commands` 变为可选；
- 新增 `source`、`settings`、`requires`、`setup`、`auth.check` / `auth.login`；
- v0 manifest 继续按 v0 解析，行为不变。

解析器拆成 `parseConnectorManifest`（按 `manifest_version` 分派），v0 的校验函数原样复用。

### 4.2 结构（以钉钉为例）

```json
{
  "manifest_version": "pi-cli-connector.v1",
  "id": "dingtalk",
  "name": "钉钉",
  "kind": "cli",
  "version": "0.4.0",
  "description": "通过 dws 个人事件长连接接收单聊、@我 和指定群的消息；以用户本人身份读历史、代发。",
  "requires": [
    { "bin": "dws", "check": { "executable": "dws", "args": ["version"] },
      "install_doc": "https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli",
      "install": { "script": "https://raw.githubusercontent.com/DingTalk-Real-AI/dingtalk-workspace-cli/main/scripts/install.sh",
                   "env": { "DWS_NO_SKILLS": "1" } } }
  ],
  "setup": null,
  "auth": {
    "type": "custom",
    "check": { "executable": "bun", "args": ["auth.ts", "check"] },
    "login": { "executable": "dws", "args": ["auth", "login", "--device"] }
  },
  "settings": [
    { "key": "DWS_KINDS", "label": "监听范围", "type": "multi",
      "options": ["at-me", "all-direct", "all-group"], "default": ["at-me", "all-direct", "all-group"] },
    { "key": "DWS_GROUPS", "label": "另外监听的群", "type": "list", "default": [] },
    { "key": "DWS_SELF_ID", "label": "你的 openDingTalkId", "type": "text", "required": true,
      "role": "self_id" }
  ],
  "source": {
    "mode": "stream",
    "command": { "executable": "bun", "args": ["run.ts"] },
    "stop_grace_ms": 20000,
    "default_tier": { "direct": "triage", "group": "context_only" },
    "history": { "command": { "executable": "bun", "args": ["history.ts"] }, "timeout_ms": 30000 },
    "send": { "command": { "executable": "bun", "args": ["send.ts"] }, "timeout_ms": 30000,
              "idempotent": true },
    "catch_up": "history"
  }
}
```

### 4.3 字段规则

| 字段 | 规则 |
| --- | --- |
| `id` | `^[a-z0-9][a-z0-9._-]*$`，即 Inbox 的 `source`。宿主按插件 id 填事件的 `source`，**插件不能冒充别的来源** |
| `requires[]` | 检测程序在不在（可带检测命令） |
| `requires[].install` | 可选，`{npm}` 或 `{script, env?}`（只许 https）。页面据此给「安装」按钮：只在用户点了之后跑，托管执行者 403；装到 `~/.local`，不需要 root；装完现场检测能用才算成功。不写就只给 `install_doc` 链接 |
| `setup` | 可选；安装和升级时在插件目录里跑一次（如 `bun install --frozen-lockfile`），失败则安装失败。只能装插件目录里锁文件声明的依赖 |
| `auth.check` | 退出码 0 = 已授权。宿主只看退出码和脱敏后的首行输出 |
| `auth.login` | 交互式登录，输出（链接、设备码）脱敏后展示在页面上。凭据由插件背后的程序自己保管，玄武不读也不存 |
| `settings[]` | 类型：`text` / `list` / `select` / `multi` / `bool` / `secret`。值通过环境变量传给插件，不拼进命令行。`secret` 类型的值存 secret store，manifest 里不能有默认值 |
| `settings[].role` | 宿主认识的语义：`self_id`（本人 ID，可多个，供 TD-1 校验 `is_self`）。其余设置宿主不解析 |
| `source.mode` | `stream`（常驻）或 `poll`（定时跑一次） |
| `source.interval_ms` / `timeout_ms` | 仅 poll；间隔 10s ~ 1d，默认 300s |
| `source.stop_grace_ms` | 仅 stream；1s ~ 120s，默认 15s |
| `source.default_tier` | 插件建议的默认档位（TD-1 3.2 第 3 级），按 `chat_type` 给 |
| `source.history` | 可选，读会话历史 |
| `source.send` | 可选，代发。`idempotent: true` 表示插件会把幂等键传给下游，或自己记录发过的 id |
| `source.catch_up` | `none` / `history` / `cursor`：断档后怎么补（第 7.4 节） |
| 命令 | 一律 `{executable, args}`，复用 v0 的模板校验：无 shell 语法，参数不以 `-` 开头的用户值插入 |

### 4.4 校验细则（P1 实现时补定）

实现位置：`pi/intake/connectorManifest.ts`（分派）、`connectorManifestV1.ts`、`connectorManifestV1Source.ts`。上表没写明、由 P1 补定的规则：

- 必须至少声明 `source` 或 `commands` 之一；`commands` 出现时按 v0 规则校验（非空数组）。v1 的 `health` 可选，出现时按 v0 校验。`version` 可选，出现时为非空字符串。
- `source`、`auth.check/login`、`requires[].check`、`setup`、`history`、`send` 的命令没有输入字段，出现 `{{input.x}}` 即报错；用户数据只经 stdin / 环境变量传入（第 12 节第 7 条）。
- `setup` 的形状为 `null` 或 `{command, timeout_ms?}`，与 `history` / `send` 一致。各 `timeout_ms` 若声明了顶层 `timeout.max_ms`，不得超过它。
- `settings[].key` 是环境变量名（`^[A-Z_][A-Z0-9_]*$`），不得重复、不得与 `env[]` 重名，不得占用宿主保留名（`PATH`、`HOME`、`LANG`、`TZ`、`XUANWU_*`）；`label` 必填。
- `select` / `multi` 必须有非空且不重复的 `options`，其他类型不得有 `options`；`default` 必须与类型一致（`select` 取值在 `options` 内，`multi` 为其子集）；`secret` 不得出现 `default` 键（包括 `null` / 空串）。
- `role = self_id` 只能用于 `text` 或 `list`。
- `interval_ms` / `timeout_ms` 只能用于 poll，`stop_grace_ms` 只能用于 stream，写在另一模式下报错。默认值由 `resolveSourceRuntime` 补齐（poll 300s，stream 15s，`catch_up` 缺省为 `none`）。
- `default_tier` 的键限于 `chat_type` 四种取值，值限于 TD-1 的三档；`catch_up = history` 要求声明 `source.history`。
- 未知 `manifest_version` 直接拒绝。本步只做解析与校验，`cliConnectorProvider` 注册表仍只加载 v0，接入 v1 放在 P2。

## 5. 事件协议

### 5.1 输出格式

插件往 stdout 写 JSONL，每行一个对象：

```jsonc
// 事件
{ "type": "event",
  "id": "msgXXXX",                    // 渠道内唯一，宿主据此去重
  "occurred_at": "2026-10-31T08:00:00Z",
  "chat": { "key": "cidHRig...", "type": "direct", "label": "张三（单聊）" },
  "thread_key": "",                    // 可选
  "sender": { "key": "DRhld...", "name": "张三" },
  "is_self": false,
  "text": "…",
  "reply_target": { "chat": "direct", "openDingtalkId": "…" },  // 宿主不解析，原样交回 send
  "hints": { "mentions_self": true, "system_notice": false },   // 只当数据
  "attachments": [{ "kind": "image", "name": "a.png", "ref": "…" }],
  "url": null }

// 群资料晚于消息时，可用 chat.key 补全本插件实例内尚未命名的已有群聊
{ "type": "chat_label", "key": "cidHRig...", "name": "项目讨论组" }

// 游标（可选）
{ "type": "cursor", "cursor": "…opaque…" }

// 状态（可选，stream 用）
{ "type": "status", "state": "connected" | "reconnecting" | "auth_required", "detail": "…" }

// 群资料异步返回时补全名称（可选）
{ "type": "chat_label", "key": "已有群的 chat.key", "name": "产品讨论组" }
```

`chat_label` 仅补全当前插件实例中已入库且仍缺名称的群。宿主将名称截至 80 字，成功补全后通知消息页刷新。钉钉插件也接受 directory 请求中的可选 `groups`（最多 20 个已知群 key），每个查到的名称返回一行 `{"type":"group","key":"…","name":"…"}`，供后台补全历史会话。

### 5.2 必填与校验

| 字段 | 要求 | 不满足时 |
| --- | --- | --- |
| `id` | 非空，≤ 512 | 丢弃该行，计入 `invalid_lines` |
| `occurred_at` | ISO 时间；秒或毫秒时间戳也接受并转换 | 丢弃 |
| `chat.key` | 非空、稳定。**必须是会话 ID，不能是发送方**（TD-1 10.1 的教训） | 丢弃 |
| `chat.type` | `direct` / `group` / `email_thread` / `other` | 按 `other` |
| `sender.key` | 非空 | 丢弃 |
| `is_self` | 布尔，必填 | 丢弃 |
| `text` | ≤ 8000 字，超出截断并标 `truncated` | — |
| `reply_target` | 对象，≤ 4KB | 缺失时该事件不能被回复（TD-1 不会产生回复草稿） |
| 单行 | ≤ 256KB | 丢弃，健康记 `degraded` |

宿主做的事：

1. 按插件 id 填 `source`，`dedupe_key = id`。
2. **再校验 `is_self`**：`sender.key` 在 `self_id` 设置里时强制为真（插件说假、宿主说真，以真为准，并记诊断）。
3. 转成 ADR-0064 的 `InboundEnvelope`（`event_type = "message"`），交给 TD-1 的 `inboxIngest`。
4. `trust_level` 固定为 `untrusted`。

### 5.3 游标

- **poll**：宿主把上次保存的游标通过环境变量 `XUANWU_CURSOR` 传入；只有进程**成功退出**时，才保存本次输出的最后一个游标。失败时本次事件仍入库（靠去重防重复），游标不前进。
- **stream**：游标行表示"在它之前的事件都已输出"。宿主在把它之前的事件**写入数据库之后**再保存游标。重启时同样通过 `XUANWU_CURSOR` 传入，渠道支持断点续传的插件据此续传。
- 游标对宿主是不透明字符串，≤ 4KB，按 ADR-0064 `ConnectorCursor` 存（`connector_id`、`scope = 插件实例`、`position`）。

### 5.4 本人发出的消息与回声

- 本人在其他客户端发的消息：`is_self = true`，归到它所在会话的 `chat.key`（不是本人自己的"会话"）。
- 玄武经 `send` 代发的消息，渠道会再推回来，同样是 `is_self = true`。宿主用 `send` 回执里的 `provider_message_ref` 匹配，给这条事件标 `origin = xuanwu_sent`，TD-1 的影子评测不把它当作"用户本人回复"。

## 6. history 与 send

### 6.1 history

- 调用：stdin 写一行 `{"chat": {...}, "reply_target": {...}, "start": ISO, "end": ISO, "limit": 1..100}`。
- 输出：同 5.1 的事件行，**包含本人发的**，`is_self` 必须正确。
- 宿主处理：按 `id` 去重写入 `external_events`。来自 history 的事件标 `origin = history`，在 TD-1 里一律是 `inbox_status = context`；只有第 7.4 节的断档补拉才会把它们标为 `pending`。
- 退出码非 0 或超时：本次失败，TD-1 退回只用本地记录。

### 6.2 send

- 只由 outbox 投递器调用，输入必须来自 ADR-0064 的 `OutboundEnvelope`：带 `action_id`、`idempotency_key`、`action_gate_ref`，authority 是 `human_approval`（第一版只可能是这个，见 TD-0 D6）。
- stdin：`{"idempotency_key": "...", "reply_target": {...}, "text": "...", "quote_ref": "..."}`。
- stdout：最后一行 `{"type": "receipt", "provider_message_ref": "..."}`（可选）。
- 退出码：`0` 已发出；`3` 结果未知；其他是没发出去。**超时按结果未知处理。**
- **结果未知绝不重发**（与 OCS 铁律一致）：outbox 标 `unknown`，进 Attention，由用户确认。
- 没发出去的：按 outbox 现有重试策略，最多 2 次，幂等键不变。
- 文本上限 2000 字；内容经 stdin 传，不进命令行。

## 7. 运行时

### 7.1 组件

```
PluginCatalog ─ 发现官方插件与本地插件，解析 manifest
PluginRegistry ─ 安装状态、设置、启停（数据库）
PluginSupervisor ─ 每个已启用插件一个实例：起进程、读输出、重启、健康
PluginHost（接口）
  ├─ LocalPluginHost ─ 在中心机器上起进程
  └─ NodePluginHost ─ 经远程节点起进程（第 8 节）
SourceEventSink ─ 校验、转 InboundEnvelope、交给 TD-1 inboxIngest、推进游标
```

新目录 `backend-ts/src/integrations/sourcePlugins/`。挂在 `runtime/core.ts`，只在 `core` 角色运行。

### 7.2 进程规则

| 项目 | 规则 |
| --- | --- |
| 工作目录 | 插件目录 |
| 环境 | 复用 `buildAllowedEnv`：只给 `PATH`、`HOME`、`LANG`、`TZ`，加插件设置和 `XUANWU_CURSOR`、`XUANWU_SOURCE`。不给玄武的任何环境变量和凭据 |
| 进程组 | 独立进程组（detached），停止时整组处理 |
| 停止 | 关 stdin → 给进程组发 SIGTERM → 等 `stop_grace_ms` → SIGKILL。长连接客户端要靠正常退出去服务端取消订阅，直接 kill 会留下脏订阅（朱雀踩过） |
| stderr | 一直读走（不读会塞满管道卡住插件），只保留最后 4KB，脱敏后进健康信息 |
| 单实例 | 同一插件实例同时只有一个进程；poll 上一次没结束时跳过本次 |
| 限流 | 每插件 50 条/秒，超出的行丢弃并标 `degraded`；用于防插件失控，不是业务限流 |

### 7.3 重启与健康

- stream 进程退出：退避重启 5s → 15s → 1min → 5min（上限），连续稳定运行 10 分钟后退避清零。
- 1 小时内重启 ≥ 10 次：停止重启，状态 `failed`，进 Attention。
- `auth.check` 失败或插件输出 `status: auth_required`：停止重启，状态 `failed`（原因 `auth_required`），页面给出登录入口。
- 健康映射到 ADR-0064 的五态：

| 状态 | 条件 |
| --- | --- |
| `disabled` | 未启用 |
| `healthy` | 进程在运行（stream）或最近一次成功（poll），且没有降级条件 |
| `degraded` | 有无效行、限流丢弃、stderr 报错，或 history / send 最近失败 |
| `disconnected` | 进程退出正在退避重启，或节点离线（第 8 节） |
| `failed` | 重启熔断、未授权、依赖缺失 |

- 健康经 ADR-0076 的诊断接口暴露，复用 `ConnectorDiagnosticsPanel` 的数据形状。

### 7.4 断档补拉

stream 插件在进程重启、节点离线期间会漏消息。按 `source.catch_up` 处理：

| 取值 | 做法 |
| --- | --- |
| `cursor` | 渠道支持按游标续传，插件自己补，宿主不做额外工作 |
| `history` | 宿主记录断档区间 `[断开时间, 恢复时间]`。恢复后，对最近 7 天有消息的会话（上限 50 个）逐个调 `history`，补回区间内的消息。补回的他人消息标 `pending`、进入分拣；本人消息标 `context` |
| `none` | 只记断档，在 Inbox 页面上提示"某段时间可能漏收" |

钉钉 `dws event +listen-im` 是否支持续传未核实（第 14 节），先按 `history` 实现。

### 7.5 实现补充（P2–P3 补定）

实现位置：`integrations/sourcePlugins/`（`pluginCatalog`、`pluginRegistry`、`pluginSupervisor`、`pluginRun`、`localPluginHost`、`sourceEventSink`、`pluginHealth`、`pluginLines`、`pluginEnv`、`sourcePluginRuntime`），迁移 `097_source_plugins`，启动挂在 `runtime/sourcePlugins.startup.ts`（由 `core.ts` 调用，`core` / `all` 角色才会走到；不阻塞 core 启动）。上文没写明、由实现补定的规则：

- 插件目录里的 manifest 文件名固定为 `manifest.json`，目录名必须等于 manifest `id`；同 id 时官方插件优先，本地插件被跳过并记诊断。
- 设置值经环境变量传入的编码：`text` / `select` / `secret` 原样，`bool` 为 `true` / `false`，`list` / `multi` 为 JSON 字符串数组。`secret` 设置只接受 `secret://` 引用，启动插件时经 SecretService 解析，只进子进程环境。
- 游标（对 5.3 的加严）：一次运行里只要有行因限流被丢弃、或校验通过的事件入库失败，本次运行之后的游标都不再保存，让重启 / 下次 poll 从旧游标续传、靠去重补回；无效行和超长行是插件自身问题，重放也不会变好，不阻塞游标。
- poll 未声明 `timeout_ms` 时默认 10 分钟；超时走停止序列（grace 5s），按失败处理。poll 失败（非 0 退出、超时）记 `degraded`，下一次成功运行恢复 `healthy`。
- stream 进程任何退出（包括退出码 0）都按退避重启；`degraded` 条件在 stream 下 10 分钟内有效，poll 每次运行开始时清空。stderr 出现 `error` / `fatal` / `panic` / `exception` / `traceback` 记为 stderr 报错。
- 主进程退出后，宿主对其进程组补发 SIGKILL，清理插件遗留的子进程。
- manifest 命令为 `bun` 且宿主自身跑在 bun 上时，直接用宿主的 bun（不依赖最小环境里的 PATH，版本一致）。编译后的二进制部署（P7）需核对插件用哪个 bun。
- `failed`（熔断、`auth_required`、依赖缺失）写入 `pi_guardian_alerts`（`alert_type = source_plugin_failed`，`run_group_id = source-plugin:<实例 id>`），由现有 Attention 投影展示。健康快照写 `source_plugins.health_json`，形状为 ADR-0064 `ConnectorHealth` 加计数器、stderr 尾部、最近退出等诊断字段；接入 ADR-0076 诊断面板与插件中心页面在 TD-5。
- 安装、启停、设置、重启、登录的 HTTP 入口为 `http/settings/sourcePluginsApi.ts`（`/api/source-plugins`，TD-5 F3 补齐，见 TD-5 第 10 节 F3 实现说明）；升级仍只在启动时自动做，卸载与改宿主暂无 HTTP 入口。启动时对已安装实例做版本同步（10 节升级规则），再启动已启用的 `host = local` 实例；`node:*` 实例跳过并记诊断（P6）。
- `jsonl-file`：`poll`，间隔 60s；设置 `JSONL_FILE`（路径）、`JSONL_REPLAY_SPEED`（0 = 一次读完；> 0 时按相邻事件 `occurred_at` 间隔 / 倍速等待，单次上限 60s）、`JSONL_SELF_IDS`（`role = self_id`）。游标 `line:<已处理行数>`，文件变短时从头读；非 JSON 行写 stderr 后跳过，文件里 `type` 不是 event 的行忽略。

### 7.6 实现补充（P4、P8 补定）

实现位置：`pluginActions.ts`（history / send 一次性进程）、`pluginOutbox.ts`（outbox 入队与投递）、`pluginGaps.ts`（断档与补拉）、`db/repositories/sourcePluginOutbox.ts`，迁移 `098_source_plugin_delivery`。上文没写明、由实现补定的规则：

- `external_events` 新增 `origin` 列：`''` 实时推送、`history` history 读回（含断档补拉）、`xuanwu_sent` 代发回声。回声与 history 同时成立时取 `xuanwu_sent`。
- history / send 经 `PluginHost` 起进程（独立进程组，超时走停止序列，宽限 5s），请求只经 stdin。history 输出里的游标、状态行忽略；单次最多处理 1000 行。history、send、补拉失败分别记 `history_failed` / `send_failed` / `catch_up_failed`，进入 `degraded`。
- outbox 复用 `sync_outbox`，`operation_kind = source_plugin_send`，`dedupe_key` = 信封 `idempotency_key`（同来源唯一，重复入队返回已有行），`payload_json` 存完整 `OutboundEnvelope`，`max_attempts = 3`（首次 + 2 次重试，冷却沿用 outbox 默认 10s）。入队和投递前都校验：ADR-0064 合同、`authority = human_approval`、`operation = message.send`、`connector_id` = 插件实例 id、`reply_target` 为对象、文本非空且 ≤ 2000 字。
- send 结果分类（对 6.2 的细化）：退出码 0 → `sent`（`provider_request_ref` = 回执 `provider_message_ref`，可为空）；3 或超时 → `unknown`；**非宿主发起的信号终止也按 `unknown`**（进程可能已发出）；进程没能启动、插件未运行、无 send 能力 → 没发出去（可重试）；其他退出码 → 没发出去。
- `unknown`：outbox 标 `unknown`（不可被认领），写 `pi_guardian_alerts`（`alert_type = source_plugin_send_unknown`，`run_group_id = source-plugin-send:<outbox id>`），`attention_ref` 指向该告警。用户经 `confirmSourcePluginSend` 确认为已发（可附消息 id 补标回声）或未发（标 `failed`），两者都不重发并关闭告警；要重发须走新的批准与幂等键。宿主在投递中途退出、行停在 `sending` 的，下次启动时同样转为 `unknown`。
- 回声标记两条路径：事件入库时回执已存在 → 直接标 `xuanwu_sent`；回声先于回执入库 → 拿到回执后对同来源同 id 的事件补标。
- 投递循环挂在 `SourcePluginRuntime`，默认每 5s 一轮，进程内同时只跑一轮；Action Gate 批准后生成信封并调用 `enqueueSourcePluginSend` 的入口在 TD-1 / TD-3 接入。（2026-11-01 已接入：用户在待我处理发送 Inbox 回复草稿 → 用户批准的 `message.reply_send` 执行时入队，见 TD-5 F4 实现说明。）
- 断档：只对 stream 且 `catch_up ≠ cursor` 记录。进程任何退出（崩溃、停用、熔断）开区间，下次起进程闭区间；宿主异常退出时，若持久化健康仍为"运行中"，以那次快照时间为断开时间。`gap_json` 最多保留 50 条。
- 补拉（`catch_up = history`）：重新起进程后等 30s（给插件连上的时间）再跑；会话为最近 7 天有消息的会话，按 `chat_key` 合并（同会话不同话题只拉一次），最近优先，上限 50 个，每次 `limit = 100`。窗口为 `[断开 − 60s, min(恢复 + 60s, 补拉时刻)]`，且不早于 7 天前（整段早于 7 天的区间直接视为补完）。
- **对 7.4 的细化**：补回的他人消息**仍按档位**决定是否 `pending`（`context_only` 的群不会因补拉进入分拣），且只有 `occurred_at` 落在窗口内的才可标 `pending`，插件多返回的窗口外旧消息只当上下文。本人消息一律 `context`。
- 补拉全部会话成功 → 删除该区间；有失败 → 保留并累计次数，下次重新起进程时重试，3 次后标 `abandoned`（只作提示）。`catch_up = none` 的区间只记不删，供 Inbox 页面提示。
- 已知限制：单个会话在一个断档里超过 100 条只能补回最近 100 条（不翻页）；断档期间才出现的新会话补不回（不在"最近 7 天有消息"里）。

## 8. 插件宿主位置：本机或远程节点

### 8.1 为什么要支持节点

用户的 `dws` 只在 Mac mini 上授权。渠道 CLI 的登录态和机器绑定是常态（`lark-cli`、Gmail 回环 OAuth 也是），所以插件必须能跑在"有登录态的那台机器"上，事件回到中心。

### 8.2 做法

复用远程节点（`remote-agent-plan.md`）的连接，不另起连接：

- 节点与中心是同一个 `xuanwu` 程序，**官方插件随程序一起发布**，节点本地就有插件文件，中心不往节点推代码。
- 插件实例记录宿主：`host = "local"` 或 `host = "node:<node_id>"`。
- 节点协议新增 `req` 方法：`plugin.start`（带插件 id、版本、设置、游标）、`plugin.stop`、`plugin.history`、`plugin.send`、`plugin.auth_check`、`plugin.status`。
- 插件输出作为 `event` 流上报，`runRef = "plugin:<实例 id>"`，沿用 `seq` 与 `ackSeq` 补发机制。节点断线期间事件缓冲在节点上（上限 8MB），重连后补发；超出上限时丢最旧的事件，标断档，由 7.4 补拉。
- 中心负责校验与入库（第 5.2 节），节点只转发原始行。
- 秘密类设置随 `plugin.start` 下发，只在节点进程内存里，不写节点磁盘。
- 节点离线：实例状态 `disconnected`；`send` 不可用（outbox 标失败，可重试）；`history` 不可用（TD-1 退回本地记录）。

### 8.3 节点的安全边界

`remote-agent-plan.md` 明确"节点不提供任意命令执行通道"。来源插件不能破坏这一点：

- 节点只运行**随程序发布的官方插件**，按插件 id 和版本匹配本地文件。本地自定义插件只能在中心本机运行。
- 节点配置新增 `allowedPlugins`（默认空 = 拒绝所有插件），必须显式写 `["dingtalk"]` 才能在该节点上跑钉钉插件。
- 中心下发的只有插件 id、设置值和游标，不下发命令行。

## 9. 数据模型

### 9.1 `source_plugins`（新表）

```sql
create table if not exists source_plugins (
  id text primary key,                      -- 实例 id，第一版 = 插件 id（每个插件一个实例）
  plugin_id text not null,
  version text not null,
  origin text not null,                     -- catalog | local
  host text not null default 'local',       -- local | node:<node_id>
  enabled integer not null default 0,
  settings_json text not null default '{}', -- 非秘密设置
  secret_refs_json text not null default '{}', -- key → secret://...
  cursor text not null default '',
  health_json text not null default '{}',
  gap_json text not null default '[]',      -- 未补齐的断档区间
  installed_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
```

每个插件第一版只允许一个实例（一个钉钉账号）。多账号以后再说，表结构已留了 `id` 与 `plugin_id` 分开。

### 9.2 审计

以下操作写入现有审计（`pi_action_events` 或 settings 审计，二选一，实现时以现有 settings 审计为准）：安装、升级、卸载、启用、停用、修改设置（秘密只记"已修改"）、修改宿主、登录发起。

### 9.3 本人身份

`role = self_id` 的设置值就是该来源的本人 ID 列表。TD-1 的 `inboxIngest` 通过 `PluginRegistry.selfIds(source)` 读取，不另存。

## 10. 目录、安装与升级

- **官方目录**：源码启动读取仓库 `backend-ts/plugins/<id>/`；编译后读取 `<可执行文件绝对路径>.source-plugins/<id>/`，随程序发布，代码审查过。构建与 release 打包通过 `scripts/stage-source-plugins.sh` 复制运行文件（排除测试），部署、升级和回滚同步这份资源；与 PI 的 `plugins/` 目录独立。首批：`dingtalk`、`feishu-user`、`gmail`、`jsonl-file`。
- **本地插件**：数据目录 `plugins/<id>/`，页面上标"未经审查"，只能在中心本机运行。
- **安装**：校验 manifest → 检测 `requires` → 跑 `setup` → 写 `source_plugins`（默认不启用）。
- **升级**：官方插件随程序升级。版本变化时，重跑 `setup`；已启用的实例停止后用新版本启动；设置按 key 保留，新增的 key 取默认值，删除的 key 丢弃并记审计。
- **卸载**：停止、删除实例记录；已入库的事件不删。

## 11. 首批官方插件

| 插件 | 来源 | 必须修改的地方 | 测试 |
| --- | --- | --- | --- |
| `dingtalk` | 朱雀 `plugins/dingtalk` | `chat.key` 用 `conversation_id`（TD-1 10.1 的 bug）；单聊的 `reply_target` 保存对方 openDingtalkId，与会话 key 分开；输出改为 5.1 格式；"联系我"相关的 `owner` 逻辑移出（TD-6 再定） | 用录制的 dws 输出做映射单测：本人单聊消息归到原会话、群消息、引用、合并转发、撤回与已读被丢弃 |
| `feishu-user` | 朱雀 `plugins/feishu` 的"本人身份"那半 | 去掉机器人路径（留给原生 channel）；跳过用户与机器人的单聊（那里的话是对话入口）；`+messages-search` 的索引延迟按朱雀做法多拉 5 分钟 | 映射单测；跳过机器人单聊的测试 |
| `gmail` | 朱雀 `plugins/gmail` | `chat.key` = 线程 ID；`is_self` 按发件人是否为本人地址；输出改格式 | 映射单测：线程归并、本人发出的邮件 |
| `jsonl-file` | 朱雀 `plugins/jsonl-file` | 直接按 5.1 格式读文件；支持虚拟时钟回放（TD-1 10.3） | 作为所有运行时测试的夹具 |

插件脚本继续用 Bun（玄武本身就跑在 Bun 上，节点也是同一个程序，不增加依赖）。

### 11.1 实现补充（P5 补定：`dingtalk`）

实现位置：`backend-ts/plugins/dingtalk/`（`manifest.json`、`map.ts` 纯函数、`run.ts` / `history.ts` / `send.ts` 薄脚本），测试 `map.test.ts`（映射）与 `dingtalkPlugin.test.ts`（假 dws 经宿主跑通 stream / history / send）。`backend-ts/tsconfig.json` 的 `include` 加入 `plugins/**/*.ts`，插件脚本也受类型检查。上文没写明、由实现补定的规则：

- `chat.key` = dws `conversation_id`；缺 `conversation_id` 的消息丢弃并写 stderr，**不退回用发送方**。`sender.key` = `sender_open_dingtalk_id`，缺失时用 `name:<昵称>`（此时不可能被认成本人）；两者都缺丢弃。时间认不出丢弃（不再像朱雀那样用当前时间）。
- `chat.type` 按订阅定：`all-direct` → `direct`，`at-me` / `all-group` / 指定群 → `group`；`at-me` 订阅的事件带 `hints.mentions_self = true`。引用、合并转发并入 `text`（格式沿用朱雀），并在 `hints` 标 `quoted` / `forwarded_count`。
- 丢弃的非消息事件：`type` 含 `recall`、`read`（或带 `reader_open_dingtalk_id`）、`reaction` / `emotion`，以及没有 `content` 的事件。
- `reply_target`：群 `{chat: "group", conversationId}`；单聊 `{chat: "direct", openDingtalkId: <对方>, conversationId}`。本人在单聊里发的消息，回复目标取本进程里该会话先前见过的对方（只在内存，重启后要等对方再发一条）；没见过就不给 `reply_target`、`chat.label` 留空——宿主 upsert 时空值不覆盖已有的回复目标和 label，所以不会把会话的回复目标改成本人。
- `DWS_SELF_ID` 是单个 `text`（宿主 `selfIds` 对 `text` 不拆分），插件据此标 `is_self`，宿主按 5.2 再校验。
- history：群按 `chat.key` 读（`--group=`），单聊按 `reply_target.openDingtalkId` 读（`--open-dingtalk-id=`）；单聊没有对方 ID 时 history 失败（宿主退回本地记录）。输出的会话、`reply_target` 取请求里的；`recalled` 的消息跳过。请求不合法退出码 2，dws 失败或输出不是 JSON 退出码 1。
- send：`--conversation-id=` / `--open-dingtalk-id=`、`--content=`、`--idempotency-key=` 一律 `--flag=value`；ID 与幂等键限 `^[A-Za-z0-9][A-Za-z0-9_:+=/.$-]*$`、≤ 256。`quote_ref` 暂不使用。退出码：dws 成功 → 0（receipt 的 `provider_message_ref` 取 dws 输出里的 `messageId` / `message_id` / `openMessageId` / `msgId`，找不到为空）；dws 被信号终止 → 3；请求不合法 → 2；dws 起不来或非 0 退出 → 1（没发出去，宿主按原幂等键重试）。
- 第 12 节第 7 条约束的是宿主 → 插件的命令行；插件 → dws 时消息内容只能经 `--content=` 进 dws 的参数（dws 是否支持从 stdin 读内容待 P7 核实）。
- 待 P7 实测核对：单聊事件是否都带 `conversation_id`、本人消息是否出现在 `+listen-im`、撤回 / 已读事件的实际 `type`、`+chat-messages` 的 `messageId` 是否与事件的 `message_id` 一致（决定 history 与实时事件能否按 id 去重）、send 输出里消息 id 的字段名。

### 11.2 实现补充（P9 映射部分：`feishu-user`、`gmail`）

实现位置：`backend-ts/plugins/feishu-user/`、`backend-ts/plugins/gmail/`（`manifest.json`、`map.ts` 纯函数、`run.ts` / `history.ts` / `send.ts` / `auth.ts` 薄脚本；`lark.ts`、`gmail.ts` 为 I/O），测试 `map.test.ts`（映射，构造样本）与 `feishuUserPlugin.test.ts`（假 lark-cli 经宿主跑通 poll / history / send）、`gmailPlugin.test.ts`（本机假 Gmail API 跑 run / send）。真实登录与实测未做，留到 P9 实测。上文没写明、由实现补定的规则：

**`feishu-user`**

- `poll`，间隔 60s、超时 120s，`catch_up = cursor`。飞书不给个人推送，朱雀里本人那条路本来就是定时拉；去掉机器人长连接后不再需要常驻进程。游标为本次窗口结束时间（ISO），时间窗为 `[游标 − 5 分钟, 现在]`（`+messages-search` 索引延迟，朱雀做法），最多往回 24 小时；首次运行只拉最近一个间隔。任一次搜索失败以 1 退出，游标不前进。
- 只走 `--as=user`：搜索（`im +messages-search`）、history（`im +chat-messages-list`）、send（`im +messages-send`）。机器人路径（`event consume`、`+messages-reply --as bot`、「联系我」、`FEISHU_BOT` / `FEISHU_OWNER_OPEN_ID` 设置）全部去掉。
- `chat.key` = 飞书 `chat_id`（单聊也是 `oc_` 会话 ID），`chat.type` 按 `chat_type`：`p2p` → `direct`，否则 `group`；`thread_key` = `thread_id`（有时）。`sender.key` = 发送方 open_id，缺失时 `name:<名字>`。`reply_target = {chat_id}`，以本人身份发回原会话。本人在单聊里发的消息 label 用对方名字，没有就留空（宿主不覆盖已有 label）。
- **跳过与机器人的单聊（失败即关闭）**：飞书 open_id 按应用区分，玄武机器人与 lark-cli 不是同一个应用时，插件无法从 open_id 认出玄武机器人，所以单聊不按"认不出机器人就当真人"处理，而是**确认对方是真人才收**。插件维护单聊分类账（`~/.config/xuanwu-feishu-user/chats.json`，0600，跨次运行累积，各保留最近 5000 个；读不出当空账）：
  - 机器人单聊（永不输出，整段跳过）：设置 `FEISHU_BOT_CHATS` 里的会话（`chat_id` 不按应用区分，配置后连本人发给机器人、它还没回的话也挡住）；对方 open_id 等于 lark-cli 应用自身机器人 open_id（`/open-apis/bot/v3/info`）的会话；出现过 `sender_type` 为 `app` / `bot` 的发言的单聊（玄武机器人一回话即被认出并记住）。机器人单聊判定优先，且不可被之后的发言改回真人。
  - 真人单聊（可输出）：出现过对方发言（`sender_type = user`、发送方不是本人）的单聊。机器人单聊里除本人外只有机器人，不会出现别的真人用户，这是正向确认。分类在映射之前用本轮全部结果更新，同一轮里机器人的回话也能挡住本人更早的话。
  - 都不是（只有本人的发言，或对方发言缺 `sender_type`）：消息不输出（stderr 计 `unconfirmed_direct`），等对方说话后再收。代价：本人先开口、对方还没回的新单聊，本人那几句不进实时流（之后可经 history 读回当上下文）。`FEISHU_BOT_CHATS` 仍建议填，但不填也不会把机器人单聊收进来。
  - 实时搜索只收 `sender_type = user` 的发言（缺字段也不收，与朱雀一致），机器人 / 应用发言（含玄武机器人在群里的话）跳过；history 保留它们当上下文，`hints.sender_type` 标出。
- 本人识别：设置 `FEISHU_SELF_OPEN_ID`（`role = self_id`，`text`）；留空时插件用 `lark-cli auth status` 的当前用户，但宿主无法再校验，页面应提示填上。
- 同一条消息出现在多个搜索范围（`at-me` 与 `all-group`）只输出一次，任一范围是 `at-me` 就标 `hints.mentions_self = true`。删除的、空的、缺 id / 会话 / 发送方 / 时间认不出的消息丢弃（不再用当前时间顶上）；非文本消息正文为 `[<msg_type> 消息]`。
- history：按 `chat.key` 读；结束时间放宽 1 分钟（输出时间只精确到分钟）；单页上限 50，`limit > 50` 时只读最近 50 条（能否翻页待实测）；输出最多 `limit` 条。请求不合法退出码 2，lark-cli 失败 1。
- send：正文经 stdin（`--text=-`），不进命令行；幂等键交给飞书（≤ 50 字符，超长或含不安全字符时用 `xw-` + SHA-256 前缀，同键稳定）。退出码：lark-cli 0 → 0；4（网络）/ 5（内部错误）/ 被信号终止 → 3；其他 → 1；请求不合法或关闭了 `FEISHU_SEND_AS_USER` → 2。
- `auth.check` 为 `bun auth.ts check`（`lark-cli config show` + `auth check --scope=…`），`auth.login` 先建应用（未配置时）再以本人身份登录，不再配置机器人。

**`gmail`**

- `poll`，间隔 120s、超时 120s，`catch_up = cursor`，`default_tier = {email_thread: triage}`，不提供 history（TD-1 退回只用本地记录）。游标为已读到的最新邮件时间（秒，只前进）；搜索 `(<GMAIL_QUERY>) after:<游标 − 300>`，开着 `GMAIL_INCLUDE_SENT`（默认开）时另搜 `in:sent after:…`，每个搜索最多 200 封；首次只拉最近一天。
- `chat.key` = `threadId`，`chat.type = email_thread`，`chat.label` = 去掉 `Re:` / `Fwd:` / `回复：` / `转发：` 等前缀的主题（线程内稳定），无主题为「（无主题）」。缺 `threadId` 的邮件丢弃，**不退回用发件人**；朱雀按对方地址积累的 `from:<地址>` 去掉。
- `sender.key` = 发件人地址（小写）。`is_self`：发件人在本人地址里（登录账号地址 + 设置 `GMAIL_SELF_ADDRESSES`，`role = self_id`，`list`，小写比较），或邮件带 `SENT` 标签（经别名 / send-as 发出时 From 可能不在列表里；只会把假改成真，符合第 12 节第 3 条）。宿主校验按 `sender.key` 精确比较，所以 `GMAIL_SELF_ADDRESSES` 要填小写。
- `reply_target = {threadId, messageId（Message-ID 头）, subject, to}`：他人来信 `to` 取 `Reply-To`，否则 `From`；本人发出的取 `To` / `Cc` 里第一个不是本人的地址，没有（如发给自己）则不给回复目标。
- 草稿、垃圾邮件、已删除（`DRAFT` / `SPAM` / `TRASH`）不输出。正文优先 `text/plain`，否则 HTML 转文字；`text = 主题 + 空行 + 正文`，超过 8000 字由插件截断并标 `hints.truncated`；`hints.labels` 为 Gmail 标签；`url` 指向该线程。去掉朱雀的 【朱雀】前缀 / owner / 「联系我」逻辑（TD-6 再定）。
- send：回到原线程（`threadId`），主题加 `Re:`，带 `In-Reply-To` / `References`；收件地址校验为单个邮箱、头部去换行防注入。Gmail 没有幂等键：插件把发成功的幂等键与消息 id 记在 `~/.config/xuanwu-gmail/state.json`（0600，最近 500 条），同键再来直接回成功并给原消息 id。退出码：发出 → 0（receipt 为 Gmail 消息 id，回声邮件经 `in:sent` 拉回时 id 相同，可按 7.6 标 `xuanwu_sent`）；服务端明确拒绝或没登录 → 1；网络错误（请求可能已发出）→ 3；请求不合法 → 2。
- 凭据归插件：令牌在 `~/.config/xuanwu-gmail/token.json`（0600），OAuth 客户端文件由 `GMAIL_CLIENT_FILE` 指定（默认 `~/.config/xuanwu-gmail/client.json`）。`auth.check` 只看本机令牌是否齐全、**不联网**：宿主做授权检查时只给最小环境（7.5，不含插件设置），过期的 access token 由 run / send 用 refresh token 刷新，refresh 失败时 run 以 1 退出。
- 待 P9 实测核对：飞书 `+messages-search` / `+chat-messages-list` 的字段（`chat_partner`、`sender.sender_type`、`thread_id`、时间格式；尤其是本人与机器人单聊里机器人的回话是否被搜出且 `sender_type` 为 `app`，否则这类单聊只靠 `FEISHU_BOT_CHATS` 或一直停在"未确认"）、`+chat-messages-list` 能否翻页、`+messages-send` 回执字段；Gmail `after:` 的边界与回声邮件 id 是否与 send 返回的 id 一致。

## 12. 安全不变量

1. 插件进程拿不到玄武的任何凭据；它的渠道凭据由它自己的 CLI 保管。
2. 插件不能冒充其他来源；`source` 由宿主按插件 id 填。
3. `is_self` 只能被宿主从假改成真，不能从真改成假（宁可多当上下文，也不把本人的话当外部消息分拣）。
4. `send` 只接受带 `action_gate_ref` 的投递；结果未知不重发。
5. 节点只运行官方插件，且必须在 `allowedPlugins` 里。
6. 插件输出全部是不可信数据；`hints` 只供分拣参考，不改变授权。
7. 命令行里不出现用户数据和秘密，全部经 stdin 或环境变量传入。

## 13. 实施步骤

| 步 | 内容 | 验收 | 依赖 |
| --- | --- | --- | --- |
| P1 | manifest v1 解析与校验，v0 兼容 | v0 现有测试不回归；v1 校验各分支有单测 | — |
| P2 | `jsonl-file` 插件 + `LocalPluginHost` + `PluginSupervisor`（poll） + `SourceEventSink` | 回放数据经插件入库，结果与 TD-1 S3 直接入库一致 | P1、TD-1 S3 |
| P3 | stream 模式：长驻、停止序列、重启退避、熔断、限流、健康 | 用假插件测试：崩溃重启、SIGTERM 不退时 SIGKILL、无效行、超限行 | P2 |
| P4 | `send`、`history`、回声标记、outbox 接入 | 假插件测试：退出码 0 / 3 / 1 / 超时四种分支；结果未知不重发 | P3 |
| P5 | `dingtalk` 插件移植与映射测试 | 第 11 节的测试通过 | P1 |
| P7 | 部署到 Mac mini（中心所在机器），本机实测钉钉：收、本人消息归属、history、断线续传能力（send 暂不实测） | 实测记录写入本文第 15 节，状态改为 `tested` | P4、P5 |
| P8 | 断档补拉（7.4） | 停插件 10 分钟期间发的消息被补回并进入分拣 | P4、P7 |
| P9 | `gmail`、`feishu-user` | 映射测试；各自实测 | P4 |
| P6（推后） | `NodePluginHost`：节点协议方法、`allowedPlugins`、事件缓冲补发 | 节点断线重连后事件不丢、不重复；未列入 `allowedPlugins` 的插件被拒绝 | P3；有跨机器渠道需求时再做 |

P1、P5 与 TD-1 的 S1 / S2 互不依赖，可以并行。

## 14. 待决

- [x] **中心部署在哪台机器**（2026-10-31 定）：中心跑在 Mac mini 上，`dws` 也在 Mac mini 上授权。钉钉插件用 `LocalPluginHost`，P6（节点宿主）不是钉钉上线的前置条件，推后到有第二台机器的渠道需求时再做；第 8 节的设计保留。开发在 Linux 机器上进行（这里 `dws` 不可用），钉钉相关的单测用录制样本，实测（P7）在 Mac mini 上进行。
- [x] `dws event +listen-im` 断线后能否续传：不能，`catch_up` 用 `history`（2026-11-11 实测，见第 15 节）。
- [x] `dws chat +chat-messages` 的时间参数与返回字段：见第 15 节（2026-11-11 实测）。
- [ ] 本地自定义插件是否第一版就开放，还是只允许官方插件。
- [x] 审计落 `pi_action_events`（P2 定）：现有 settings 审计（GitHub 设置、secret 变更）都写 `pi_action_events`，插件审计沿用，`event_type = source_plugin.<动作>`，秘密只记被修改的 key。

## 15. 实测记录

### 2026-11-11 钉钉（P7），Mac mini，DWS v1.0.63

用户此前已在线上实际使用钉钉插件（11-05 到 11-10 共 100 次分拣，消息收取、本人消息归属正常）。本次由 Mac mini 上的 codex 做只读核对，不发消息、不改数据；完整脱敏记录在 Mac mini `/tmp/xw-dws-check-report.md`。

| 项目 | 结果 |
| --- | --- |
| 引用回复 | `+messages-mget` 返回 `messages[].quotedMessage`，含 `messageId`（与回复本身不同）、`conversationId`、`createTime`、`sender`、`text`。`messages[].messageId` 与库中 `external_events.external_id` 逐字相同 |
| `+chat-messages` | `--group <CID> --start <RFC3339> --end <RFC3339> --order asc\|desc`，窗口左闭右开，也支持本地日期时间和日期；另有 `--time` 配 `--direction older\|newer`。可翻页（`--page-all`、`--page-limit`、`--page-token`，后者需重复原筛选）；返回 `messages`、`queryRange`、`pagesFetched`、`complete`、`hasMore`、`stopReason`、`truncated`、`failures`。历史 messageId 与实时事件 message_id 是同一种 id，可按 id 去重 |
| 断线续传 | `+listen-im` 没有 cursor、since 或按时间恢复的参数（只有 `--duration`、`--max-events`）。**`catch_up` 维持 `history`**（manifest 现状），断档靠 `+chat-messages` 按时间补拉 |
| 附件下载 | `+messages-mget --download-resources --output-dir` **只接受相对路径**；文件落在输出目录根部；返回 `resourceDownloads.downloads[].localPath / sizeBytes`，结构化文件名在 `messages[].resourceRefs[].name`。文件消息正文为 `[文件] <文件名> fileId: <资源ID>`。插件原先传绝对路径，线上 55 个附件无一缓存成功，修复见 Issue #1085 |
| 通讯录 | `get-self` 与 `user get --ids` 均返回 `result[].orgEmployeeModel`：`userId`、`orgUserId`、`orgMasterUserId`（主管）、`orgMasterDisplayName`、`depts[].{deptId,deptName,deptPathName}`；`user get` 另有 `orgTitle`（职位）、`positions`。插件原先不认 `orgTitle` / `orgMasterUserId`，修复见 Issue #1086 |

结论：钉钉插件的收取、本人识别、history 能力为 `tested`；附件下载与通讯录字段在 #1085、#1086 修复并部署验证后再标 `tested`。send 仍未实测。
