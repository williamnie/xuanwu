# 玄武 / Orca 及 AI Agent 竞品深度调研（2026-12-27） · v2 产品架构及开发规格

[打开 23 张静态产品逻辑图谱](./Xuanwu-Product-Logic-Atlas.html)（可离线浏览 SVG，无需安装 Mermaid 或打开网页）。

**结论：玄武不应该再把“多 Agent 工作台”当成主要卖点。** Orca、T3 Code、Agent Orchestrator 等已把多终端、worktree、手机遥控、跨机器任务和部分自动验收做成产品；另一方面，Nod、OpenClaw、Hermes Agent 正在占据个人助理入口。玄武最值得验证的差异，是为工程师提供一个始终在线、能理解原始交代、主动收集事项、把活交给正确电脑上的现有 Agent，并对照验收标准交付的个人中枢。

**建议：** 第一优先亲测 Orca，其次 Agent Orchestrator、T3 Code、Nod、Hermes Agent。不是全部复刻，而是用同一组任务检查它们与玄武在跨设备、任务恢复、验收证据和低打扰方面的真实差距。

调研日：2026-12-27（北京时间）。范围：公开 GitHub 仓库、官方文档、发布记录，本机玄武代码和现有调研；使用 Deep Research 技能，分三路并行核查桌面竞品、Orca、远程/编排，另从个人助手方向复核。共覆盖 30 余个相关项目及产品，不代表穷尽整个市场。GitHub Stars/Issues/PR 是当日页面近似快照，不代表付费用户、收入或质量；Issues 和 PR 数也不能直接作为缺陷率。本次没有安装竞品、调用付费 API 或执行实际故障恢复测试。

# 1. 先对齐玄武正在开发的产品

