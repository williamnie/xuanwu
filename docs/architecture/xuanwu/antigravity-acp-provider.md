# Antigravity CLI（agy）Code Agent 接入

2026-11-24。provider id `antigravity`，代码在 `backend-ts/src/providers/antigravity/`。

## 传输：ACP

`agy acp` 是 Agent Client Protocol 的 JSON-RPC 2.0 stdio 服务（实测 agy 1.5.16）。玄武只用它，不用 `agy -p --output-format stream-json`：后者没有会话列表与读取，也没有权限回调。

| 玄武能力 | ACP 方法 |
|---|---|
| 新建 / 续跑 | `session/new`、`session/resume`（跨进程保留上下文）→ `session/prompt` |
| 模型 / 推理强度 | `session/set_model`（完整 modelId，如 `gemini-3.8-flash-low`，只作用于该会话）、`session/set_config_option thought_level` |
| 中断 | `session/cancel` 通知，prompt 以 `stopReason: cancelled` 收口；15s 内不收口则本地按中断结束 |
| 列会话 / 读历史 | `session/list`；`session/load` 以 `session/update` 回放全部历史 |
| 审批 | agent → client 请求 `session/request_permission`，回 `allow_once` / `reject_once` |
| 用量 | `session/prompt` 结果里的 `usage`（input / output / cachedRead / thought tokens） |

一个常驻 `agy acp` 进程承载全部会话，会话 cwd 各自在 `session/new|resume` 里指定。读历史另起一个短命进程做 `session/load`，避免回放干扰主进程里正在跑的会话。空会话（没发过 prompt）不会出现在 `session/list` 里，因此 `listModels` 可以借 `session/new` 读模型目录。

## 执行策略：默认与本机 agy 共用

agy 的 `toolPermission` 来自 `~/.gemini/<app-data-dir>/settings.json`，ACP 无法逐会话覆盖。用户实际几乎都用最高权限无人值守，因此（2026-11-24 用户选定）：

- **默认共用模式**：`agy acp` 不带 `--app-data-dir`，沿用用户自己的 `~/.gemini/antigravity-cli` 目录和设置。玄武跑的会话与终端里的 agy 互通，可互相续聊。玄武不改这份设置。
- 共用模式下若 `toolPermission` 不是 `strict`（如 `always-proceed`），工具直接执行，玄武管不住受限策略：只允许 `unattended` 且非 `read-only` 的运行，其余在启动前直接拒绝并说明原因，不假装执行了策略。
- 用户自己把 agy 设为 `strict`，或在玄武配置 `providers.antigravity.appDataDir` 进入**隔离模式**（玄武独占该目录并强制 `strict`），全部策略可用。

agy 发来的 `session/request_permission`（strict 下每次调用都发；其他档位只在越界时发）由 `permissions.ts` 决定：

- read / search / think / fetch 类始终放行；
- `read-only`：其余全部拒绝；
- `provider-native-development`：项目外写入拒绝；
- `unattended`：其余放行；`ask-every-side-effect`：副作用全部转玄武审批；
- 默认（`ask-sensitive`）：项目内编辑和常规命令（git status/diff、bun/npm test、ls 等，且不含管道 / 重定向 / `;&|$`）放行，其余转玄武审批。

## 已知限制

- 不支持运行中 steer；需中断后续聊。
- `session/load` 返回的 `currentModelId` 是进程默认模型，不是该会话实际所用模型，因此不作为会话模型展示。
- ACP 没有消息级 id，turn ref 用玄武生成的 invocation ref。

## 中断与恢复

- 一开工就把 turn ref 写进会话事件，中途断掉也能续接。历史回放里的 `antigravity-turn-N` 是现编的序号，不拿它和 turn ref 比较。
- 消息增量只给实时界面，不落库；一段话说完补发一条 `item/completed`（`agentMessage`），执行日志、验收和 `RUNNER_OUTCOME` 都读它。
- 恢复前先读会话（`runner/agySessionReconciliation.ts`）。玄武断开后会话又往前走、已经停下、并以文字回复收尾的，补成正常完成，交给验收；还在动的先等；没人碰过的才续接。
- 续接连续失败时间隔逐次翻倍，最长 1 小时；第 3 次失败通知用户。

## 配置

`runner-settings.local.json` 的 `providers.antigravity`：`enabled`、`command`（默认 `agy`）、`appDataDir`（默认空 = 共用本机 agy 目录；填写则进入隔离 strict 模式）、`model`、`timeoutMs`（无活动超时）。对应环境变量 `XUANWU_ANTIGRAVITY_{ENABLED,CMD,APP_DATA_DIR,MODEL,TIMEOUT_MS}`。远程节点按同一套配置注册；中心即使没装 agy，也能用静态 manifest 为节点上的 agy 解析执行策略。

## 新玄武（backend-ts/src/core）里的 agy

2026-12-28。

- **派活**：沿用上面的 ACP 执行层，编号 `agy`（`core/packages/coders.ts`）。共用主人自己的 agy 设置，管不住“只看不改”，所以查东西、评审不派它。
- **账号被拦**：agy 1.6.4 的账号要验证时，照样起得来、开得了会话，对每句话只回 `⚠ Verification Required`，仍报 `end_turn`，没有用量。执行层把“没用量、没动工具、只有一句 ⚠”算失败。`core/packages/agyAccount.ts` 另外在后台跑 `agy models` 看账号，用不了的在派活之前就标出来；坏着隔 10 分钟再看，好的隔 1 小时。
- **主人自己开的会话**：hook 装在 `~/.gemini/config/hooks.json` 的 `xuanwu-session-hook` 组，只记时间和目录；对话读 `~/.gemini/antigravity-cli/brain/<编号>/.system_generated/logs/transcript_full.jsonl`（`core/packages/agySession.ts`）。agy 自己开的子会话（`rootConversationId` 不是自己）不记。玄武起的 `agy acp` 带 `XUANWU_MANAGED_EXECUTION=1`，不会被当成主人开的。
- **接着回**：三种情况，看谁开着 `presence/<编号>.lock`（`providers/antigravity/openWindow.ts`）。
  - 没开着：走 ACP `session/resume`，一句一个 `agy acp` 进程。常驻进程载入过一段会话就不再看硬盘，主人之后在终端里聊的它不知道，`session/close` 再载入也没用。
  - 开在 herdr 窗口里：按进程号找到那个窗口，原话打进去，等它答完把答复带回来。这时不能换模型，图只带文件位置。
  - 开在普通终端里：不送，请主人先退出窗口。硬送的话窗口里看不到这句，接着在窗口里打字，agy 也不记得它。
- **权限**：照主人自己 agy 的设置；agy 来问的转给主人点。
- **模型**：能在工作台选，按 agy 自己的名字列，思考强度已经写在模型名里，不另设。没选时沿用对话文件里上次用的那个：恢复会话后 agy 报的、用的都是它默认的，不是原来的。
- **图**：回话能带图；历史里主人发过的图从 `brain/<编号>/.user_uploaded` 读，只认这个目录里的，和别家一样总共最多 1 MiB。
- **Esc**：agy 被打断时不叫 hook，改看它的会话总表 `conversation_summaries.db`，写着空闲、时间又是这一轮的，就算停了。
- 以上都在 Linux、agy 1.6.4 上用真会话试过。
- **没试过**：Mac 上的 agy。`agy -p` 起的会话和主人自己开的分不出来，会一起列。
