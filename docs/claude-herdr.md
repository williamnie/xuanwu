# Claude herdr 原生终端模式

此模式在项目目录启动真实交互式 `claude`，由 herdr 托管终端。玄武通过本地 socket
输入提示词，通过临时 hooks 接收事件和处理执行策略。不调用 SDK `query()`、不使用
`claude -p`；仅复用 SDK 的原生历史读取功能。默认 SDK 模式不变。

## 启用方式

在 **设置 → AI 连接** 的 Claude 卡片中选择「herdr 原生终端」即可，本机与每个远程节点分别切换：

- 切换**立即生效**：玄武在进程内重建 Claude 执行器，并把选择写入执行节点自己的
  `runner-settings.local.json`，之后重启也会沿用。有运行中的 Claude 任务或终端时拒绝切换。
- 远程节点由中心转发给节点执行，节点空闲时切换并重新握手；旧版节点会提示升级。
- **不需要环境变量，也不需要手动启动 herdr**。选择 herdr 即使用本机 Claude CLI 登录；
  玄武在执行节点后台启动专用的 herdr 会话 `xuanwu`（与用户自己的 herdr 会话隔离），
  服务进程脱离玄武进程组（systemd 下放入独立 transient unit），玄武重启不会带走 Claude 终端。
  检测时发现服务不在会自动重新拉起。
- 接手终端：在执行节点运行 `herdr session attach xuanwu`。

执行节点需要具备：

