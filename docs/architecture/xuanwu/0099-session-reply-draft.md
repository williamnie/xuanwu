# ADR-XW-0099 §2.11 修订草案：手机继续桌面会话

2026-11-07 · 待 Claude review，尚未实施。建议 MVP 先支持**仍活着的 Codex 会话原生排队**；关闭的会话、Claude 普通 TUI 暂保留复制恢复命令。下一阶段再做受控 headless，两条路径互斥，不把外部会话变成新的 Run。

1. **路径与鉴权**：已配对 App → hub 新增 `POST /api/app/agent-sessions/:id/messages`（text、client_message_id、expected_updated_at）→ 会话所有者。本机调用同一个 executor，远程沿 `NodeHub.request(nodeId, "sessions.send", …)` / `agent.handlers`，先做 `sessions.capabilities` 检查。以安装 hooks 时签发的 `session-hook:<local|nodeId>:…` 令牌归属建立显式 owner 绑定；旧手动令牌先由桌面认领，不按机器名猜节点。`agent_report` 仍只能上报，不能调用发话/RPC/审批接口。

2. **怎么投递**：活跃 Codex 核对完整 thread UUID、原生 metadata 的 cwd 和实际 owner 后，用 argv 执行 `codex queue --thread <id> --message <text>`，不启动第二个 server、不自动加 `--resume`；队列接收仅表示已发送。Claude 2.1.319 没有公开的通用 `queue` 命令：已运行的后台会话可原生 resume/attach 并传入下一条 prompt，但普通 TUI 没有已验证的等价注入，不写 transcript、不模拟键盘。关闭会话可在记录的 cwd 用 `codex exec resume <id> -` 或 `claude -p --resume <id>`（消息从 stdin，输出 JSON），需下一阶段实机验证 native hooks 与非 TTY 行为。

3. **并发与安全**：hub 幂等记录 + owner 机器上的 `(agent,session_id)` 互斥锁/运行租约；只认已上报且归属已核验的原生 UUID，目标机 realpath(cwd) 必须等于原记录且在 allowedRoots 内，手机不提供 cwd、CLI 参数或 shell。重新上报不能悄悄改执行目录。活跃 owner 存在时只排队；不可确认 owner 时拒绝 headless。应用锁不能约束用户另开 TUI，headless 上线前必须验证原生单 owner/锁协议或加启动守卫，解决不了就拒绝并发，不能仅依赖 `open`、PID 或最后活动时间。RPC 超时结果未知时查 client_message_id，禁止盲重投。

4. **权限**：排队沿用现有会话策略；MVP 需授权时提示回电脑处理。headless 不能假设恢复了原权限（Claude `-p` 会重新取默认模式），必须从目标机可信策略恢复且取更严格约束，缺失则保守只读/拒绝工具；不传 bypass、acceptEdits、auto 等放宽选项，不启用新网络/目录权限。纯 `exec/-p` 不会自动接现有 provider approval 卡；后续须适配 Codex app-server 的审批回调、Claude SDK permission handler，并扩展现有仅支持活着 Run 的审批关联到 continuation job，保持 turn scope、拒绝默认。桥接完成前遇到审批停止并提示，不静默批准。

5. **回显与界面**：手机保留输入直到 hub 返回 message_id；状态「发送中 → 已发送 → 运行中 → 完成/失败/待电脑授权」，排队成功不冒充开始执行。MVP 靠现有 prompt/stop hook 回流更新轮次，尚无事件时显示等待，不凭队列退出码判完成。后续 headless 用独立 continuation job，子进程清除继承的 `XUANWU_MANAGED_EXECUTION`（普通 Run 仍为 1），保留原 hooks，经现有上报令牌/spool 回流，新增 message/turn 幂等关联防重复。会话页底部用 run 水蓝输入框；卡片「看会话」进入后可回复，能力不支持或机器离线时禁用并说明，保留草稿，不隐式排离线任务。

**本机只读命令证据（未向真实会话发测试消息）**：

| 调研命令 | 输出要点 |
| --- | --- |
| `codex --version` / `claude --version` | `codex-cli 0.167.0` / `2.1.319 (Claude Code)` |
| `codex queue --help` | 必填 `--thread`、`--message`；可选 `--resume` 失败只警告，进程仍成功 |
| `codex exec resume --help` / `codex exec --help` | `SESSION_ID PROMPT`，`-` 读 stdin；`--json`；exec 支持 `--sandbox` / `--cd` |
| `codex app-server generate-ts --out /tmp/xuanwu-codex-0167-protocol` | 有 `thread/resume`、`turn/start`、`turn/steer` 和审批请求；生成注释说明同一 server 的运行中 thread 会 rejoin，不能据此推断跨 server 互斥 |
| `claude --help` / `claude agents --help` / `claude attach --help` | 有 `-p`、`--resume`、JSON/stream-json、`--permission-prompts none`（需要询问的操作拒绝）、`agents --json`、attach；没有通用 queue 子命令 |

来源：[OpenAI Docs CLI](https://developers.openai.com/codex/cli/reference)、[app-server](https://developers.openai.com/codex/app-server)、[Claude 会话恢复及权限差异](https://code.claude.com/docs/en/sessions#resume-a-running-background-session)、[Claude CLI](https://code.claude.com/docs/en/cli-reference)。当前本机 help 优先于滚动更新的网页；Claude 后台 resume 的非 TTY 投递尚未实测，故不纳入 MVP。
