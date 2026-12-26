<div align="center">
  <img src="frontend/public/brand-turtles/turtle-guarding.png" width="128" alt="玄武守护龟" />

# 玄武 Xuanwu

**工程师的个人 Agent。**

同事在钉钉、飞书里找你的事，你交代的一句话，你自己开着的 Codex / Claude 会话，
玄武都看着：该记的记下，该回的起草，该写代码、查问题、部署的派给 Coding Agent 去做，
做完先对照你的原意核验，再用一句人话告诉你。只有真正需要你拍板时才打扰你。

[English](README.md) · [它怎么工作](#它怎么工作) · [安装](#安装玄武和-xuanwu-skill) · [架构文档](docs/architecture/README.md) · [最新版本](https://github.com/williamnie/xuanwu/releases/latest)

[![Release](https://img.shields.io/github/v/release/williamnie/xuanwu?display_name=tag)](https://github.com/williamnie/xuanwu/releases/latest)
[![Release workflow](https://github.com/williamnie/xuanwu/actions/workflows/release.yml/badge.svg)](https://github.com/williamnie/xuanwu/actions/workflows/release.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-0b7285)](#安装-release)
</div>

> [!IMPORTANT]
> 玄武是采用 Apache License 2.0 的开源软件。遵守许可证条款即可进行商业使用、修改和分发，
> 详见[许可证](#许可证)。

## 一个例子

> 同事小林在钉钉上找你：「帮忙把官网的新提交上一下 dev」

1. 玄武读完这段对话，判断这是一件能马上开工的部署活，挂到一件「事」上。
2. 桌宠冒泡（或手机推送）：「小林找你：把官网新提交部署到 dev。我来合并部署，弄完回他。」
3. 你点「好」，或者回一句「先别动」「你去查下」。
4. Coding Agent 合并、部署；玄武对照小林的原话核验是否真的上了 dev，没做完不算完。
5. 「已部署到 dev」这类纯事实的回复，单聊里可以直接替你发出；其他回复都留成草稿，由你决定发不发。

你不在电脑前时，事情照样往前走；你回来时看到的是结果，不是一堆待审批的卡片。

## 它怎么工作

```mermaid
flowchart LR
  subgraph IN["进来的事"]
    direction TB
    A1["钉钉 / 飞书消息"]
    A2["你的一句话<br/>（文字、语音、分享）"]
    A3["定时任务"]
    A4["你自己的<br/>Codex / Claude 会话"]
  end

  subgraph BRAIN["玄武主 Pi"]
    direction TB
    B1["分拣：忽略 / 记住 / 提醒<br/>回复草稿 / 建任务 / 跑技能"]
    B2["事项 Matter<br/>保留发起人原话和完成标准"]
    B3["结案核验<br/>对照原意判断是否真的办完"]
    B1 --> B2 --> B3
  end

  subgraph HANDS["执行"]
    direction TB
    C1["Coding Agent<br/>Codex · Claude · agy · Pi · Qoder"]
    C2["业务技能<br/>部署、设备控制等"]
    C3["主 Pi 自带工具<br/>搜索、读网页、读文件"]
  end

  subgraph OUT["你在哪里看到"]
    direction TB
    D1["手机 App"]
    D2["桌宠（macOS）"]
    D3["Web"]
    D4["飞书 / Telegram<br/>早报、晚报"]
  end

  IN --> B1
  B2 --> HANDS
  HANDS -- 结果与证据 --> B3
  B3 --> OUT
  OUT -- 好 / 改一下 / 不用 --> B2
```

- **事项（Matter）是中心**：一件事可能来自一条消息、你的一句话或一个定时任务，挂着相关的任务、
  草稿和外部状态。它可以不属于任何项目，比如调研一个 GitHub 项目、比价买电脑、控制家里的设备。
- **一个主 Pi 管全局**：决定这件事推给你、进简报还是安静办掉；草稿跟着事实走，事情变了就重写或作废。
- **工程活交给 Coding Agent**：每个任务绑定项目、工作目录和权限，跟踪每一次运行，中断后在有限的
  预算内续跑或重试；验收看真实的改动、测试和部署结果，不接受 Agent 一句「完成」。
- **越用越懂你**：你已经自己处理了的事，玄武会把卡片收起，记成「我慢了」，不当成你拒绝；
  你改过的草稿、纠正过的判断会记成偏好。

## 你在哪里用它

| 入口 | 适合做什么 |
| --- | --- |
| 手机 App（Flutter） | 一条主对话加待决卡片；语音输入与朗读、系统分享、通知里一键发送草稿。Android APK 请查看 [Release 附件](https://github.com/williamnie/xuanwu/releases/latest)，也可[自行构建](mobile/README.md)。**目前仅支持局域网使用，手机和中心需在同一局域网内。** 推送通过 Firebase Cloud Messaging（FCM）发送，手机需安装并启用 Google 服务框架和 Google Play 服务，中心需[配置 FCM](mobile/README.md)。 |
| 桌宠（macOS） | 有事在屏幕角落冒泡，点「好」或说一句话就交出去；你在电脑前时手机推送自动暂停。[下载 Apple 芯片版桌宠](https://github.com/williamnie/xuanwu/releases/latest)，详见 [`desktop/pet/`](desktop/pet/README.md)。 |
| Web | 主对话、事项、任务与运行详情、设置和上手引导。 |
| 飞书 / Telegram | 选一个主联系会话接收主动消息、提醒和早晚报；文本审批需要本人在单聊里绑定一次。 |
| Codex / Claude Code 里的 Xuanwu Skill | 在你正在用的 Coding Agent 里直接建任务、启动、查看状态。 |

消息来源目前支持钉钉和飞书，分别要用命令行工具 `dws`、`lark-cli`，上手时可以一键装上，见[第三方软件](#第三方软件)。

## 放权与边界

- **对外回复默认是草稿。** 只有单聊里的纯事实告知（已部署、已修好、版本号这类）会替你直接发出，
  群聊一律不发；含提问、承诺、道歉或评价的不发，休息时段不发，每天最多 20 条。发出后能在事项里看到原文并纠正。
- **你在自己的对话里点名要做的事直接执行；玄武自己发起的高风险动作仍然先问你。**
- **生产环境、资金、对外发送和不明确的任务**，即使能开工也会先给你看。
- 技能按声明的命令和参数执行；技能内容一改，之前的授权就失效。

## Coding Agent 支持状态

| Provider | 状态 | 说明 |
| --- | --- | --- |
| Codex | **已测试** | 默认执行 Provider；真实执行、Session、恢复、中断和交付链路已经过测试。 |
| Claude / Claude Code | **已测试** | 复用本机 Claude Code 登录、配置与 Session；默认 SDK 模式和 herdr 原生终端模式都用真实账号完成过任务，含多轮续跑和取消。 |
| Antigravity CLI（`agy`） | **预览** | Google 的编码 Agent，复用本机 `agy` 登录与会话；支持 Session 创建/读取/恢复、中断、审批和模型发现。真实任务只跑通过 1 次，其余靠自动化测试。 |
| Pi Coding Agent | **预览** | 通过 RPC 执行，支持 Session 读取/恢复、中断、模型发现及 Session 内模型切换。 |
| Qoder | **预览** | 支持 Session 创建/读取/恢复、中断、审批和模型发现；真实任务还没跑通过，集成与再分发边界仍保持预览。 |

Coding Agent 既可以跑在玄武所在的机器上，也可以跑在[远程节点](#远程节点测试版)上。

## 当前状态

玄武 v0.4.0 已支持事项、主 Pi、结案核验、通用事务、语音与分享入口、
钉钉代发事实类告知；Web 和 App 已改为「主对话 + 事项卡片」。

玄武面向在自有可信机器上运行的个人开发者。“常驻”描述的是 daemon、scheduler 与恢复模型，不是可用性
SLA；宿主机与配置的模型服务仍需保持在线。玄武不是经过加固的多租户隔离边界，Web UI 不应直接暴露到公网。

GitHub 仓库、Release 资产、二进制、CLI、Skill、环境变量、服务标识和默认数据目录统一使用
**Xuanwu**：命令为 `xuanwu`，环境变量前缀为 `XUANWU_*`。助手默认叫「玄武」，可以在设置里改名。

## 给玄武安装技能

在「设置 → 高级 → 技能」管理玄武自己的技能库，也可以直接在对话中要求安装、使用、更新、回滚或卸载技能。
支持 Git 仓库、本地目录和直接编写，提供项目级与实例级作用域。想接入一个设备或外部服务，把它的 CLI
说明发给玄武，它会起草成技能；你采纳一次即授权，以后一句话或定时就能调用。详见[技能库使用说明](docs/skills.md)。

## 第三方软件

玄武靠调用别的命令行工具来收消息、跑编码任务。**安装器默认只装玄武自己**，
用到哪项功能再装对应的工具。`dws`、`lark-cli` 和 herdr 可以一键安装，其余要自己装：

| 软件 | 什么时候需要 | 安装 | 登录 |
| --- | --- | --- | --- |
| [`dws`](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli)（钉钉 CLI） | 接收钉钉消息、以你本人身份回复 | `npm install -g dingtalk-workspace-cli` | 在玄武里点「授权」；需要企业管理员开通授权 |
| [`lark-cli`](https://github.com/larksuite/cli)（飞书 CLI） | 接收飞书消息、以你本人身份回复；只用飞书机器人当联系渠道时不需要 | `npx @larksuite/cli@latest install` | 在玄武里点「授权」，会引导你建飞书应用 |
| [Codex CLI](https://developers.openai.com/codex/cli/) | 用 Codex 执行任务（默认） | `npm install -g @openai/codex` | `codex login` |
| [Claude Code CLI](https://code.claude.com/docs/en/setup) | herdr 模式必需；默认 SDK 模式已自带运行程序，装了 CLI 便于登录订阅账号 | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude auth login` |
| [herdr](https://herdr.dev/docs/install/) 0.9.5 或更新 | 只有把 Claude 切到[原生终端模式](#claude-原生终端herdr)时需要 | `curl -fsSL https://herdr.dev/install.sh \| sh` | 无需登录 |
| [Antigravity CLI](https://antigravity.google/docs/cli/install)（`agy`） | 只有用 agy 执行任务时需要 | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | 运行 `agy`，用 Google 账号登录 |
| [Pi CLI](https://github.com/earendil-works/pi) | 只有用 Pi 执行编码任务时需要；玄武助手自己用的 Pi 已内置 | `npm install -g @earendil-works/pi-coding-agent` | 在 `pi` 里登录 |
| Node.js / npm | 上面用 `npm` / `npx` 安装的工具；Qoder（程序已自带，但要用 Node.js 运行） | [nodejs.org](https://nodejs.org/) | 无 |
| Git | 项目任务、改动核验 | 系统包管理器 | 无 |

- **一键安装。** 三种方式任选：让 Agent 代装时，它会先问你要哪几个；自己运行安装命令时，在 `bash` 前加
  `XUANWU_INSTALL_TOOLS=dws,lark-cli,herdr`（或 `all`）；上手引导第 1 步也会列出来，勾选就装。之后想补装，
  `dws`、`lark-cli` 在 设置 → 来源插件，herdr 在 设置 → AI 连接（切到 herdr 模式后），远程节点也可以。都装到 `~/.local`，
  不需要管理员权限，来源是各工具的官方安装脚本或 npm 包。`lark-cli` 要求电脑上已有 Node.js。
- **装在执行任务的那台机器上。** 消息 CLI 装在玄武所在的机器；Codex、Claude、agy、Pi、herdr 装在实际跑任务的
  机器，用了[远程节点](#远程节点测试版)就是那个节点。
- **自己装的工具，最好在装玄武之前装好。** 后台服务使用安装玄武那一刻终端里的 `PATH`，外加 `~/.local/bin`。之后才装、
  并且装在其他新目录里的工具，玄武会找不到：在能运行该工具的终端里重新运行一次玄武的安装命令即可，数据不受影响。

## 安装玄武和 Xuanwu Skill

玄武自带 Issue 管理 Skill。安装后，Codex 或 Claude Code 可以替你注册项目、创建与启动 Issue、
查看执行状态，以及处理重试和取消；真正执行 Issue 的 Coding Agent 由玄武统一调度。

### 让 Agent 安装全部内容（推荐）

把下面这一句发给 Codex 或 Claude Code：

```text
按 https://github.com/williamnie/xuanwu/blob/main/docs/agent-install.md 安装玄武
```

[这份说明](docs/agent-install.md)是写给 Agent 看的：装前检查、先告诉你要装什么并问你要不要
钉钉、飞书、herdr 这些工具、安装命令、怎么判断装好、帮你在浏览器里登录，以及常见报错怎么处理。Agent 会顺带给自己装好 xuanwu Skill，全程不读取、
不转述你的访问 Token。安装器要下载 Release 并注册用户级后台服务，Agent 会请你批准一次在沙箱外运行。

### 已克隆仓库，只安装 Skill

```bash
./scripts/install-agent-skill.sh codex   # 安装到 Codex
./scripts/install-agent-skill.sh claude  # 安装到 Claude Code
./scripts/install-agent-skill.sh all     # 两边都安装
```

默认安装位置：

```text
Codex        ${CODEX_HOME:-$HOME/.codex}/skills/xuanwu
Claude Code  $HOME/.claude/skills/xuanwu
```

验证 Codex Skill 已安装：

```bash
test -f "${CODEX_HOME:-$HOME/.codex}/skills/xuanwu/SKILL.md"
```

二进制 Release 安装器会携带与二进制同版本的 Skill，并默认安装到 Codex。需要改为安装到
Claude Code、同时安装到两者，或跳过 Skill 时，可在安装命令前分别设置：

```bash
export XUANWU_AGENT_SKILL_TARGET=claude  # 或 all、none；默认 codex
```

自定义 Skills 根目录时使用 `XUANWU_CODEX_SKILLS_DIR` 或 `XUANWU_CLAUDE_SKILLS_DIR`。
安装完成后，在 Coding Agent 的下一轮对话或新会话中使用 Skill。

把 Xuanwu Skill 安装到 Claude Code，与在玄武中选择 Claude 作为执行 Provider 是两件事；
安装 Skill 不会改变任务由谁执行。

安装后直接说人话即可：`我列了 10 个 Issue 在玄武里，现在启动这 10 个，你自己看着做。`

## 安装 Release

### 前置条件

- ARM64 或 x86_64 的 macOS / Linux；
- `curl`、`tar`，以及用户级 `launchd` 或 `systemd` 会话。Linux 上安装器会开启用户 linger，
  让玄武在退出登录后继续运行；需要 root 才能开启时，安装照常完成，并提示你自己运行一次
  `sudo loginctl enable-linger $USER`。

可选：已登录的 [Codex CLI](https://developers.openai.com/codex/cli/)。装了的话，玄武助手直接复用你的 ChatGPT
登录，也能跑 Codex 会话；没装也行，上手时用 ChatGPT / Claude 订阅账号或 API Key 登录。
钉钉、飞书、Claude 原生终端等功能还需要别的工具，可以让安装器一起装，见[第三方软件](#第三方软件)。

### 新玄武

当发布清单里的 `storage_compatibility` 是 `core-home` 时，下面的命令安装中枢并设置自启。再运行一次就升级。

```bash
curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | bash
```

打开 http://127.0.0.1:3570，用 `~/.xuanwu/core-release/app/xuanwu code` 取登录码。
另一台电脑只用来干活时，从中枢「设备」页拿配对串，在那台电脑上把上面命令末尾的
`| bash` 换成 `| XUANWU_PAIR='配对串' bash -s -- node`。配对串要保密。以后升级不用再带它。

升级会先停服务，在 `~/.xuanwu/core-release/previous` 保留上一版程序、服务配置和整份数据。
这份本机备份含登录凭据，请妥善保管。启动或连接失败会自动退回。
卸载用 `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`，保留备份和数据
（中枢在 `~/.xuanwu/core-home`，干活端在 `~/.xuanwu/core-node`）。

从 v0.4.x 切换时，安装器会先请你确认，再停掉老服务并关闭它的自启。旧程序和数据留在原处，
不会自动导入，新玄武需要重新配对。想换回去，先在新玄武里断开钉钉，再运行
`bash ~/.xuanwu/core-release/app/install-release.sh restore-old`，会卸载新程序并恢复原来的服务。

### 旧版发布包（v0.4.x）

安装器会下载匹配平台的产物、校验 SHA-256 checksum、默认安装 Codex 的 Xuanwu Skill，并注册
Web Gateway、Runner Core 和 Agentic Worker 用户服务。仓库公开后的 Release 还会发布 GitHub
provenance attestations，安装器在可用时会一并验证：

```bash
export XUANWU_ADDR=127.0.0.1:3008
curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | XUANWU_VERSION=v0.4.5 bash
```

在终端里运行安装器时，装完会自动在浏览器里打开玄武并登录。以后随时可以：

```bash
xuanwu open          # 打开浏览器，自动登录
xuanwu open --print  # 只打印登录链接，比如通过 SSH 隧道在另一台电脑上打开
```

登录链接把 token 放在 `#` 后面（不会发到服务端），页面收下后立即从地址栏抹掉；链接等同密码，别发给别人。
进去以后，上手引导会带你接模型、认识你的项目、接上消息。

```bash
xuanwu-daemon status
xuanwu-daemon doctor
```

默认安装路径：

```text
二进制  ~/.local/bin/xuanwu
状态    ~/.local/state/xuanwu
数据库  ~/.local/state/xuanwu/runner.db
Token   ~/.local/state/xuanwu/auth_token（权限 0600）
```

全新交互式安装会在终端打印一次自动生成的 Remote access token；重启和升级不会再次打印。之后可在
服务器上读取：

```bash
cat ~/.local/state/xuanwu/auth_token
```

如果是在 macOS 上从源码执行 `./deploy.sh` 部署到 launchd，默认路径不同：

```bash
cat "$HOME/Library/Application Support/xuanwu-bun-live/state/auth_token"
```

自定义部署请以 `XUANWU_AUTH_TOKEN_FILE` 或 `XUANWU_STATE_DIR` 为准。

浏览器首次打开时会进入连接页，将这个 token 保存到当前浏览器。登录后可在
**设置 → 高级 → 运行环境 → Remote access token** 中轮换；旧 token 会立即失效，新 token 只显示一次。
如果通过 `XUANWU_AUTH_TOKEN` 管理凭据，UI 会禁用轮换，需要在部署环境中修改。

如需修改监听地址、状态目录、Codex 可执行文件或 Claude Provider，请查看
[`scripts/install-release.sh --help`](scripts/install-release.sh) 和
[Provider 设置说明](docs/provider-settings.md)。局域网或远程访问必须保留 bearer token，
并在服务前使用 TLS 反向代理或 SSH tunnel。

重要状态投入使用前，请先阅读[发布、升级与回滚](docs/runbooks/release-upgrade-rollback.md)和
[备份与恢复](docs/backup-restore.md)。

## 从源码运行

前置条件：[Bun](https://bun.sh/)、Node.js/npm、Git，以及已登录的 Codex CLI。
要接钉钉、飞书或使用 herdr，另外装好对应的[第三方软件](#第三方软件)。

```bash
git clone https://github.com/williamnie/xuanwu.git
cd xuanwu
./dev.sh
```

`dev.sh` 会安装缺失的前后端依赖，在 `127.0.0.1:3569` 启动 Bun API，并在
<http://127.0.0.1:3568/> 启动 Vite。它是前台开发命令，终端退出后两个进程都会停止。

macOS 从源码安装后台服务：

```bash
./deploy.sh
```

完整开发和运维命令以[架构索引](docs/architecture/README.md)与
[runbooks](docs/runbooks/)为准。

## 远程节点（测试版）

玄武默认只调度部署机本地的项目和编程工具。在其他机器上运行 Agent 端后，那台机器上的项目和
Codex / Claude / agy / Pi / Qoder 也能由同一个玄武调度：

1. 在 **设置 → 项目 → 远程节点** 中添加节点，复制只显示一次的启动命令。
2. 在节点机器上（已安装 `xuanwu` 并登录对应编程工具）运行：

   ```bash
   XUANWU_NODE_TOKEN=<密钥> xuanwu node --hub http://<玄武地址> --root ~/code
   ```

   `--root` 可重复，限定玄武能在哪些目录里运行 agent；不配置时拒绝所有项目。
   `--max-parallel` 设定该节点同时执行的任务数（默认 1）。长期运行改用
   `xuanwu node install ... --start`，注册为开机自启、退出后自动拉起的 systemd / launchd 服务，
   配置（含密钥）写入权限 0600 的 `~/.xuanwu/node.json`。
3. 添加项目时选择 **运行位置**，填写节点上的项目路径。

节点主动连回玄武（SSE 下行 + HTTP 上行），玄武不需要能访问节点。任务、日志和状态都存在玄武
数据库中，**验收统一由中心的玄武完成**：中心经节点执行只读 git 收集证据、读取会话摘要，按验收
结果在原节点上重试或在原会话中续跑，全程无人值守。中心与每个节点各有独立的并发名额。中心或节点
重启后，节点上仍在执行的任务会被重新接上；节点丢失的任务立即收口。

人工审核后要求修改时，任务在原节点的原会话中继续；对话页也可以在远程项目上新建和续写会话，
节点会话里的审批请求会出现在中心的页面与飞书通知中，并在原节点上处理。

测试版面向内网 / Tailscale，未针对公网加固；节点经非内网地址连接、或版本与中心不一致时页面会提醒。
设计见 [远程节点方案](docs/design/remote-agent-plan.md)。

## 运行资源限制

Core 的状态统计使用索引，事件投影仅缓存当前批次涉及的字典项，并在行与行之间检查时间预算。
MCP 和 Git 子进程限制并发、输出和总时限；SQLite 单条语句仍同步执行。

Guardian 事件收件箱的健康检查与 FIFO 消费使用活跃事件部分索引，已消费的审计历史不会增加
这些查询的工作量。默认每批最多读取 50 条，批次之间让出事件循环，每轮最多处理 250 条。
剩余事件保持 pending，下一轮继续；`guardianDecisions.truncated=1` 表示触及本轮上限后仍有积压。
现有健康检查频率和陈旧事件阈值保持不变。验证方式和历史保留边界见
[Guardian inbox 运维说明](docs/runbooks/guardian-inbox.md)。

SSE 响应队列超过 1 MiB 时会断开慢客户端，客户端应重连并重新读取当前快照。
Run 日志采用异步保序持久化，每个 Run 的队列限制为 32 MiB / 1,024 项，队列或写入失败会在
Run 收尾时明确报错。会话元数据读取跳过转录；Pi 历史分页及 Pi/Claude 全历史读取设有明确
资源上限，超限不会静默返回截断历史。慢 SQL 日志包含时间、进程 ID 和不含参数值的调用栈。

## 验证代码

```bash
cd backend-ts && bun test --timeout 60000
cd ../frontend && npm run lint && npm run build
cd .. && node scripts/repository-hygiene-audit.mjs --json
```

六条确定性、隔离的 Golden Journey fixture 可统一重放：

```bash
bun scripts/run-golden-journeys.ts
```

Fixture 通过不代表真实 Provider 账号、外部 Connector、浏览器会话或生产部署健康；需要凭据
和外部环境的 live acceptance 必须单独执行并保留证据。

## 安全

玄武可以在宿主机执行工具并修改代码仓库。Provider、Connector、Skill、MCP Server 与项目指令
都应被视为可信计算边界的一部分。必要时使用独立系统账号，审查 Permission/Approval 策略，
不要把 token 写入 Issue、日志或截图，也不要在无鉴权条件下暴露服务。

安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可证

玄武是采用 [Apache License 2.0](LICENSE) 的开源软件。遵守许可证条款即可进行使用、修改和
分发，包括商业用途。分发本项目或衍生版本时，必须按许可证要求保留相关许可与署名声明，
包括适用时的 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

## Claude 原生终端（herdr）

在 设置 → AI 连接 中把 Claude 切换为「herdr 原生终端」（中心与各节点分别切换，立即生效），即可在 herdr 终端运行交互式 Claude。
执行节点需已安装 herdr 0.9.5 或更新版本与 Claude CLI（[安装命令](#第三方软件)）；herdr 服务由玄武自动启动并维护专用会话 `xuanwu`。
默认 SDK 模式不变。详见 [安装配置及限制](docs/claude-herdr.md)。
