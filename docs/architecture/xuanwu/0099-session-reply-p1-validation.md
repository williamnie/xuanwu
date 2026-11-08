# §2.11 P1 验证记录

本机验证日期：2026-11-07（UTC 2026-11-08）。只用本次新建的测试会话，未向用户原有会话发送消息。

| 路径 | 验证步骤 | 结果 |
| --- | --- | --- |
| Codex 0.167.0 app-server | 创建明确命名的测试 thread，先回固定文字；通过 P1 executor 核验原生 ID/cwd/rollout 空闲，再 resume + turn/start | `01a1b978-e90b-7a03-b013-8e52a7a9c191` 返回 `XW_CODEX_CONTINUED`，状态 completed |
| Claude Code 2.1.319 / herdr 0.9.5 | 新建隔离的 `xw-continuation-smoke-*` herdr session，在原仓库 cwd 创建测试 Claude；第一轮结束后关闭自己创建的 pane，再经 P1 executor 恢复原会话 | `d0da736c-22a4-4022-8348-2cea693d272d` 通过 `claude --resume` 返回 `XW_CLAUDE_CONTINUED`，新 Stop 与 idle 确认 completed |

提示均要求仅回复固定文字、不用工具、不读文件。Codex 初始测试设 read-only/on-request；Claude 初始测试 gate 为只读。
测试 provider 随后停止，隔离 herdr session 停止成功（exit 0），没有关闭用户的 pane/session。保留原生测试历史便于核对。

Claude 首次启动暴露了测试终端继承的 `LD_LIBRARY_PATH`：codex-statebar 附带的旧 OpenSSL 被系统 curl 误加载，hook 在调用 HTTP 前就退出。
仅在隔离测试子进程中清空该加载路径后验证通过，没有改用户环境；生产 probe 现在另检查 curl 是否确实可运行，错误不会冒充 ready。

自动验证：

- `env -u LD_LIBRARY_PATH bun test src/app src/http/app src/http/nodes/sessionHooksApi.test.ts src/providers/claude src/providers/codex src/nodes src/db/schema src/db/migrationRehearsal.test.ts`：383 项通过。
- 覆盖归属解析、旧 token 换发/吊销、App scope、字段白名单、幂等、realpath/符号链接逃逸、原生 Codex metadata/忙碌状态、app-server 载荷不覆盖权限、节点互斥与投递日志、真实 Unix socket 的 herdr 活 pane 路径、原 ID 恢复、新 Stop + idle、忙碌 Claude 等旧 Stop、旧节点版本拒绝、远程 RPC 与跨节点事件隔离、重复 hook report 不重复轮次。
- `node --test scripts/agent-hooks/session-hook.test.mjs`：6 项通过。
- Flutter 合同与既有界面：114 项测试通过（含 golden），analyze 无问题；P1 未增加 App 输入框。
- 额外执行全仓 TypeScript 检查仍未通过（177 项诊断均位于本次未修改文件），未将它列为通过的门禁。
- 导出合同与 Dart/fixture 已同步；`git diff --check` 通过。

部署验证仍由操作人安排：先升级目标节点，再修复/安装 hooks（已安装源码版本变化会显示需修复）；验证 hello/provider 就绪、旧节点提示、离线 reason，最后用新的测试会话分别跑本机及节点两条路径。没有升级或重启用户实际节点。
