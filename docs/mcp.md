# 玄武的 MCP

玄武可以接入 MCP server：本机进程（stdio）或远程服务（streamable HTTP，自动回退 SSE）。入口是「设置 → 高级 → 技能」页下方的 MCP 区，也可以直接让玄武提议安装。

## 怎么接入

- **让玄武装**：对话里说「接一个 GitHub MCP」之类，玄武用 `mcp_install_propose` 出一张「安装 MCP」卡，写明要运行的命令或连接的地址、来源和用途。你同意后才安装。
- **自己加**：MCP 区的「Manual MCP servers」，选 stdio 填命令和参数，或选 HTTP / SSE 填地址和 header。
- **从本机导入**：「Scan local MCP configs」读取 Claude、Codex、Cursor、VS Code、Kimi 和项目里的 MCP 配置。

装好后点「Inspect server capabilities」读取工具清单，再按需启用 server 和每个工具。玄武装的 server 默认只启用只读工具，写工具由你勾选。

## 密钥与登录

- 需要 token 的 server，玄武只在卡上列出密钥名和获取方式，不经手密钥。同意后 server 先保存为未启用，在 MCP 区该 server 下的「需要填写的密钥」里填好，再启用并检查。
- 已保存的密钥只显示为 `[redacted]`；改其中一项时，其余保持原值。
- 需要 OAuth 的远程 server 点「授权登录」，在弹出的页面同意即可，令牌保存在中心机器上并自动刷新。如果授权后浏览器停在打不开的页面（回调地址只在中心机器所在的网络可达），把地址栏里的完整地址粘贴到「完成授权」。回调地址默认是你打开玄武网页用的地址，可用环境变量 `XUANWU_MCP_OAUTH_REDIRECT_URL` 固定。

## 玄武怎么用

- 每个启用的 MCP 工具都能被 `capability_search` 搜到（`tool_id` 形如 `mcp-<server>:<tool>`），用 `capability_invoke` 调用；App 对话和项目对话都可以。
- 连接常驻：同一个 server 只启动一次，后续调用复用；闲置 10 分钟（`XUANWU_MCP_IDLE_MS`）、停用、删除或改配置时关闭，崩溃后下次调用重连。首次启动（如 `npx` 下载包）最多等 90 秒（`XUANWU_MCP_CONNECT_TIMEOUT_MS`），单次调用默认 60 秒、最长 10 分钟。

## 审批

每个 server 有「写入审批」模式：

| 模式 | 行为 |
| --- | --- |
| 仅高危操作询问（默认） | 只读和普通写入直接执行；标记为破坏性或对外的工具每次出卡 |
| 每次写入都询问 | 所有写入都出卡 |
| 只读，禁止写入 | 写入直接拒绝 |

审批卡上的「以后都允许 <server> / <工具>」在所有对话里生效（实例级）；接口传 `scope_kind: "project"` 时只对当前项目生效。工具定义、权限或传输配置变化后，持续授权自动失效，可在 MCP 区「持续授权」里撤销。安装 MCP server 每次都要你确认。

## 接口

```text
GET    /api/pi/mcp/discovery/results            # server（含 sign_in 状态）、工具、持续授权
POST   /api/pi/mcp/servers                      # 手动添加
PATCH  /api/pi/mcp/servers/:id                  # 启用、审批模式、改传输或密钥
POST   /api/pi/mcp/servers/:id/introspect       # 读取工具清单
POST   /api/pi/mcp/servers/:id/oauth/start      # { redirect_origin } → authorization_url
GET    /api/pi/mcp/oauth/callback               # 授权页跳回（凭一次性 state，无需登录）
POST   /api/pi/mcp/servers/:id/oauth/complete   # { redirected_url } 手动完成
DELETE /api/pi/mcp/servers/:id/oauth            # 断开授权
```