1. [herdr](https://herdr.dev/docs/install/) **0.9.5 或更新版本**。没装时在上面的 Claude 卡片里点「安装 herdr」（本机与远程节点都可以）：
   跑 herdr 官方安装脚本，装到执行节点的 `~/.local/bin`，装好后自动重新检测。用 Homebrew 等装的旧版本请用原来的方式升级。
   自己装的要位于玄武服务的 PATH 中。
2. Claude Code CLI，并以玄武服务用户运行过 `claude auth login`、在项目目录完成一次目录信任。
3. `curl`（hooks 回调使用）。

缺失时 Code Agent 状态显示不可用及原因，不会静默回退到 SDK。首版仅支持 macOS/Linux。
`HERDR_SESSION`、`HERDR_SOCKET_PATH`、`XUANWU_CLAUDE_MODE` 仍可作为高级覆盖；显式指定 socket 时玄武不会自动启动服务。
HOME、CLAUDE_CONFIG_DIR 必须与玄武服务一致，避免执行和历史查询使用不同目录。

## 检测与使用

Code Agent 状态会检查可执行文件、herdr 版本、socket、API 响应和 Claude 登录。
缺失、未启动、版本过旧或未登录会显示不可用及安装/启动指引，不静默回退到 SDK。
herdr 服务未运行时会自动在后台启动；仍不可用时显示具体原因。

每个会话创建一个“玄武 Claude” workspace，在指定项目目录启动 Claude。
用户可以用 `herdr session attach xuanwu` 打开对应 pane 操作同一个终端，原生问题、登录、信任和特殊菜单仍在那里处理。
会话详情包含 `native_terminal.pane_id`。玄武输入 API 接收普通文本，斜杠命令在原生终端输入。

后续轮次复用进程，回复结束不立即关闭 pane。中断会先发送 Esc，再关闭属于该会话的 pane；
下次通过 `--resume <id>` 恢复。

### pane 回收

- **空闲回收**：一轮结束后 30 分钟内没有新一轮（包括人在 pane 中输入），核实归属后关闭 pane，
  避免 Issue 跑完后 Claude 进程一直驻留。之后的续跑或续聊自动走 `--resume`，原生历史不受影响。
  用 `XUANWU_CLAUDE_HERDR_IDLE_CLOSE_MS` 调整（毫秒，`0` 不回收）；服务重启接回的空闲终端同样计时。
- **Claude 退出后的空 shell**：Claude 退出（含 `--resume` 启动即失败）后，若 pane 的前台进程组就是
  玄武启动 Claude 的那个 shell，且 herdr 终端实例 ID 与创建时一致，则关闭 pane，并把最后 20 行终端输出
  写入会话日志。用户在 pane 里另起了命令、或终端实例已不同（herdr 重启后 pane ID 复用）时一律保留。

## 服务重启与远程节点

中心与远程节点（`xuanwu node`）使用同一实现，各自在 stateDir 下维护终端台账
（中心为 `<stateDir>/claude-herdr/`，节点为 `<stateDir>/node/claude-herdr/`），只记录会话 ID、
pane、目录、模型与执行策略，不保存提示词、回复或凭据。

- 服务正常停止时**不关闭** pane：Claude 继续运行，hooks 断开并删除 `curl.conf`，停机期间的工具调用因
  回调不可达被拒绝（fail closed）。本轮以“已中断”上报，交由原有恢复流程处理。
- 服务启动时逐条核实台账：pane 仍由同一 Claude 会话占用才接回，在原目录重新监听 hooks 并写入新凭据，
  运行中的 Claude 下一次 hook 自动连回。重启前仍在进行的一轮会被接回，按 Stop + idle 收尾；
  此时续跑请求会等它结束后再输入，不并发写终端。
- pane 已被替换或已不存在：丢弃记录并删除 hooks，不关闭 pane；herdr 暂不可达：保留记录待下次启动，
  同时删除旧 `curl.conf`。
- 异常崩溃不会写入断开标记，但台账与 hooks 目录仍在，下次启动同样按归属核实后接回。

## 页面展示

- 设置 → AI 连接：本机 Claude 在 herdr 模式下显示 herdr 版本、登录、重启接回状态及当前持有的 pane
  （目录、运行中/空闲、是否重启后接回）。远程节点的 Claude 显示模式与未就绪原因，并通过
  `GET /api/nodes/:id/native-terminals` 实时读取节点上的 pane；节点离线或版本过旧会明确提示。
- 会话页头部显示 `Terminal: herdr · pane <id>`；终端仍在运行时不导出 resume 命令，提示到 pane 接手。
无法核实归属或关闭失败时留下 pane 并提示人工检查，不关闭用户后来替换进去的进程。
停止 provider 时只断开、不关闭已就绪的 pane（见下文）。
**不要在会话仍运行时另起进程 resume 同一个 ID。** 已在 herdr 中运行的会话会拒绝重复恢复；
其他终端中的外部进程不属于本 adapter 的控制范围。

## hooks 与边界

- hooks 写入独立临时私有文件，通过 `--settings` 注入，不修改用户/项目 settings.json。
  回调只监听 localhost，使用随机凭据并校验 session ID；正常关闭后清理文件。
- `PreToolUse` 复用玄武执行策略和审批 broker。回调不可用时命令 hook 返回退出码 2，拒绝工具执行。
  `AskUserQuestion` 保留终端交互，不伪装为已回答。
- 收到 `SessionStart` 且终端可交互后才发送任务；启动确认需用户在 herdr 处理。
- 本轮 `Stop` 与 herdr idle/done 同时成立才发出轮次完成。子代理停止、仅空闲、输入入队或进程退出
  都不算成功。轮次完成不等于 Issue 完成，Runner 原有终态门禁保持不变。
- 在工作台新开的 Claude 会话及其续聊中，桌面端和网页打开该会话时，通过独立的 SSE 连接接收预览。
  执行节点用 Claude Code 的 [MessageDisplay](https://code.claude.com/docs/en/hooks#messagedisplay) 收集整行正文，中枢在查本轮状态时一起取回。
  短回答或没有换行的一段话可能一次显示完。预览只在内存里，停止后按最终答复和原生历史显示。
  旧节点、未加载该 hook 的终端或不支持 SSE 的页面仍可定时刷新查看结果。工具输出有大小上限。
- 当前不声明 API live steer，忙碌时拒绝额外消息，不把排队输入冒充即时转向。
  用户仍可在真实终端按原生方式操作。API 图片输入暂不支持。
- 结果未知的终端写入不会自动重试，避免重复执行。
- 模式继承原生设置和扩展，属于本机用户权限内的工具策略，不是 OS 沙箱。
  不要在受管任务中手动禁用 hooks 或切换会话。服务停机期间残留终端因回调不可达而拒绝工具，
  重启后自动接回；无法接回（归属不符）的终端需人工检查并退出，再恢复历史，避免双写。

## 验证状态

自动化覆盖模拟 herdr 的原生启动、多轮复用、并发拒绝、审批、超时、中断和归属校验，
服务重启后的断开/接回/归属不符/herdr 不可达，远程节点模式上报与原生终端实时查询，
以及实际 Unix socket 分帧、curl hook 失败拒绝。
真实账号：2026-11 用 herdr 0.9.5 和本机 Claude 登录跑通过多个 Issue，含同一会话续跑；
刚接入时的启动问题（hooks 路径、就绪判断、续跑失败）已在 11-02 至 11-04 修复。
原生提问和人工接手还没有专门的验收记录。

参考：[herdr API](https://herdr.dev/docs/socket-api/)、[Claude hooks](https://code.claude.com/docs/en/hooks)。