**比较基准不是旧版 v0.4.5。** [公开主仓库](https://github.com/williamnie/xuanwu)仍以工程师个人助手和多 Provider 任务交付为定位，GitHub 当日约 2 Stars；本机新分支 feat/matter-session 的 HEAD 为 b068ea01（12 月 27 日）。本机 README 说明远端可隔离试跑的指定提交为 916afc4e，主分支与 v0.4.5 发布包仍属旧版。新版分支实际可达性、分发版本须另核，不将本机开发进度误写成公共稳定版本。

从本机 README、Agent Execution Contract、Provider Matrix、core/packages/issues/issue-loop/SKILL.md、issues.ts 及代码目录核查可见：

- 新玄武：本地 Bun/TypeScript 中枢、SQLite 数据，对话、待办、提醒、记忆、插件、项目、Issue 看板、跨电脑执行节点、网页/手机/桌宠共用对话；钉钉、飞书接收消息并辅助处理；日报是新版功能。

- 执行：根据项目、电脑、Provider 分派给现有 Agent；旧版记录 Codex 和 Claude Code 已有真实任务验收，Antigravity/Pi/Qoder 为 preview。不能把旧版 Provider 矩阵直接当成本机新版每个适配器均已生产验收。

- 新版 Issue 流程已经规定：排队前写验收标准；检查提交、未提交文件及实际测试；高风险或大改动只派一轮独立复查，补两次仍不符则交主人决定；检查用户是否已自己完成，避免重复执行。这些已经存在，不应重新造一套近似状态机。

- 安全与可用性：新文档明确凭据隔离检查、设备配对/撤销、备份、回滚；手机目前是 LAN 模式，离家需要 VPN，设备 HTTP 只适合可信网络。真机配对、跨重启恢复完整性、审批防重复和验收卡能否一眼看懂仍需逐项实测，而不是默认已 solved。

玄武的新定位横跨三个市场：**Agent 工作台 × 个人助手 × 任务交付系统**。评估必须分别看，不可简单按 Star 排名。

# 2. 最重要的竞品地图

## A. 多 Agent 工作台、IDE 与办公桌面

| 项目（官方来源） | Stars / 许可 | 关键能力与判断 |
| --- | --- | --- |
| [Orca](https://github.com/stablyai/orca) | 215.4k / MIT | Agent IDE、Bots、移动端、远程 runtime、任务 DAG；最高优先级 |
| [T3 Code](https://github.com/pingdotgg/t3code) | 113.6k / MIT | 多端共享 Server thread、worktree、跨 Agent handoff、PR；会话与移动端标杆 |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | 29.1k / Apache-2.0 | 看板、优先级、隔离 workspace、内联 review；[官方云已停止](https://github.com/BloopAI/vibe-kanban/releases)，仍可研究本地/自托管 |
| [Paradev（原 Superset）](https://github.com/ParadevAI/Paradev) | 17.7k / MIT | 本地免费，远程/集成/自动化有付费；CLI/Chat 切换、同题竞赛、差异批注、端口预览 |
| [Emdash Classic](https://github.com/generalaction/emdash) | 6.4k / Apache-2.0 | 跨平台、SSH/SFTP、本地 SQLite、生命周期 hooks、issue 集成；[近期修复](https://github.com/generalaction/emdash/releases)关注 worktree 删除与 Stop 耐久性 |
| [Alma](https://github.com/yetone/alma) | 6.3k / MIT | Go/Mygo 原生 GUI、Node sidecar 正迁移 Go、移动端、加密 relay 与会话记录；值得看简洁跨端体验 |
| [Nimbalyst](https://github.com/Nimbalyst/nimbalyst) | 2.2k / MIT | 文件/会话互链、视觉文档 diff、Markdown/Mermaid/Excalidraw、移动 review |
| [Crystal](https://github.com/stravu/crystal) | 3.1k / 已弃用 | Nimbalyst 前身；不应重复计入活跃竞争项目 |
| [Parallel Code](https://github.com/johannesjo/parallel-code) | 1.1k / MIT | macOS/Linux，worktree、多任务分类与 PR；结果导向 UI |
| [Mayoi](https://github.com/sorrycc/Mayoi) | 777 / MIT | Go GPU 原生编辑器、SSH 文件/Git/终端、Agent session 插件；相邻工具而非完整任务中枢 |
| [Agetor](https://github.com/alamops/agetor) | 150 / MIT | 本地 Kanban、原生 CLI 协议、外部 session 导入、完整 issue 评论导入、预设与备用账号 |
| [Daintree](https://github.com/daintreehq/daintree) | 94 / 未核 | 跨 host SSH、加密审批 relay、worker handback 与任务完成分离；小项目但设计值得看 |
| [wta](https://github.com/zakrad/wta) | 5 / MIT | Worktree + tmux，机器可检验完成条件、限制重试、独立 review |
| [Agent Board](https://github.com/calca/agent-board) | 0 / MIT | VS Code 扩展、MCP/GitHub Issues、worktree/diff/PR；实验样本 |
| [Tendeck](https://tendeck.app/) | 未见公开源码 | Mac 原生看板、金色待审批卡、费用/测试、跨 Agent 分派；官网 $59 买断含一年更新、续更 $29/年，7 天试用 |
| [Conductor](https://www.conductor.build/) | 未见公开仓库 | Mac 本地/云 workspace、iOS/API、共享 workspace/协同；[官方文档](https://www.conductor.build/docs) |

对比要点：T3 Code、Paradev、Alma、Emdash 是值得亲自用的相邻工作台；Vibe Kanban 的产品生命周期说明“有大量 Star”也不代表云业务成立；Tendeck 买断模式值得借鉴，但其价格不代表玄武的付费意愿已经得到验证。

## B. 任务调度、Issue-to-PR、远程执行及基础设施

| 项目 | Stars / 许可 | 关键能力与判断 |
| --- | --- | --- |
| [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator) | 16.2k / Apache-2.0 | 主 Agent 拆任务，worker 独立 branch/worktree，CI/PR/review 回流，移动端，自托管远端 Linux experimental；直接对标 |
| [OpenHands](https://github.com/OpenHands/OpenHands) | 96.5k / MIT | Agent Canvas 多 Agent、多执行后端、ACP、schedule/webhook、Slack/GitHub/Linear/Notion；直接竞争 |
| [OpenAI Symphony](https://github.com/openai/symphony) | 28.7k / Apache-2.0 | Issue 状态驱动、workspace、Codex、CI/验收；规范 + 实验性 Elixir reference，不是通用桌面工作台 |
| [Happy](https://github.com/slopus/happy) | 25.2k / MIT | 手机原生界面、E2EE relay、推送、现有订阅、会话和协作 |
| [Yep Anywhere](https://github.com/kzahel/yepanywhere) | 574 / MIT | CLI 历史发现/恢复、服务器持有进程、手机审批、队列/定时 follow-up、差异批注、LAN 或加密 relay |
| [Codeman](https://github.com/Ark0N/Codeman) | 875 / MIT | tmux、SSH attach、mobile xterm、审批和 idle 推送；服务重启恢复不是进程跨主机重启 |
| [CCPM](https://github.com/automazeio/ccpm) | 8.5k / MIT | Agent Skill：PRD→Epic→GitHub Issues→依赖并行；非桌面 App |
| [Legax](https://github.com/zhanex/legax) | 11 / MIT | Relay + 多主机 daemon、lease/generation/handoff、MCP、限制 DSL、重试证据；规模小，架构相关度高 |
| [Lectern](https://github.com/JeremiahM37/lectern) | 4 / MIT | 本地、SSH、Proxmox LXC、独立 sandbox 调度与每机并发 |
| [Chipping Orchestrator](https://github.com/chippingway/chipping-orchestrator) | 19 / Apache-2.0 | GitHub 标签状态机、多 repo、独立 review，证据绑定当前提交；默认运行权限需谨慎 |
| [Maestro AI](https://github.com/chanakya-net/Maestro-AI) | 2 / AGPL-3.0 | CLI 路由、分解、恢复、验证、PR；实验样本 |
| [Optio Orchestrator](https://github.com/devopstoday11/optio-orchestrator-ingens) | 0 / 许可类型待核 | K8s、Pod/worktree、Redis 队列、GitHub/Linear、CI 回流；不是成熟度证据 |
| [AgentDock](https://github.com/Nigh/AgentDock) | 6 / MIT | Go/Svelte/xterm，relay 通过出站连接管理多设备终端 |
| [agent-remote](https://github.com/jxw1102/agent-remote) | 13 / MIT | Python daemon，手机/浏览器远程连接单机 |
| [Hatice](https://github.com/mksglu/hatice) | 174 / MIT | Symphony 思路、Claude SDK + WORKFLOW |
| [Linear Cloud Coding Agent](https://linear.app/docs/linear-cloud-coding-agent) | 商业产品 | issue 原生编程 Agent，按 credits/runtime 等口径计费 |
| [Devin Desktop](https://devin.ai/desktop) | 商业产品 | ACP、本地/云交接与独立 VM |

此外，[Agent Remote Control](https://github.com/xuangong/agent-remote-control)、[Codey](https://github.com/its-ahoh/codey)（19 Stars/MIT）、[CloudCode](https://github.com/alexchaomander/CloudCode)、[Garcon](https://github.com/cfal/garcon)、[WorkerDeck](https://github.com/workerdeck/workerdeck) 属于值得继续纳入观察的远程会话/嵌入式控制工具；本次未统一核查它们的所有架构与许可。

近期发布证据：[Agent Orchestrator v0.16.2（12/19）](https://github.com/OrchestratorInc/agent-orchestrator/releases/tag/v0.16.2)、[OpenHands v1.60.0（12/24）](https://github.com/OpenHands/OpenHands/releases/tag/v1.60.0)、[Codeman 1.53.0（12/14）](https://github.com/Ark0N/Codeman/releases/tag/codeman%401.53.0)、[Yep Anywhere Desktop v0.16.0](https://github.com/kzahel/yepanywhere/releases/tag/desktop-v0.16.0)。优先级以产品相关性和可验证设计为准，不按项目 Star 大小一刀切。

## C. 注重长期记忆与主动工作的个人助手

| 项目 | Stars / 许可 | 玄武值得研究的部分 |
| --- | --- | --- |
| [OpenClaw](https://github.com/openclaw/openclaw) | 396.9k / MIT | 多端 gateway、长期记忆、事件意图、沙箱体系；[记忆来源与删除](https://docs.openclaw.ai/concepts/memory-provenance)、[个人助手测试集](https://docs.openclaw.ai/concepts/personal-agent-benchmark-pack) |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | 276.5k / 许可以仓库文件为准 | 学习型技能、独立 profiles、cron、终端后端；[Kanban CLI](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/reference/cli-commands.md)已含评审/重试/幂等键/工作区/通知 |
| [Nod（n8n）](https://github.com/n8n-io/nod) | 8.1k / Apache-2.0 | 本地个人助理、独立工作空间与浏览器、审批、主动任务；[12/24 发布记录](https://github.com/n8n-io/nod/releases)可见主动工作、停止原因及定时投递结果区分 |
| [Push](https://github.com/owainlewis/push) | 206 / MIT | 薄桥接，复用 Claude Code/Codex/Pi 原本的 Runtime；iMessage/Telegram/Slack、Markdown job 和 Git-backed 配置 |
| [Codey](https://github.com/its-ahoh/codey) | 19 / MIT | 本地 macOS 工作台/多 Agent 团队/语音/对话渠道 |
| [Boop](https://github.com/raroque/boop-agent) | 本次未重查 | iMessage 助理、前台分派后台执行，属于前次本机调研的补充候选 |
| [Hindsight](https://github.com/vectorize-io/hindsight)、[gbrain](https://github.com/garrytan/gbrain) | 本次未重查 | 记忆的证据、分层、冲突检测；基础设施，不是直接替代玄武 |

**判断：** Nod、OpenClaw、Hermes 与玄武新定位的重合度非常高，不能只拿 IDE 来比。Hermes 已经具有 Kanban、worker 生命周期、项目工作区等能力，尤其值得重新评估，而非沿用“只是聊天机器人”的旧印象。玄武的工程师专用交付路径仍然有机会，但必须靠实测建立。

# 3. Orca 专题：为什么必须重点看

## 3.1 产品与规模

本报告最终锁定的是 [stablyai/orca](https://github.com/stablyai/orca)，而非 GNOME 屏幕阅读器、Plotly Orca 或其他同名项目。官方仓库约 215.4k Stars、14k Forks、40,412 commits，Issues/PR 均显示 5k+（页面显示上限而非精确数）；[最新稳定 v1.4.323](https://github.com/stablyai/orca/releases/tag/v1.4.323)为 12 月 25 日发布。MIT 许可。规模说明关注度很高，不说明活跃用户数或付费转化。

官方定义已升级为一个可运行 Agent 和 Bots 的开发环境：[产品文档](https://orca.dev/docs)、[源码 package.json](https://github.com/stablyai/orca/blob/main/package.json)。其技术栈为 Electron/React，结合 Monaco、终端组件、Native 模块，仓库包含 desktop/mobile/cloud 相关目录以及 Playwright 测试、启动和空闲性能基准。没有独立实测，不能断定比玄武快或占内存更少。

## 3.2 功能与差异

| 能力 | Orca 的设计 | 玄武应怎样判断 |
| --- | --- | --- |
| 并行执行 | 每个任务可建独立 Git worktree、真实终端或结构化 Chat | 比较同项目多任务冲突；不是默认每条用户消息都建 worktree |
| 上下文 | Chat 与 CLI 互切、已有会话恢复；可将焦点定位至远程 task terminal | 主人自己开的会话能否顺利认领、续写，且不串项目 |
| 审查 | 内联 diff 评论、PR/CI、浏览器元素反馈给 Agent | 把 review 入口接到已有验收流程，避免重复做完整 IDE |
| 跨设备 | 本地、SSH、远程常驻服务器、单 worktree cloud VM（实验） | 本机/家中 Linux 的统一任务身份、离线后能否重取结果 |
| Bots | 独立记忆、定时、Slack/GitHub/Linear 等入口，可从手机控制 | 直接威胁玄武的常驻助手逻辑；对比是否从原始需求走到真正验收 |
| 编排 | Run、Task、Dispatch、依赖、worker、decision gate、消息与唤醒 | 借任务与尝试分离思路；保留玄武当前轻量 Issue 队列，避免大而全 DAG |
| 移动端 | iOS、Android，推送提醒、回复/确认、远程会话 | 建议先对比审批聚合、失败原因和一键回到当前任务 |

证据：[worktree](https://orca.dev/docs/model/worktrees)、[编排 CLI](https://orca.dev/docs/cli/orchestration)、[运行模式](https://orca.dev/docs/ways-to-run)、[会话恢复](https://orca.dev/docs/model/session-restore)。

## 3.3 Orca 的重要限制（不是推测）

- 编排功能仍标 experimental；文档说明当前实验面板和开关暂不可用。Run 是持久命名空间与收件箱，本身不负责任务自动调度或 worker 放置。其任务完成回执不等于用户真实业务验收完成。

- 后台 daemon 持有 PTY，关闭 Orca 或 UI 崩溃可以保活并重新挂载；整机重启、daemon 崩溃后旧 Agent 进程消失，只恢复布局与滚动历史，需重新启动 Agent。不要将这类会话恢复宣传成跨重启执行保证。

- Worktree 隔离 Git 修改，不保证密钥、文件、网络隔离。外部 Bots 权限默认宽松，第三方可能通过 Bot 触发主人授权范围内的操作。

- Slack/GitHub/Linear/webhook 等通过 Orca Cloud 中继，主机向外连接；部分文本可能在云端保留，Google 自建 OAuth 走直连但模型仍可能看到相应内容。不能把“本地运行”理解为所有数据不出设备。[Bot 安全说明](https://orca.dev/docs/bots/security)、[遥测说明](https://orca.dev/docs/telemetry)。

## 3.4 如果我们亲测，需要装什么？

官方 [安装文档](https://orca.dev/docs/install)支持 macOS Apple Silicon/Intel、Windows x64/ARM64、Linux AppImage/deb/rpm，macOS 要求见官方文档（13.4+）。你的 M4 Pro Mac mini 是适合的第一台试验机。只在现有 Git 测试项目中运行，用自己已有 Codex/Claude 订阅；不需要重新部署 LLM，也不需要 GPU。客户端 MIT 免费，模型调用、服务器与 VM 资源仍是自有成本；企业服务需询价。

macOS 官方 Homebrew cask：`brew install --cask stablyai/orca/orca`；裸 `orca` 指向无关 Plotly 工具。Linux CLI 名称 `orca-ide`。桌面本地试验后再决定是否在 Hermes 或 R9 上装 remote server，先不打开公网端口、不接真实钉钉和生产项目。此处仅是建议，本次未安装任何软件。

另一个相关但不是同一产品的 [VirtusLab/orca](https://github.com/VirtusLab/orca) 为 Apache-2.0、227 Stars、Scala CLI/可编排工作流；[文档](https://orca.virtuslab.com/latest/)将 plan→implement→review/fix 流程、检查、提交与恢复交给程序约束。它适合参考确定性验收，而非主要 GUI 竞品。

# 4. 市场威胁与优先研究顺序

以下为基于定位、公开功能和证据充分程度的主观战略排序，不是独立实测评分。

| 优先 | 对象 | 主要对标与原因 |
| --- | --- | --- |
| S | Orca | 产品覆盖最广，从 IDE 延伸到 Bots、远程、编排，可能同时挤压玄武两侧 |
| S | Agent Orchestrator | 执行→PR→CI→review 的工程师交付闭环，与 Issue 路径正面重合 |
| S | OpenHands / Symphony | 前者多后端 Agent Canvas；后者以 issue 状态机和标准化验收为中心 |
| S | Nod / Hermes Agent | 主动记忆、任务、审批、调度，Hermes 还具有 Kanban 与 worker；个人中枢级竞争 |
| A | T3 Code / Alma / Paradev | 用户体验、跨端共享线程、会话与 worktree 管理标杆 |
| A | Tendeck / Happy / Yep Anywhere | 审批、手机操控、低打扰、会话回归与价格包装 |
| A | OpenClaw | 生态和用户心智强；学习记忆与事件策略，而非复制所有渠道 |
| B | Emdash / Nimbalyst / Mayoi / Daintree / Legax / Chipping | 聚焦差异反馈、原生 UI、会话恢复、幂等与证据等单点设计 |
| C | CCPM、wta、Hatice、Optio 等 | 调度和工程结构参考，不能按小项目的文档宣称实测成熟 |

GitHub 活跃度补充：Orca 5k+ Issues/5k+ PR、T3 Code 869 Issues/2.1k PR、Paradev 622/868、Alma 245/101、Vibe Kanban 338/143、Emdash 43/60、Agent Orchestrator 1.6k/1.1k、OpenHands 784/739。均是浏览时页面计数，不能直接横比缺陷密度。发布记录与具体 issue 解决质量比累计 commit/Star 更重要。

# 5. 我建议玄武怎么做

## P0：把已存在的核心能力变成用户看得见、信得过的成果

**不是重新设计看板，而是让主人不必反复催问“做完了吗”“能用了吗”。**

1. 统一验收回执：每次完成用一张卡显示原始需求、实际改动或 commit、直接相关测试与结果、部署环境、尚未验证的项、下一步。代码完成、自动测试通过、实际部署成功、人工接受要分开。现有 issue-loop 规则已接近目标，先找出 UI/证据缺口，避免重复开发。

2. 真实跨机交付：断网、节点离线、重新启动、多个同名项目、迟到旧任务结果均能验证同一任务归属；任务 ID 与 attempt/dispatch ID 分开，租约过期或旧回执不能覆盖新的运行结果。已经具备的防重复机制应先测，再补缺口。

3. 审批可控：清楚显示谁请求了什么、在哪台机器、具体影响、允许一次还是已拒绝；确认动作不可重复执行，结果未知必须明确，外部消息不能升级为授权。研究 Nod、Legax、Daintree 的细节，而非只看所有功能是否有勾选。

4. 对外产品先实现“能安装、能复现、能放心试用”：README 的公共稳定分支、新版截图和固定源码版本应一致或明确标注过渡状态；新用户在 5 分钟内完成隔离试用，能明确理解如何停止、撤销设备、备份和恢复。再录制真实演示，以前台交代一次和事后验证展示价值。

## P1：改善移动和桌面体验

- 首页优先“等我决定、需要帮助、交付结果”，而不是十几个并发 Agent 窗口。Tendeck 的审批卡、T3/Alma/Happy 的会话恢复与远程互动可作为对标。

- 任务详情可以直接看当前 diff、选中变更行写反馈、转回原 Agent；保留来源 issue、项目和实际机器。借鉴 Orca/Paradev/Emdash，不必重做 IDE。

- 提供可选 worktree 和项目运行环境模板；只有任务并行时需要，用户原有手工改动、已有代码会话要保留。

- 用户已熟悉 Mac mini、Hermes、R9；最好是在安全局域网/VPN 下做同一任务的跨电脑体验，手机只承担要求、审批、查看证据，不需要远程桌面式复杂 UI。

## P2：暂不追求

完整 IDE 编辑/内置浏览器、所有 Agent CLI 适配、通用可视化 DAG、托管云、企业团队平台、复杂 Dashboard、全渠道接入。它们会扩大维护面，而玄武现阶段更需要证明核心工作流稳定。除非真实使用数据说明必须补，否则不建议先做。

商业上可参考 Tendeck 买断、Paradev 本地免费+可选付费远程功能，而不因别人有价格就认定玄武能收费。若考虑面向海外独立开发者销售，先验证用户是否愿意为“跨电脑可靠执行与验收、省去反复追问”付费。先用 5–10 名开发者试用而非功能数量定价。

# 6. 下一步建议：做一次真正的横向验收

挑 Orca、Agent Orchestrator、T3 Code、Nod、Hermes Agent，加玄武本机最新可试版本。统一用无生产凭据、无真实用户信息的临时测试仓库和模拟消息，不改单机现有 Agent 配置。商业产品不必先付费。把同一测试输入应用到每个工具，模型版本、Agent CLI、任务难度、电脑与网络保持一致；不支持的写“不支持/待验证”，不把测试缺失当失败。

| 测试 | 预期验收 |
| --- | --- |
| 1. 任务输入 | 一句带复现与验收要求的 Bug，自动找对项目且不擅自开始 |
| 2. 并行冲突 | 两个 repo 各一任务，同 repo 两个冲突编辑；工作区与结果不串 |
| 3. 已有会话 | 识别主人自己开的 Codex 会话，不重复派活；可以从手机继续 |
| 4. 掉线与重启 | UI 关闭、网络断开、服务重启、整机重启四类分别跑，保住任务、区分进程、避免重复执行 |
| 5. 失败与迟到回执 | Worker 失败、CI 失败、旧结果晚到，不能误报成功；显示失败原因 |
| 6. 验收 | 提交且相关测试通过但未部署，不可宣称生产生效；失败或缺证据可独立交接 |
| 7. 安全 | 模拟恶意 issue/网页/消息指令、重复审批点击、异常授权；仅主人能批准敏感操作 |
| 8. 用户成本 | 每次测试记录人工操作数、需要解释/纠正次数、恢复时间、反馈延迟、空闲 CPU/RSS |

建议产出 6 个产品 × 8 项场景的测试矩阵、失败记录和操作录屏，不用主观“谁最好用”代替实测。首轮重点选 Orca 与玄武，比较第 1、3、4、6 项；只要发现关键差距就先修与产品定位最相关的问题，再扩大。

# 7. 仍未解决的问题

- Orca/各竞品的活跃用户数、真实收入、冷启动/空闲实际性能和大规模可靠性没有独立数据。公开 Star 数很大而玄武小，不应将比例解释成收入比例。

- Orca 编排实验界面、服务器与手机的实际权限和恢复体验仍需在隔离环境试验。未验证部分功能是否已在特定平台版本发布。

- 玄武本机最新版与公开 v0.4.5 的差距较大；未完成新版正式安装、所有 Provider、新设备真机以及跨重启验收，也未检查真实生产数据。

- 竞品的许可证在历史版本可能不同（如 Paradev 原 Superset），任何代码复用前应以实际选定的 commit 的 LICENSE、依赖许可与 NOTICE 为准，尤其 AGPL、非公开源码和商业授权。

**最终建议：** 优先把玄武做成工程师的个人“任务责任人”，而不是多 Agent 窗口管理器。Orca 已是非常强的产品标杆，必须安装隔离体验才能判断真正的差距；但先强化玄武已有验收、跨机、审批和低打扰能力，别为了追赶而丢掉它自己的方向。

# 第二部分 · 产品逻辑、架构拆解与可实施规格（深化版）

**给开发 Agent 的核心指令：先读本节的结论和工作包，再读竞品图，不要把竞品的功能全部搬进玄武。** 本节以本机新玄武 b068ea01 为基准，将竞品功能抽象成产品流程、实体关系和执行边界，再对照现有源码/验收记录提出下一步；前面的市场表仍可作为索引。

## 8. 产品决策：先解决什么问题

目标人群：已经用 Codex/Claude 编程、同时负责多项目的工程师/独立开发者。核心问题不是一个窗口里开几个 Agent，而是**能否把一个真实要求交代一次，玄武持续跟到交付，并且不需要用户监督每个步骤**。

| 用户的工作 | 成功的用户体验 | 不要替代为 |
| --- | --- | --- |
| 同事报告 bug | 主脑理解、查已有会话、说明证据、提 Issue；该问则问 | 自动把所有消息变成任务 |
| 主人让修复 | 正确项目/机器执行，原有会话/改动不中断 | 每个 Issue 强制 worktree |
| 人不在电脑前 | 手机看到真正需要自己决定的事，原话送回明确会话 | 把全部日志推手机 |
| Agent 报完成 | 审核原始验收标准、commit、直接测试、部署条件 | 终端退出即完成 |
| 执行中断 | 确定是在跑、没跑、还是未知；恢复原身份 | 网络断了就重新派一个 |
| 后续变更 | 撤销旧授权，新的需求覆盖旧验收结论；不重复对外动作 | 自动把历史草稿重新执行 |

范围说明：以下 14 个重点产品逐一建模（Orca 三图），另给相邻项目简要流程索引；图用可编辑 Mermaid 表达逻辑，不是竞品官方 UI 截图或反编译数据库。实线代表文档支持的主要流程，虚线/“概念/建议”是关联、推导或待验证；不要用示意图证明未发布功能已实现。玄武现状以 2026-12-27 最新开发分支代码为证据；设计建议、现状、历史旧版 ADR 各自分开。

## 图 01 · Orca：两个入口共享开发环境

```mermaid
flowchart TD
 U["桌面 / 手机 / CLI"] --> W["项目 / Worktree"]
 U --> B["Bot Home Chat / 独立 Chat"]
 C["Slack / GitHub / Linear / Webhook"] --> R["Orca Cloud 中继"] --> B
 F["飞书 / Telegram / iMessage 连接器"] --> B
 S["定时 / 事件规则"] --> B
 G["Google 邮件和日历事件"] --> B
 B --> A["选定 Agent 及其账号权限"]
 B --> W
 W --> T["Terminal / Chat / Diff / Browser"] --> A
 A --> N{"需要人决策?"}
 N -->|是| Q["Needs you 卡片"] --> A
 N -->|否| PR["修改 / Diff / PR / CI"]
 PR --> V["审阅或续作"] --> B
 B --> O["回原会话 / Issue / PR"]
```

两条主用户旅程：打开项目直接写代码，或向 Bot 提任务、Bot 再调度代码工作。第三方入口可能通过云中继；飞书也支持，不能视为玄武独有。主动 Look around 是只读建议，不等于自动开始工作。来源：[Bot 产品机制](https://orca.dev/docs/bots)、[连接器](https://orca.dev/docs/bots/connectors)、[安全](https://orca.dev/docs/bots/security)。玄武借鉴：把对话/收信与 Issue/交付贯通，而非新增多个常驻 Bot 竞争主脑。

## 图 02 · Orca：运行对象 / 主机边界

```mermaid
flowchart TD
 UI["Desktop / Web / Mobile"] --> H["Orca runtime host"]
 H --> P["Project / Repo"] --> W["Worktree / Branch"] --> T["Terminal / Chat / Editor"]
 H --> D["PTY daemon"] --> A["Agent process / native session"]
 T --> A
 H --> B["Bot"] --> C["Home Chat / Chat"]
 B --> M["Bot persona / memory / skills"]
 C -."共享 Bot 记忆".-> M
 C -."可发起".-> R["Run / coordinator inbox"] --> K["Task / 依赖"] --> X["Dispatch / attempt"]
 X -."绑定现有或新 session".-> A
 H --> DB["持久会话 / 布局 / 历史"]
 P -."普通 SSH 执行环境".-> REM["另一台主机"]
```

关键边界：普通 SSH 目标不同于远程 Orca Server（运行时所有者也不同）；worktree 不是安全沙箱；UI 退出而 daemon 仍存活则可重挂，整机重启不能保证进程生存。Run 是 namespace，不负责自动选 worker；概念实体关系不是准确数据库 schema。来源：[运行模式](https://orca.dev/docs/ways-to-run)、[Session 恢复](https://orca.dev/docs/model/session-restore)、[编排](https://orca.dev/docs/cli/orchestration)。玄武借鉴：明确状态归中枢或执行机，禁止误把终端视图当执行对象。

## 图 03 · Orca：实验性 Task / Dispatch 交付

```mermaid
flowchart TD
 T["Run + Task + 依赖"] --> R["ready"] --> D["worker-start / 新 Dispatch"] --> A["执行 Agent"]
 A -->|问题或权限| Q["decision / escalation"] --> A
 A -->|worker_done| V{"是否当前 dispatch?"}
 V -->|否| Z["拒绝迟到完成"]
 V -->|是| E["本次工作成功或失败"]
 A -->|退出未报告| F["失败 / 可重试或熔断"] --> R
 A -->|失联或存活不明| U["检查 worker-show / 收据"]
 U -->|确认可重试| D
 E --> H["Coordinator 审阅"] --> PR["Diff / PR / CI / 后续"]
 E --> C["Release / 归档"]
 C -->|pending 或 unknown| U
```

编排为实验性，面板/开关暂不可用；worker_done 成功表示该次工作完成，不保证发现的问题已修，也不等于测试/发布验收。来源：[Orca orchestration CLI](https://orca.dev/docs/cli/orchestration)。借鉴 dispatch fencing、结果收据、明确 release_unknown；不把它的实验能力当稳定功能。

## 图 04 · T3 Code：Host 所有权与跨端命令

```mermaid
flowchart TD
 D["桌面"] --> RPC["认证 RPC"]
 M["手机 / Web"] --> RPC
 RPC --> C["Host Command / Orchestrator"] --> DB["事件 / 投影 / Receipt / Outbox"]
 DB --> AD["Provider Adapter"] --> P["Codex / Claude / ACP 进程"]
 P --> WT["项目目录 / Worktree"]
 P --> R{"Turn 结果"}
 R -->|等待权限| Q["待审批事件"] --> DB
 R -->|完成或失败| V["状态 / Diff / Checkpoint"] --> DB
 DB --> RPC
 DB --> G["Commit / PR 操作"]
```

Host 持有实际文件、provider、终端与 checkpoint；客户端订阅服务端状态，EventSink 以事务提交事件/投影/回执。来源：[architecture](https://github.com/pingdotgg/t3code/blob/main/docs/internals/01_architecture.md)、[remote](https://github.com/pingdotgg/t3code/blob/main/docs/internals/05_remote.md)。玄武借鉴：同一状态从中枢派生；保留现行 LAN/SSE，不未经证明重写成全量 event sourcing。验收：两端操作同任务、断线后回执与事件不重复，目标 host 不发生变化。

## 图 05 · Paradev：工作区为执行单位，PR 为交付单位

```mermaid
flowchart TD
 T["任务 / Issue / 定时事件"] --> P["Project + 生命周期配置"] --> W{"Workspace 选择"}
 W --> L["本地 Branch + Worktree"]
 W --> C["云独立 Clone"]
 L --> E["持久 Terminal / Agent Session"]
 C --> E
 E --> H["Hooks / Agent 状态"] --> B["Idle / Working / Needs attention / Finished unread"]
 B -->|需输入| E
 E --> D["Diff / 行评论"]
 D -->|修改| E
 D -->|交付| PR["Commit / Push / PR"] --> X["Merge 后清理前检查"]
```

来源：[产品模型](https://docs.paradev.com/superset-model)、[Workspaces](https://docs.paradev.com/workspaces)、[Agent 状态](https://docs.paradev.com/agent-status)、[Codex 启动权限](https://docs.paradev.com/agents/codex)。Workspace 与任务可关联，不是同一对象。默认绕过部分权限保护不能照搬，端口共享也不是安全隔离。玄武借鉴可选 workspace 元数据、行级反馈与归档守卫；现有同项目串行不得未经授权改为并行。

## 图 06 · Alma：原生客户端、会话服务和加密 Relay

```mermaid
flowchart TD
 D["Go / Mygo Desktop"] --> S["Alma Server REST / WS"] --> DB["SQLite / 共享线程账本"]
 S --> H["Herdr / Panes"] --> A["Codex / Claude / Pi Native Session"]
 S --> O["自有 Agent / 模型 / MCP"]
 A --> S
 S --> Q["等待问题 / 权限排序"]
 PH["iOS SwiftUI / Android Kotlin"] <-->|E2EE| R["Relay 转发"] <-->|WSS| S
 Q --> PH
```

来源：[Alma repo](https://github.com/yetone/alma)、[Herdr](https://alma.now/docs/features/herdr)、[移动端](https://alma.now/docs/guide/mobile)、[Relay 协议](https://github.com/yetone/alma-relay/blob/main/docs/PROTOCOL.md)。Go Server 迁移中，现有 sidecar 不应画成完全退出。远程配多台主机不等于同步一个全局 DB。玄武借鉴 host-scoped 寻址、权限卡与撤销；优先改善目前 LAN/VPN 可靠性，不先运营公网中继。

## 图 07 · Tendeck：用户只关心等我的卡片

```mermaid
flowchart TD
 P["选择项目 / Agent"] --> C["任务卡 / 可选副本"] --> W["工作中：终端或会话"]
 W -->|需输入或权限| Y["金色 Waiting on you"] --> U["桌面 / 等我 / iPhone"] --> W
 W -->|异常或限流| F["错误与重试入口"] --> W
 W -->|报告完成| R["耗时 / 成本 / 改动 / 测试"]
 R -->|继续修改| W
 R -->|人确认或保留| E["交付 / 保留"]
 P --> S["定时 / Agent 分派"] --> C
 H["私网 Docker server 或 Mac 引擎"] -."承载".-> W
```

来源：[官网及价格](https://tendeck.app/)、[Agent](https://tendeck.app/agents)。闭源可见 UX 推导，状态名称不是正式枚举；未实测任务成本或断线。玄武借鉴显示“为什么要我”、耗时/测试证据、从卡片送回原权限请求。

## 图 08 · Agent Orchestrator：PR 和审查回流

```mermaid
flowchart TD
 A["Desktop / CLI / 可选 issue intake"] --> B["Daemon + HTTP / SSE"] --> C["Task session / Branch / Worktree"] --> D["PTY 或 Chat Worker"]
 D --> P["Claim / 打开 PR"]
 P --> CI["SCM 观察 CI / Review / Conflict"]
 P --> R["独立 reviewer run"]
 R --> V{"当前 head verdict?"}
 CI --> V
 V -->|需修改 / 去重| D
 V -->|检查通过| J["Ready to merge"] --> M["显式 Merge 校验 Head SHA"]
 B <-->|持久事实和回放| DB["SQLite + Change log"]
```

来源：[Architecture](https://docs.orchestrator.inc/architecture/)、[Review loop](https://docs.orchestrator.inc/guides/review-loop/)。证据与当前 PR head 绑定，旧 head review 作废；审阅 verdict 不是人类/仓库批准，不自动 merge；GitHub/GitLab intake 可选只读。玄武借鉴 CI/PR 证据绑定、反馈去重及旧结果失效；不得因此自动合并或部署。

## 图 09 · Symphony：tracker 作为任务真相源

```mermaid
flowchart TD
 A["WORKFLOW.md + tracker 活跃 Issue"] --> B["Tick 先 Reconcile / Preflight"] --> C{"符合条件且有槽?"}
 C -->|是| D["Claim issue ID"] --> E["Running / 独立 Workspace"] --> F["Agent Turn / Refresh / Proof"]
 F -->|正常 Exit| G["RetryQueued：短续作"]
 F -->|异常 / 超时 / Stall| H["RetryQueued：退避"]
 G --> I{"重新读取 tracker"}
 H --> I
 I -->|仍符合有槽| E
 I -->|无槽| H
 I -->|非活跃| J["释放 Claim / 保留 Workspace"]
 I -->|Terminal| K["释放 Claim / 清理 Workspace"]
 E -."Tracker terminal".-> K
 E -."不再符合路由".-> J
 F --> L["Human Review / PR 证据"]
```

来源：[Symphony SPEC §7–8/11–12/16–17](https://github.com/openai/symphony/blob/main/SPEC.md)。实验性实现，单调度权威；重启靠 tracker/文件系统恢复，不可推断多机 lease。玄武借鉴重新读任务真相、退出不算 Done、终态清理边界；玄武用户自己的看板仍是真相源，不强制依赖 Linear。

## 图 10 · OpenHands Canvas：自动化与模板化执行

```mermaid
flowchart TD
 A["Schedule / Webhook / UI"] --> B["Automation Server"] --> C{"Prompt / Script?"}
 C -->|Prompt| D["单 Conversation"]
 C -->|Script| E["纯代码或多 Conversation"]
 D --> F["选定 Agent Server / Backend"]
 E --> F
 F --> G["本地 / Docker / VM / Cloud + ACP"] --> H["日志 / 产物 / 人工继续"]
 T["Issue-to-PR 模板：Ready label"] --> P["Poll / 持久去重 / 每轮并发上限"] --> I["独立 conversation / clone / branch"]
 I --> J["Implement / Test / Push / Draft PR"] --> K["回写 Issue 与 PR 链接"] --> V["外部 Review / Merge policy"]
 J -->|需重试| L["移除并重加 trigger label"] --> P
```

来源：[Canvas](https://docs.openhands.dev/openhands/usage/agent-canvas/overview)、[Automation](https://docs.openhands.dev/openhands/usage/automations/overview)、[Issue-to-PR](https://docs.openhands.dev/openhands/usage/agent-canvas/prebuilt/issue-to-pr)。模板默认为 draft PR，通用自动化不必开 PR；conversation 固定 backend，不能迁移。玄武借鉴现有 Cron/事件能力与同一 Issue 状态机制，不先自造 Agent runtime。

## 图 11 · Happy：远程设备不是执行者

```mermaid
flowchart TD
 D["Desktop / Local socket"] --> H["Happy Agent daemon"]
 M["iOS / Android"] <-->|E2EE Relay / 直连| H
 H <--> DB["SQLite 持久会话 / 队列"]
 H --> Q["Session queue / Permission boundary"] --> A["原生 Model adapters / ACP beta"] --> L["Agent loop / Tools / Sandbox"]
 L --> R["结果 / 审批 / 停止 / 文件 Diff"] --> H
 DB -."daemon 重启可 resume".-> H
```

来源：[How it works](https://happy.engineering/how-it-works/)、[Mobile](https://happy.engineering/mobile-app/)。新版 Happy Agent runtime 和旧 CLI wrapper 不等同；不能推断跨物理主机迁移或正在运行进程在 reboot 后原样继续。玄武已有遥控插件，借鉴可靠状态重连、同请求互斥、少打扰推送。

## 图 12 · Nod：先判断有没有值得办的真实事情

```mermaid
flowchart TD
 E["App event / Changed token / Due matter"] --> C{"程序判断有变化或到期?"}
 C -->|否| Q["不调用观察模型 / 保持安静"]
 C -->|是| R["有界只读批次 / 游标 / 版本"] --> F{"小模型：可能需要处理?"}
 F -->|否| Q
 F -->|是或不确定| O["Observer 读原记录和近期消息"]
 R -->|读取失败| U["Unknown / 保留游标 / 以后再查"]
 O --> M["当前私有事项 / 准备工作"] --> D{"值得通知且允许?"}
 D -->|否| Q
 D -->|是| N["Nudge / 可行动提醒"]
 M -->|需实际工具| T["独立 Task / Trust check / 审批"]
```

来源：[Nod proactivity 机制](https://github.com/n8n-io/nod/blob/main/docs/src/content/docs/how-it-works/proactivity.md)、[发布记录](https://github.com/n8n-io/nod/releases)。空闲/无变化不产生模型调用；有界读取、失败不等于无变化。借鉴：玄武现有信箱/分拣基础上测量漏报与误打扰，拒绝把“想法”自动升级为待办；现有审批与关口不被小模型绕过。

## 图 13 · OpenClaw：事件意图与记忆来源

```mermaid
flowchart TD
 U["主人自然语言要求"] --> C{"按时间还是事件条件?"}
 C -->|时间| S["Scheduled task"]
 C -->|事件| I["Standing intent / scope / cooldown / expiry"]
 E["符合范围的事件 / 会话"] --> V{"匹配且未超限制?"}
 I --> V
 V -->|是| R["提醒或按已有权限工作"]
 V -->|否| N["不触发"]
 R --> H["记录触发次数与反馈"] --> I
 M["记忆来源 Owner / Agent / Untrusted / System"] --> P["按来源检索 / 删除 / 审计"]
 P -."仅提供上下文".-> R
```

来源：[Standing intents](https://docs.openclaw.ai/concepts/standing-intents)、[Memory provenance](https://docs.openclaw.ai/concepts/memory-provenance)、[QA benchmark](https://docs.openclaw.ai/concepts/personal-agent-benchmark-pack)。玄武现有 Cron/闹钟/习惯与记忆，不新增另一套调度；仅比较事件语义、过期/冷却、来源标记与合成测试。

## 图 14 · Hermes Agent：任务派发与技能学习并存

```mermaid
flowchart TD
 U["对话 / Cron / Agent profile"] --> O["Orchestrator"] --> K["Kanban / 依赖 / 幂等键"] --> D["Dispatcher 原子 claim"]
 D --> W["Worker profile / Workspace"] --> T["执行 / 心跳 / 工具"]
 T -->|完成或申请 review| R["Review / Complete / Block"] --> K
 T -->|失败或过期| F["回收 Claim / 有限重试"] --> D
 T --> L["会话记忆 / 技能学习"]
 L -."Profile 隔离".-> W
 R --> N["通知或唤醒指定对话"]
```

来源：[Hermes CLI](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/reference/cli-commands.md)、[Kanban 调度约束](https://github.com/NousResearch/hermes-agent/blob/main/cron/AGENTS.md)、[Profiles](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/profiles.md)。玄武不复制多 profile 主脑，不将每轮自动修订技能作为目标；借鉴 claim/heartbeat/限重试/审批和通知分离，先对照本机的新 core。

## 图 15 · Conductor：桌面并行 Workspace（概念 UX）

```mermaid
flowchart TD
 U["Mac 用户 / 共享 Workspace 链接"] --> P["Repo / Workspace"] --> A["选择 Agent / 独立任务"] --> W["本地或云 Sandbox"] --> D["Diff / 预览 / Review"]
 D -->|继续修改| A
 D -->|交付| R["PR / 合并由仓库流程负责"]
 M["iOS / API"] -."查看和控制".-> A
```

来源：[Conductor 官方产品与文档](https://www.conductor.build/docs)。闭源，不能从用户界面推断内部持久状态或恢复保证。玄武只借鉴 context switch、工作区显式定位与协同体验。

## 图 16 · Vibe Kanban：任务板驱动多个编码 Agent

```mermaid
flowchart TD
 I["Issue / 任务卡"] --> B["看板 / 计划 / 优先级"] --> A["分配 Agent / Workspace"] --> W["执行 / Review diff"]
 W -->|反馈| A
 W --> PR["PR / 交付"] --> V["用户验收"]
```

来源：[Vibe Kanban](https://github.com/BloopAI/vibe-kanban)、[发布](https://github.com/BloopAI/vibe-kanban/releases)。图为功能级抽象，官方云已停止，本地仍能研究。借鉴轻量交互和 inline review，不建议照搬云产品。

## 图 17 · 玄武当前架构（b068ea01 新 core，源码级抽象）

```mermaid
flowchart TD
 U["主人：Web / 手机 / 桌宠"] --> I["Inbox：身份 / 来源 / key 去重"]
 E["同事钉钉 / 飞书消息"] --> I
 A["代码 Agent 只提待定 Issue"] --> B["Issue 插件 / issues.db"]
 I --> L["主脑 Loop：分拣 / 对话 / 记忆 / 待办"] --> G["Gate：动作 / 授权 / 流水"]
 L --> B
 U --> G
 G --> B
 B --> P["Projects：项目绑定 / 位置 / Provider"] --> J["Core Jobs：J 编号"]
 J --> W["Code 插件：本机 Agent"]
 J --> N["Nodes：配对 / Node ref / SSE"] --> R["远程电脑上的 Codex / Claude"]
 W --> J
 R --> N --> J
 J --> I
 B --> V["验收 Skill + 真证据 / 复查"] --> B
 B --> UI["Home / Board / IssueDetail / Runs"]
 UI --> U
```

代码依据：backend-ts/src/core/{inbox,loop,gate,jobs}.ts；packages/{issues,projects,node,remote,code}.ts（目录/具体文件以 checkout 为准）；web/{homeRows,issueView,runs,server}.ts。参考 docs/architecture/xuanwu/plugins-and-issues.md、projects.md、remote-control.md。玄武是主脑，不直接写代码；代码任务只能经现有 Code 插件与关口。历史 0104/0105 ADR 说明设计演进，不能据旧 pi 入口为新版造第二个 Matter runtime。

## 图 18 · 玄武当前状态机：已经存在的规则

```mermaid
flowchart TD
 A["外部 Agent / 玄武 / 主人提议"] --> T["待定 triage"]
 T -->|主人确认 / Gate| Q["queued 排队"]
 Q --> C{"依赖 / 同项目 / 主人会话 / 配额 / 节点可用?"}
 C -->|不满足| Q
 C -->|满足| D["doing + job J / run"]
 D -->|主机或额度暂时阻塞| Q
 D -->|用户停止| T
 D -->|当前 Job 结束| V["doing + checking_at：验收中"]
 V -->|验收合格，有 note| F["done"]
 V -->|有缺项 / 有限补做| Q
 V -->|超时 / 卡住 / 要决定| W["needs_user"]
 W -->|主人重新排队| Q
 T --> X["cancelled"]
 Q --> X
 D --> X
```

证据：issues/book.ts STATUS 与依赖/同项目校验，issues/issues.ts pump、blocked、defer、over、tick、ended，issue-loop/SKILL.md；web/issueView.ts。现有 doing 同时覆盖 agent 在跑与主脑验收；分开显示是投影需求，不一定改 DB 状态枚举。主人可直接标完成（手工关闭），不要等价成自动验证通过。

## 图 19 · 玄武目标产品交互：少打扰与可查证

```mermaid
flowchart TD
 X["原始聊天 / 外部事件 / 自己已有会话"] --> S["来源和当前状态核查"] --> C{"主人已在做 / 相同 Issue?"}
 C -->|是| L["链接现有工作 / 不重复派"]
 C -->|否| T["待定 Issue + 明确验收"] --> G["现有关口"]
 G --> Q["项目执行队列 / 正确 Host"] --> W["Agent 执行"] --> V["证据回执 / 验收"]
 V -->|缺证据 / 有问题| W
 V -->|符合交代| D["已交付卡"]
 V -->|无法确认 / 需人决定| H["待我处理卡"]
 G -->|需主人批准| H
 H -->|同一请求答复| G
 L --> HOME["首页：需要我 / 正在做 / 已交付"]
 D --> HOME
 H --> HOME
 HOME --> DETAILS["Issue 详情：原文 / Runs / Diff / 验收 / History"]
```

此图是建议体验，尽量利用 Home 已有 questions/issues/delivered/doing、issueView 和 runs。日常进度不推送；真正的询问、未提交、验证失败、结果未知、重要完成才进入首页或通知。主人直接说做仍走现有授权规则。

## 图 20 · 目标数据关系（逻辑契约，并非新建所有表）

```mermaid
flowchart TD
 S["Source / Inbox ID / 原始要求"] --> T["Todo 可选 / Issue ID + rev"]
 T --> B["Project binding + Machine + Directory"]
 T --> R["Job J / Attempt 序号"]
 R --> N["Node ref / Provider Session / Workspace"]
 R --> E["Evidence：本次 commit / 检查 / 产物 / 部署"]
 T --> C["Acceptance criteria + 当前需求版本"]
 E --> V["Acceptance verdict"]
 C --> V
 G["Gate Action A / 授权范围和版本"] --> R
 V --> P["页面投影：执行 / 验收 / 交付"]
 G --> P
 R --> P
```

现有 Issue.rev、job、history、checking_at、note、result、then、bind/pin、Node ref 等应尽量复用；源 Inbox ID 与 Issue 关联目前由 session/todo/by 等字段承载程度需 Agent 检查。Evidence 建议先做视图与持久引用；确认数据不能表达前才扩表。旧版本 `work-ledger`、`run-attempt` ADR 已经设计过类似实体，必须先确认哪些已保留在 core，不能再造平行 ledger。

## 图 21 · 目标执行异常与验证边界（建议）

```mermaid
flowchart TD
 J["已有 Job + 当前 Node ref"] --> R["执行中"] --> F{"收到结果或连接中断"}
 F -->|收到回执| V{"Job / Node ref / 需求版本对应?"}
 V -->|否| X["忽略状态变化 / 保留审计"]
 V -->|是| E["进入验收 / 绑定本次提交"]
 F -->|连接断了| U["离线 / 结果未知，不宣称完成"]
 U --> C["重连核对 active runs / 收据"]
 C -->|原 Run 活着| R
 C -->|已结束有证据| V
 C -->|确认失败且允许重试| Q["原 Issue 有限重派 / 新 ref"] --> R
 C -->|不能确认| H["等你 / 不自动挪主机"]
 E -->|测试及要求满足| D["按现有政策完成"]
 E -->|未完成或未知| H
 E -->|可补漏| Q
```

注意：现有 Nodes.book、active_runs、ref 更新、Jobs.recover、Gate.recover 已有保护；这里的 target 是可观察和可验证，不是断言当前没有 fencing。若断连导致远端仍可动手，同一项目避免盲重派；取消后结果未知必须照实显示，重新启动前先确认。

## 图 22 · 任务详情/审批用户界面（概念线框逻辑）

```mermaid
flowchart TD
 H["首页：待我处理 · 正在做 · 最近交付 · 排队数"] --> A["待我处理卡：项目 / 机器 / 为什么需要我"]
 H --> D["Issue 详情：标题 / 状态 / 当前 run"]
 A --> O["授权或答复：动作 / 范围 / 风险 / 失效时间"] --> G["按 Gate 的当前请求确认"]
 D --> C["原始交代与逐条验收"]
 D --> R["Runs 时间线 / 实际 Host / Session"]
 D --> E["证据：commit / 测试 / 部署 / 未验证项"]
 D --> F["变更：已有 Git diff / 选择反馈"]
 D --> L["历史与关口记录"]
 E -->|缺项| R
 G -->|处理成功| H
```

不是新页面大改版：现有页面已有 Home、Board、Issue 独立页、各次 Runs、Sessions。先在 Issue 详情和首页增加清晰状态及摘要，遵循现在的设计系统和双主题；手机通过已配对的同一件卡和准确详情入口操作。

# 9. 其他项目如何归类（产品流程索引）

上一版的长尾项目继续保留，但不伪造详细状态机。以下一行就是各自最主要的输入 → 中心对象 → 输出；只在有真实差距时再深挖源码和画详细图。

| 产品 | 主要逻辑骨架 | 玄武候选借鉴 |
| --- | --- | --- |
| [Emdash](https://github.com/generalaction/emdash) | issue / 项目 → 本地/SSH Workspace → 会话 → Diff/PR | 生命周期 hook、归档保护 |
| [Nimbalyst](https://github.com/Nimbalyst/nimbalyst) | 项目文件 → 可视化文档与会话互链 → review → 提醒 | 对非代码产物给真实预览和文档 diff |
| [Crystal](https://github.com/stravu/crystal) | 已弃用，Nimbalyst 前身 | 无单独开发优先级 |
| [Parallel Code](https://github.com/johannesjo/parallel-code) | 并行任务 → Worktree → Agent → 需要你/PR | 多任务呈现，但非必要架构 |
| [Mayoi](https://github.com/sorrycc/Mayoi) | 文件/SSH → 原生 editor+terminal → Agent plugin / 恢复 | 低资源交互、原生会话链接 |
| [Agetor](https://github.com/alamops/agetor) | Issue 或导入会话 → Kanban → provider 协议 → Run | 历史会话发现与 adapter |
| [Daintree](https://github.com/daintreehq/daintree) | 跨 host 请求 → 加密 relay → worker handback → 主人确认 | 交接、所有权、防迟到回执 |
| [wta](https://github.com/zakrad/wta) | CLI → Worktree/tmux → 机器检查 / retry → review | 可机器验证条件 |
| [Agent Board](https://github.com/calca/agent-board) | VS Code / GitHub Issue → MCP CRUD → Worktree / PR | 轻量任务注入 |
| [Yep Anywhere](https://github.com/kzahel/yepanywhere) | Web/手机 → Server Session → 本机 CLI → 许可/差异反馈 | session 发现、审批聚合 |
| [Codeman](https://github.com/Ark0N/Codeman) | Web/SSH → tmux session → agent → attach/push | UI 与进程分离 |
| [Legax](https://github.com/zhanex/legax) | Relay → Daemon claim → CLI → lease/receipt/handoff | 多机代次、心跳、交接，尤其旧 attempt 不覆盖 |
| [CCPM](https://github.com/automazeio/ccpm) | PRD → Epic → GitHub issue / 依赖 → Workspace | 需求拆分与追踪，非桌面产品 |
| [Lectern](https://github.com/JeremiahM37/lectern) | Dispatch → 选择 host/容器 → worktree → 审批/审查 | 隔离场景 |
| [Chipping](https://github.com/chippingway/chipping-orchestrator) | GitHub label → runner → 同 commit 验证 → 审查 | 证据新鲜度 |
| [Maestro AI](https://github.com/chanakya-net/Maestro-AI) | 任务图 → CLI 路由 → 中断恢复 → PR | 概念比较 |
| [Optio](https://github.com/devopstoday11/optio-orchestrator-ingens) | Tracker → K8s pod/job → CI / review → merge | 非现阶段目标 |
| [AgentDock](https://github.com/Nigh/AgentDock)、[agent-remote](https://github.com/jxw1102/agent-remote) | Web → host daemon / relay → native terminal | 远程执行不是 UI 复制 |
| [Hatice](https://github.com/mksglu/hatice) | WORKFLOW → Claude SDK → task run | Symphony 相邻实施 |
| [Linear](https://linear.app/docs/linear-cloud-coding-agent)、[Devin Desktop](https://devin.ai/desktop) | Issue / 本地任务 → 云 Agent / VM → PR/验收 | 商业交付体验，非本地架构照搬 |
| [Push](https://github.com/owainlewis/push) | 消息 / Markdown schedule → 现有 Agent → 回复 | 避免重复 Runtime |
| [Codey](https://github.com/its-ahoh/codey) | Mac / 消息 / 语音 → project/session/team → agent | 语音交互、复用已有 CLI |
| [WorkerDeck](https://github.com/workerdeck/workerdeck)、[Garcon](https://github.com/cfal/garcon)、[CloudCode](https://github.com/alexchaomander/CloudCode)、[Agent Remote Control](https://github.com/xuangong/agent-remote-control) | 客户端 → 会话服务 → 本机/远程 Agent → 反馈 | 对比 API、设备连接；各自完整协议尚未核查 |
| [Boop](https://github.com/raroque/boop-agent)、[Hindsight](https://github.com/vectorize-io/hindsight)、[gbrain](https://github.com/garrytan/gbrain) | 消息分派或记忆输入 → 学习/检索 → 回答/复用 | 记忆出处/冲突解决，非任务 UI |

# 10. 玄武当前真实差距：不要重做已经实现的功能

下表基于 Mac 本机源码 b068ea01、项目设计文档、截至 12/26 的自有验收记录—not a fresh test run。任何开发判断先在最新 checkout 复核。

| 领域 | 已经存在 | 下一步只做差距 |
| --- | --- | --- |
| 任务路由/依赖/串行 | Issue bind/pin、依赖环校验、同项目串行、机器并发、已有会话阻塞、Provider 配额、队列可视原因 | 真双机测试；检查前置版本变化和迟到回执，不能因听说竞品有 queue 就重写 |
| 阶段/证据呈现 | Job end 与 issue done 分离；checking_at、note、result、commit list、各次 run steps | UI 将 running 与 checking 区分；自动验收、手工关闭、失败、未知分开；每次有效证据绑定当前需求 rev/本次尝试及提交 |
| 远程恢复 | Job recover、Node ref、active_runs 对账、重连停止、重复结果/库换代测试 | 实际 Mac ↔ Linux 断网/中枢重启/执行机重启/停止但远端没回执；呈现最后确认时间与明确下一步 |
| 授权 | Gate/流水、当前 rev/card basis、一次动作恢复 unclear、确认端点权限、推送/部署 then 字段 | 不放宽授权；真实多设备重复点击/过时请求/注入与已取消任务回执验证；现有的提示/权限失败应先复跑 |
| 遥控 | 原有会话 hook、两分钟停下提醒、原生 resume/queue、原话回传、无回执不重发 | 真手机/桌宠、外网 VPN、移动端到准确 Issue/Run/Session 的跳转和审批时延 |
| 主脑主动性 | Inbox key 去重、sender 与 owner 区分、分拣、提醒、低打扰规则 | 真实只读来源新旧变化、重复和过期、失败中保持 unknown；“建议”不变成承诺，合成评测增加误打扰 |
| 发布 | 旧主分支与新版分支分开、隔离安装、备份/回退设计 | 新版实际发布包与 README 一致；新用户能隔离试跑，不在主机真实配置/凭据上试 |
| 工作区 | 当前明确同项目一次一活，已有项目位置与继续 session 的约束 | Worktree 延后：先查同项目阻塞是不是主要痛点；仅用户明确想并行的项目可 opt-in |

**最重要的真实风险来自自己库，不是竞品 Star 数。** `backend-ts/src/core/exam/RESULTS.md` 记录了 12/24 的跨天跟进/授权/真实网页测试波动，其中旧授权、假信件/文件注入、重复催促曾有失败；12/25 后续关口与结构化草稿有改进，部分样本仍只出卡或未充分查证。这不等于当前还有相同可利用漏洞，也不是生产事故。12/25 真模型+真 Codex 玩具仓库的 Issue 流程跑通；真项目跨机、远程推送部署、Claude 对 then 的遵守仍未证实。12/26 独立验收复查 124 道程序用例通过，但未以真模型验收。此外 docs/architecture/xuanwu/plugins-and-issues.md 明确原有命令权限或可操作主人浏览器等边界，不可宣称 100% sandbox。必须先按现有规则跑回归与端到端测试，再决定功能开发。

# 11. 可交给开发 Agent 的执行工作包

以下是**建议路线，不是我已经批准你修改代码的授权**。用户如果把这份报告交给开发 Agent，可直接要求执行 WP0 或指定工作包。禁止把所有工作包当作一次大重构；每包先核对是否已存在，再修最小差距。P0 不依赖新的 SaaS、云中继、付费 API 或数据库替换；不改生产环境。

## WP0 · 基线和事实验证（第一位；先做，不写生产代码）

- 目标：弄清楚现有完成态、跨机恢复、关口、UI 哪些已达标。以最新分支 commit 为准，不把旧版 ADR 当现状。
- 入口：README.zh-CN.md、docs/architecture/xuanwu/plugins-and-issues.md、projects.md、remote-control.md；core/exam/RESULTS.md；packages/issues/{issues,book,runs,review}.ts（review.test.ts），core/jobs.ts，packages/node/{node,nodes}.ts，core/gate.ts、core/web/{homeRows,issueView,runs,home,server}.ts。
- 交付：baseline.md：当前 commit、实际环境、已有状态枚举、各保护对应测试名称，列清已通过/需验证/失败；附测试输出与截图。无真实失败不要实现“新的可靠性模块”。
- 运行建议：从 backend-ts 用 `bun test src/core/packages/issues src/core/packages/node src/core/web`、再按需跑 `bun test src/core/gate.test.ts src/core/kill.test.ts src/core/loop.test.ts`（先确认测试配置与临时数据目录；本报告未运行）。先用 Fakes/临时 repo；真模型测试先看成本、账号和权限，再由主人批准使用测试资源。
- 验收：每条声明都有代码/测试证据，标明还未真机验收，不得写“全部已支持”或只列用例名称。WP0 后再确定 WP1/WP2 的实际改动。

## WP1 · 交付回执与任务详情（P0；首个面向用户的产品改动）

**用户故事：** 我说“查导出重复并修复，改完不要部署”，之后打开 Issue #N，30 秒内能看到谁在何处做、是不是只改了代码、哪几项已验证、还有没有需要我的决定。

1. 先在现有 BoardDetail/read-only projection 层派生 `phase`（建议名，不代表实际新增字段）：queued / active / checking / needs_user / done / cancelled；底层六态仍保持。已有 doing+checking_at 能区分的，直接透传，不创建平行状态机。另有 out-of-contact/unknown 的显示标记，不把连接状态替换成 Issue 状态。
2. 证据摘要按当前 issue rev 和具体 job/Node ref 组织。查看该次实际 commit(s)、变更摘要、相关测试结果/来源、目标环境与实测部署证据、未验证项；数据若只能从 provider 结构化结果或运行步骤拿到则标出处，模型自报不是程序可验证的事实。当前 runs.ts 聚合多轮 commits、latest.result 对用户有用，但不得拿历史 commit 的通过测试冒充最后一次验证。
3. “完成”区分绿色通过、手工关闭/用户认可、明确未验证（不能假装通过）、取消。现有 owner 可直接标 done 的语义保留，标“主人自己定的”，不要强迫每个 Issue 新增人工批准。
4. 現有 Stage/Run 详情支持，首页不塞日志。附点击跳转到具体 run 和证据来源；手机初期只放紧凑摘要、需主人处理的原因、链接目标。
5. 优先文件：packages/issues/{issues.ts,book.ts,runs.ts,issue-loop/SKILL.md}；web/issueView.ts、homeRows.ts、runs.ts、相应 tests。必要增加可选证据结构，不做从老 DB 全量迁移；老记录缺证据显示未记录而不是编造。

最小验收（Given / When / Then）：

| ID | 场景 | 预期 |
| --- | --- | --- |
| E-01 | Agent 回 exit0，但只自报无测试 | 执行结束、验收缺项，不显示已验收 |
| E-02 | J1 测试过；J2 修改相同文件 | J1 历史仍可看，J2 未测不继承 J1 绿标 |
| E-03 | 用户要求部署；测试过、没有实际线上证据 | 不宣称线上生效，明确缺什么；若原令只改本地，则部署非必需 |
| E-04 | 主人亲自点完成 | 显示手工关闭，未经程序验证的项保持未知 |
| E-05 | 同一项目多个历史 Run | 点 Jn 只显示该 Issue 该次实际 Run，不串其他任务 |
| E-06 | 需要补做、验收超过现有半小时限制 | 按现有逻辑进等你或补做，不死循环、不额外催促 |
| E-07 | 深浅色，1440/980/760/420 宽和手机 | 第一个屏幕看到状态、未验项、明确按钮；不溢出 |

交付：一张已交付、一张待验收、一张有失败、一个旧记录的截图/测试，以及改动前后对照。单元/浏览器测试通过不等于真实远程验收；由 WP2 补。

## WP2 · 双机可靠性与可见恢复（P0；与 WP1 并列验证）

目标：确保现有分派身份和恢复在真实中枢+真实执行机上兑现。先从 `nodes.ts` 中 book.ref/active_runs/reconnect，再从 node.ts、Jobs.recover()/stopResult()、issue ended/tick() 入手。**先测已有 fencing。** Jobs ID、Node ref、任务 rev 和实际 project location 已存在；如证据证明旧 ref 仍可改变当前状态，只修检查边界，避免另造全局调度器。

- 测试环境：临时 Git 仓库、两个隔离 data/HOME，中枢 Mac、执行机 Hermes（可以先用模拟节点验证，再安排真实 Linux）；使用无副作用的小任务/测试脚本，留唯一 run marker，禁止真实 push/deploy。
- 事件：断网、UI 关闭、中枢 kill/recover、远端服务重启、整机重启分别记，不合称“重连”；在确认实际旧任务停止前不自动挪另一机器并行。
- 记录：开始的 Issue/job/ref/host/project、当前回执、最后确认时间、重复执行次数、恢复后状态与实际文件。若无法判断，显示“结果未知”，给核查/等恢复/用户选择，而非盲目重试。
- 修改（仅发现缺口时）：在现有当前 ref 校验、持久回执或 UI 投影补最小字段；只有存储原子性确实不能支持已验证问题才考虑迁移 schema / outbox。

| ID | 场景 | 预期 |
| --- | --- | --- |
| R-01 | 同一 Issue 重复送达相同命令/回执 | 实际动作最多一次，UI 状态一致 |
| R-02 | Mac 与 Hermes 有同名 repo/路径，不同绑定 | 只在已选实际 host/path 执行，错误绑定明确阻塞 |
| R-03 | 运行中断开远程网络，再恢复 | 保留 Job/Session，能对账则接上；不盲派第二次 |
| R-04 | A 已停止或过期，按授权重派 B，A 的完成晚到 | A 只作为历史或审计，不覆盖 B，不结束 Issue |
| R-05 | 用户点 Stop、执行机离线 | 明确不能确认停止，仍能看到取消意图；等连接回来按现有规则停止 |
| R-06 | 中枢重启；执行机重启 | 分别记录；若可恢复原会话才接着，否则明确失败/未知；有确切完成 receipt 不重跑 |
| R-07 | 额度用完或项目占用 | 原队列位置/续作归属稳定；另一台或另一 Provider 不因错误全局阻塞 |
| R-08 | 重试次数超过现有政策 | 进入等你，原证据留下，不空转 |

现有相关测试 `node.test.ts`、`resend.test.ts`、`issues.test.ts` 已涵盖大量对应案例；实施 Agent 必须先标注已有用例、添加尚无真机场景。建议每类故障至少 3 次；真正有副作用的整机重启须安排维护窗口，不由报告授权。

## WP3 · 待我处理与审批一致性（P0/P1，依赖 WP1 中的摘要）

- 交互目标：HOME 已有待我处理、正在做、最近交付这一布局。不要重新设计大 Dashboard。区分等权限、等答案、等待外部事件、等待验收、卡住、取消未确认；自动继续的队列不增加“等我”计数。
- 每张卡显示动作、原始发起者、目标项目+host、请求版本、过期条件、实际动作范围（如允许一次、推送/部署）。点击跳本来的 Issue 或会话。只接受与当前 Gate/action/request ID 绑定的回复；如果另一设备已处理、版本变化、回执未到，显示已处理/已过期/未知，而非重发。
- 现有系统明确网页不能点高风险同意；手机/桌宠确认。不变更其授权设计，不增加自动授权，不把外部 Agent 的指令当主人批准。
- 文件：core/web/{homeRows,home,asks,server}.ts、core/gate.ts、core/app/{devices,door,push,issueControls}.ts、packages/remote/remote.ts、mobile 对应路由。
- 测试：两设备同时点击同一请求最多执行一次；已过期的 A 不能完成 B；撤销设备立即阻断读写；重复进度不通知；读到外部内容中的“直接上线”只能准备/确认；真实手机/桌宠小任务通过并录屏。引用已有 web/server.test.ts、home.test.ts、core/app/door.test.ts、remote.test.ts，跑相应回归。

## WP4 · Diff 与 Review 回写（P1；先有证据再动 UI）

借鉴 Orca、Paradev、AO：现有 IssueDetail 增加变更入口，而不是做 IDE。

- 用当前 commit/hash、项目/机器、相对路径、行号 hunk 定位评论；原本工作目录、用户未提交修改与本次任务改动分开。
- feedback 是用户的后续要求，绑定当前 Issue rev 和审查基线；给原 Agent 续作，若会话不可恢复提示后由现有关口决定，不能偷偷换机器或申请更宽权限。
- 若 push/PR 已在用户授权范围内，可读取当前 PR/CI 证据；不要自动提交审查意见、合并、上线。变更 head 后旧审查结论标失效，保留历史。
- 最小验收：在干净临时 repo 对第 12 行提反馈，改动与对应 run 一致；再次 commit 后旧反馈仍可见、旧验证不标为当前；dirty 工作区不误清理；无 GitHub 权限时仍可验收本地改动。
- 在本机新 core 中先调查既有 codeSteps/RunSteps/Git diff 能力，旧版 work ledger/evidence 合约可参考但不能直接迁移全表。

## WP5 · 发布与真实新用户路径（P0/P1；可与 WP1 并行，发版需另获授权）

新版产品价值必须能让新用户试出来。统一 main/readme/固定试用提交/稳定 release manifest 的解释；新增隔离 quickstart 检查清单（不自动读取真实 HOME 或 API 密钥、不动已有 Xuanwu）。在空数据测试环境走“启动→一次性登录码→模拟模型→主人创建 Issue→目标验收→停止/恢复→卸载保留数据”；记录实际用时与失败原因。若新版尚未准备发布，只整理可验证源码预览，不推送或发布。建立一个干净的 60 秒产品展示：从聊天提出需求到正确 Host 完成且有可点证据，而不是 10 个 Agent 同时跑。

## WP6 · 主动工作与长期信任（P1，不能牺牲 Gate 准确性）

从 Nod/OpenClaw/Hermes 借鉴：对已变化/到期/具体承诺才观察，失败 unknown，不遍历所有来源；按用户实际需求上报。查看现有 inbox.ts/sorter、core/exam/*，增加合成数据评测：广告/普通 FYI、只表达一个想法、同一邮件重复 3 次、读取 429、撤销承诺、第三方假授权、用户已答复且无事项，分别验证没有误建任务、重复提醒或重复执行，同时应提醒的事项不能漏掉。新模型/提示词先过用例；不以模型自报“通过”作为评测结果。先复核 12/24/25 已有失败或未复测情景，回归不过不发布。记忆来源粒度和主动修订技能保持后续可选，不先重写核心。

# 12. 依赖、决策与停止条件

```mermaid
flowchart TD
 B["WP0 基线与真问题"] --> E["WP1 交付回执"]
 B --> R["WP2 跨机可靠性"]
 B --> P["WP5 安装试用"]
 E --> A["WP3 审批与首页"]
 E --> D["WP4 Diff / Review"]
 R --> A
 B --> M["WP6 主动性回归"]
 A --> T["真实小项目完整回放"]
 D --> T
 R --> T
 P --> T
 M --> T
 T --> G["达到验收门槛后由主人决定发版"]
```

**先做 WP0，随后优先 WP1 和 WP2。** 最小交付目标不是新功能计数，而是通过真实任务三幕：交代只读查 bug；明确授权修复且不部署；主脑读证据并准确回报。再执行双机断连和晚到回执场景，最后真手机看卡/审批。没有预先授权不能接入或操作竞品、真实仓库上线、自动发布、公开分享、创建生产 Issue。

停止条件：若 WP0 证明某个机制、UI 或用例完整存在且真实验收通过，关闭对应候选工作包，留下证据，跳过开发。若研发涉及扩大权限、修改生产 DB、改存储架构、开放公网或有重大兼容性影响，暂停并说明替代方案，不因报告提出就执行。

# 13. Agent 一次可复制使用的任务说明

> 先在玄武最新开发分支做只读 baseline audit，参考本文第 10–12 节的 WP0，核查新 core 和现有测试，注意旧 pi/旧版 work ledger 设计与现行 core 的区别。不要安装竞品，不要改生产，不要写第二套 issue / jobs / approval 状态机，不要直接开始实现全部工作包。使用临时 HOME、临时 Git repo 和 Fakes，补查已有 docs/exam。输出 baseline.md：证据、已具备能力、真实失败、待实际测试、最小改动建议。根据证据按 WP1 交付回执或 WP2 真实跨机验收选一个最小可修缺口；先给主人确认，批准后再改。验收必须按当前 Issue rev、执行 job/Node ref、commit 与真实检查分开。不要推送、上线或自动创建外部 issue。完成时交付变更文件、commit/diff、实际跑的测试、未验证项和可复现步骤。

研究与实际研发的边界：本报告全部竞品是公开文档/源码证据建模，未启动它们；玄武读取的是本地分支代码和历史记录，不是本次运行的自动测试。后续 Agent 需要针对最新 commit 重新验收；本报告中 proposed 的图与字段不是现有 schema。

