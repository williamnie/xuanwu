# Changelog

本文件记录玄武可发布版本的用户可见变化。Git tag、GitHub Release、`release.json`、后端 `--version` 与前端 build version 必须使用同一个 `vMAJOR.MINOR.PATCH`。

## [Unreleased]

- 从 v0.4.5 及更早的版本升级，要重新运行 README 里的安装命令。旧的 `xuanwu-update` 会在下载时停下，不改动原来的程序。
- 按停止时，点晚了的同意和你还没被看到的话也一起作废。没确认停干净的代码活会接着停，停住后自动放行同一个项目。
- 手机和桌宠上没等到回音再发一次，同一句话只办一次。
- 每月 29 到 31 号的提醒，过了短的月份仍回到原来那天。
- 闹钟和提醒支持完整的五段 cron：可以说“工作日早上九点”“每两小时”“每月 1 号和 15 号”，网页上显示成人话。按这台机器的当地时间，两次至少隔 10 分钟。
- 每天的备份加上邮件、飞书消息、日报，以及语言、提醒线、朗读和收信设置。
- 别人给的链接或会话编号打不开时，玄武会说明试过什么，并请你给访问方式或内容，不再只说一句查不到。
- 你在聊天里答应了要自己去做的事，会问你要不要记成待办，点了才建。
- 汇报前会核对原始要求、你后来改过的范围和验收结果，减少联调通过后又问要不要实际执行之类的多余追问。
- 玄武知道聊天里哪个名字是你，编号按聊天原文写，你已经发出去的回复不再说成「没有证据」。
- 修复同一个人聊起另一件事时，只因几个常用词相同就被并进正在等他的旧事项；引用了某条消息的，以引用为准。
- 修复你自己回了同事之后，玄武仍按旧情况再问你一次或把已结的事项改回进行中；对方之后的追问会照常起草回复。
- 修复同事答应做的事还没做完，只因你答复了他的一个问题就被结掉；现在会继续等他交。
- 修复一条回复草稿没发出去就关掉（撤回、丢弃、被任务卡顶替）时，整件事跟着作废；同事还欠着的、还在问你的、玄武还在办的都会留着。
- 修复把一件已经办完或作废的事并进还在办的事时，还在办的那件也跟着结掉或作废。

## [0.4.5] - 2026-12-23

- 修复通过技能建单时同一请求被拆成两个事项的问题。
- 修复用户取消工单后，同一会话中的相似请求短时间内再次生成建单卡片的问题。

## [0.4.4] - 2026-12-22

- 修复事项回复重复提醒和草稿提前建卡的问题。已处理的草稿会关闭待决提醒，并根据实际发送结果更新状态。
- 分拣提案创建的部署单只有经主人亲自批准，才可跳过派发前审查。
- 桌宠支持切换不同事项的回复卡片，修复处理后气泡残留。手机端接口新增可选的事项编号。

## [0.4.3] - 2026-12-18

- 修复钉钉模拟监听器重复处理退出信号和 OAuth 测试提前读取审计记录的问题。客户端和升级说明见 v0.4.0。

## [0.4.2] - 2026-12-18

- 隔离 MCP 连接池测试，避免受其他测试执行顺序影响。包含 v0.4.0 的功能、Android APK 和 macOS 桌宠，升级请参阅 v0.4.0 迁移说明。

## [0.4.1] - 2026-12-18

- 修复标签构建中 Codex 分支回填测试对当前分支的依赖。本次发布包含下方 v0.4.0 的全部功能、Android APK 和 macOS 桌宠。

## [0.4.0] - 2026-12-18

### Added / 新增

- 发布附件新增 macOS Apple 芯片版桌宠。Android APK 独立构建， 目前仅支持局域网，推送依赖 Google 服务框架、Google Play 服务和中心端 FCM 配置。
- Web 和手机端以主对话和事项卡片为入口，支持结案核验、通用事务和语音输入。

### Changed / 变更

- 网页首页的「最近交付」移到「要你拍板」下面，直接显示每个任务的结果：做了什么、还差什么、要不要你动手；任务详情顶部也显示同一句。原来只有手机 App 能看到。

## [0.3.0] - 2026-12-02

### Added / 新增

- 消息分拣：通过来源插件接入钉钉、飞书和 Gmail，按会话整理消息，产出回复草稿、待办、提醒或 Issue；可按来源、会话设置放权规则。发给别人的回复只起草，不自动发送。
- 手机 App（Flutter，独立版本号，不在本 Release 的安装包内）：配对中心后可对话、处理待决定的事、查看任务进展、继续电脑上的 Codex / Claude 会话并接收推送。
- 远程节点：其他电脑可以主动连回中心，项目放在节点上执行；支持中心或节点重启后重新接上运行中的任务。
- 玄武对话：能看到全局现状、联网搜索、使用 MCP、设置提醒、收发图片和文件，并在中心机器上运行命令（非只读命令先确认）。
- 长期记忆与 Soul：每晚整理记忆，支持修改、遗忘、从 Codex / Claude Code 导入；Soul 取代原来的表达风格设置。
- 业务技能：从做过的事里归纳候选技能，由你决定是否留下。
- 早晚报、主动联系与作息设置；电脑通知：有要你定的事、新待办、会话在问你或玄武找你时，在选定的电脑上弹系统通知，在 设置 → 通知 里按电脑打开。macOS 安装包自带通知程序，支持 Apple 芯片和 Intel。
- 接入 Antigravity CLI；Claude 可选 herdr 终端运行方式；网页、后端与手机 App 支持中英文。

### Changed / 变更

- 消息自动分拣默认开启；明确关过的保持关闭。升级前从没设过的，今天之前积压的消息只当历史，不补分拣。
- 首页改为「待我处理」，任务、设置和上手流程重新整理，网页统一到新的设计系统。
- 定时任务一律由 Issue 驱动。
- 优化任务列表、执行记录与前端加载性能；Core 每天 04:00 自动清理过期事件与日志。

### Security / 安全

- 升级存在已公开漏洞的前后端依赖（MCP SDK、Hono、zod、ws、cross-spawn 等）；Qoder CLI 内的 `sharp` 仍待上游更新。

## [0.2.15] - 2026-10-12

### Fixed / 修复

- 修复首启引导和 Supervisor 设置在浏览器授权完成后仍停留于“等待授权”的问题；等待期间自动读取状态，完成、失败或离开页面后停止轮询。
- 为 Codex / ChatGPT OAuth 增加按授权尝试关联的诊断日志与页面诊断 ID，区分网络、token 交换、凭据存储和本地模型状态同步失败；仅记录白名单错误码、HTTP 状态及代理变量是否配置，不记录授权码、token、响应原文或完整授权地址。

## [0.2.14] - 2026-10-10

### Added / 新增

- 增加可追溯的 Pi 执行经验：支持修订历史、事实证据、纠错、停用与遗忘保护，按任务上下文召回并保存执行快照。
- 增加验收后自动复盘、记忆诊断和开销统计；自动复盘默认关闭，经验模板须显式选择后保存到技能库。
- 展示 GitHub 仓库接管配置、交付证据及反馈续跑状态，补齐交付效果统计的真实事实与未知数据边界。

### Changed / 变更

- 重整工作台、仪表盘与设置页，优化交付记录分页和统计重试，减少刷新抖动与配置冲突。
- Issue 关联的 Codex 会话以 `#Issue编号｜类型｜主题` 命名；普通会话继续使用本地日期前缀。

### Fixed / 修复

- 修复 Pi 跨项目授权、人工验收收尾与前序执行证据复用，确保验收沿用原始目标和授权范围。
- 人工等待期间仅在执行已结束、工作区干净且状态稳定时释放目录；续跑前重新校验目录、Git revision 与并发状态。
- 修复 SSE 断线导致 Core 退出、前端重连和恢复回合完成误判，优化慢查询、活动读取索引与 Codex 用量读取。
- 修复批次收尾通知、通知积压和重复故障告警，避免部署与恢复期间重复发送已解决事件。

### Security / 安全

- 定向更新 MCP SDK、Axios、brace-expansion、fast-uri、Hono、ip-address、proxy-addr 和 source-map-js，修复本次依赖审计发现的相关公告，保留原有直接依赖和 Qoder SDK/CLI 配套版本。
- 维护者在 2026-10-10 明确暂缓 Qoder；其内置 `sharp 0.34.5` 的三项 high 公告仍作为精确上游例外保留，不能将其视为已修复。

## [0.2.13] - 2026-09-28

### Added / 新增

- 增加独立首启引导，串联运行环境、执行器、Supervisor、项目和首个任务的 Evidence / Handoff 验收。
- 接入 GitHub Issue 调查、补充信息、修复、草稿 PR 和评审反馈续跑；保留版本绑定的人工决策，区分代码验收、CI、合并与发布状态。
- 增加项目级与实例级技能库，支持 Git、本地目录和直接编写，以及安装、校验、启停、更新、回滚和卸载；新技能可在同一轮对话中使用。
- 将 Jev 接入统一为全局可选辅助技能，支持按来源配置使用范围及不可用时降级。
- 增加无人值守交付效果统计，展示交付、求助、恢复、耗时及已知成本，并明确未知数据的边界。

### Changed / 变更

- 内置 Pi SDK 升级至 `0.87.1`；统一内外 Issue 拆分规范和通知表达。
- 二进制 Release 现在携带与版本匹配的 Xuanwu Skill，安装器默认安装到 Codex，并支持选择
  Claude Code、同时安装或跳过；固定旧版本缺少 Skill 时保持兼容安装。
- 会话自动命名跟随应用语言设置，支持完整中英文 Prompt、类型和主题；日期按后端动态检测的系统时区转换创建时间，不依赖浏览器，也不再固定上海时区。
- 将 Qoder SDK/CLI 成对升级至 `1.0.32` / `1.1.40`，同步协议 `1.3.0`、构建及运行时版本校验。
- 新发布清单记录 Qoder CLI 版本，安装器按发布包声明校验，并兼容未声明版本的旧发布包。
- Qoder 模型列表读取使用与任务执行相同的进程通道，并在完成或超时后清理进程。
- Qoder CLI 仍要求 `sharp ^0.34.5`；按维护者明确决定暂缓 Qoder 升级，保留两项有记录的 sharp 上游安全例外，不将其报告为已修复。

### Fixed / 修复

- 自动关联任务交付证据，补齐首次交付检查及同 Work / Run 的验收边界。
- 优化高频状态查询、事件投影、子进程并发与日志队列预算；为慢 SSE 客户端和超量会话历史提供有界处理。
- 合并会话运行状态，默认收起工具记录，减少重复展示。

### Security / 安全

- 对 URL 抓取的重定向目标执行同样的网络访问校验。
- 将 Tiptap 组件统一升级至 `3.30.5`，修复 Markdown 属性解析的 ReDoS，并增加合法属性与恶意长输入回归。
- 将传递依赖 Hono 锁定至 `4.13.5`，修复静态生成路径越界、表单解析内存耗尽及 URL fragment 解析差异问题。

## [0.2.12] - 2026-09-03

### Added / 新增

- 未指定标题的 Codex 会话可复用 Supervisor 的模型与鉴权，通过一次 LLM 调用根据 Issue
  或用户消息自动命名，格式为 `MMDD｜类型｜主题`；日期取上海时区的会话创建时间。
- 支持在创建 Codex 会话时显式传入标题，并保护用户在生成期间修改的名称；无法判断主题、
  模型调用失败或超时时保留原名，自动命名不阻塞任务执行，也不批量改写已有会话。

### Security / 安全

- 将后端传递依赖 `fast-uri` 从 `3.1.5` 升级至兼容补丁 `3.1.6`，修复 URI 主机名规范化
  相关的四项安全公告，恢复依赖审计门禁。
- 将后端传递依赖 `qs` 升级至 `6.16.0`，修复输入解析相关的拒绝服务问题。
- 将 Tiptap 编辑器组件统一升级至 `3.30.4`，修复属性合并可能引入可执行 DOM 属性的问题。

### Fixed / 修复

- 编辑器重新载入 Markdown 时保持本地文档路径和裸 URL 为纯文本，显式创建的链接仍可使用。

## [0.2.11] - 2026-09-03

### Fixed / 修复

- Work 与 Runs 刷新按钮在手动刷新、自动轮询和事件刷新请求期间显示转圈动效，请求结束后
  恢复可点击状态，便于确认数据正在更新。
- 修复 Command Center 与 Runs 在开发模式重挂载时复用已取消请求的问题。
- 统一弹窗相对视口居中，避免页面容器影响弹窗定位。
- 恢复 Run 详情的代码代理对话展示，并补齐会话消息与运行状态同步。

## [0.2.10] - 2026-09-02

### Fixed / 修复

- Command Center 的 Attention 仅读取最近七天内的有限 Action，并增加对应数据库索引，避免
  历史 Action 持续增长后拖慢概览请求。
- Recent Deliveries 列表限制最大高度并支持区域内滚动，避免交付记录较多时页面被过度拉长。

## [0.2.9] - 2026-09-01

### Fixed / 修复

- Run 详情默认展示 Summary，只有显式打开 Provider 时才读取当前 Session；移除嵌入视图的
  全局 Session 列表、偏好读取和周期性全量 transcript 刷新。
- Codex Session 详情拆分为轻量 metadata 与原生 `thread/turns/list` 摘要分页，将典型详情
  载荷从约 1.43 MB 降至约 11 KB，并保留服务重启后的权威运行态。
- 增加脱敏慢 SQL trace，记录查询指纹、耗时、返回行数、连接角色和调用位置，不记录绑定值。

## [0.2.8] - 2026-09-01

### Fixed / 修复

- Release rollback 成功后将对应最新升级job标记为 `rolled_back` 并记录目标版本，避免恢复到
  旧前端后仍把已回滚的成功job展示为“升级完成”。

## [0.2.7] - 2026-09-01

### Fixed / 修复

- 回滚后只有当当前版本仍等于升级job目标版本时才展示“升级完成”，避免旧成功job遮盖新的
  可升级状态。

## [0.2.6] - 2026-09-01

### Fixed / 修复

- 更新检查以正在运行的 Core build version 作为当前版本权威，避免旧 installer 服务模板或
  自定义安装目录让检查器误读另一份全局 binary；同时补齐 SemVer prerelease 比较。

## [0.2.5] - 2026-09-01

### Changed / 变更

- 修复自定义 `XUANWU_INSTALL_DIR` 的 Release 安装在 Core 更新检查中误读其他全局 binary，
  导致当前版本判断和升级任务基线不一致的问题。
- 升级状态 API 增加最近一次成功检查时间，便于区分新鲜 Release 结果与离线期间保留的状态。
- 保持 `xuanwu.storage-compat.v1`，不新增数据库迁移或配置切换，可从 `v0.2.4` 直接安全升级。

## [0.2.4] - 2026-08-31

### Added / 新增

- 增加 Release 后台检查、网页全局升级提醒、Feishu/Telegram 幂等通知，以及带备份、
  隔离恢复演练和失败回滚的一键安全升级。
- 增加 Telegram IM 连接器、设置面板、长轮询接收、分段投递、审批交互与通知链路。
- 增加 Provider-neutral IM 上下文预算、投影游标与 Session rollover 生命周期，避免长会话
  无界增长并保留可审计的上下文谱系。
- 增加 Work 热路径 claim、Git workspace baseline、运行归属与生命周期治理，并补充移动端
  导航抽屉和响应式工作台体验。

### Changed / 变更

- 收紧 PI 工具分层、对话范围与授权询问语义，限制连续无进展续跑，并补齐 Code Agent
  目录发现与 Codex OAuth release 加载。
- 加固 release 第三方许可、依赖安全、仓库卫生与 provenance 门禁。
- 项目许可证由 PolyForm Noncommercial 1.0.0 调整为 Apache License 2.0，允许在遵守许可证
  条款的前提下使用、修改、分发及商业使用。

## [0.2.3] - 2026-08-16

### Added / 新增

- Work 与 Runs 列表增加五秒静默刷新，在不打断筛选、分页和操作状态的前提下同步最新运行态。
- 将玄武 Supervisor 对话整合进应用侧栏，并补充稳定的后端连接探测、重连状态和 SSE 重试提示。
- 增加 Run 列表慢请求观测与进程组内存回收状态，便于定位运行时性能和资源压力。

### Changed / 变更

- 统一工作台、仪表盘、设置页、会话输入区与 Provider 对话流的视觉和交互，恢复完整消息时间线，
  默认折叠内部执行过程。
- 模型选择仅接受当前 Provider catalog 中可用的模型，并为 Qoder 模型发现增加有界超时和安全回退。
- 延长 Core 冷启动健康检查窗口，细化部署失败诊断；本地开发启动时展示实际生效的访问 Token。

## [0.2.2] - 2026-08-14

### Added / 新增

- 增加 Qoder Code Agent 的 Session 创建、恢复、历史读取、事件转译、审批与精确中断链路，
  并将冻结的 CLI runtime 与 policies 一并打入 release 资产。
- 增加统一执行策略合同与持久化能力，为 Codex、Claude、Pi 和 Qoder 提供一致的 sandbox、
  approval 与权限解析语义。
- 增加 Code Agent 运行下钻、用量展示、Session transcript，以及 Qoder 离线回归与真实账号
  验收记录；Qoder support level 仍保持 `preview`。

### Changed / 变更

- 优化调度查询、事件维护和 Provider Session 生命周期，降低热路径扫描与 Codex 进程刷新洪峰。
- 收紧 managed executor 的 Issue 生命周期写入边界，并修复 PI 验收、通知、重试与执行结果语义。
- 修复 Claude SDK 本地登录复用、Qoder release runtime 完整性，以及首次 release 目录升级返回码。

## [0.2.1] - 2026-08-07

### Added / 新增

- 增加 registry-driven Code Agent Provider 架构、动态 catalog、conformance harness，
  以及 Codex、Claude、Pi 与 Qoder adapter。
- 增加 Code Agent 管理界面、Project/Work/Session Provider 选择与真实 Attempt 归属展示。
- 增加 Remote access token 的首次生成、浏览器连接、轮换与服务端保护链路。

### Changed / 变更

- **Breaking:** Release 资产、二进制与 CLI 统一为 `xuanwu`，配套命令统一为
  `xuanwu-daemon`、`xuanwu-install` 与 `xuanwu-update`。
- 环境变量统一使用 `XUANWU_*`，Skill ID、服务标识和默认状态目录同步统一为 Xuanwu。
- 不提供旧命令、旧环境变量或旧服务名的兼容别名；升级前应先备份 `runner.db`。
- 统一 Settings、Project、Work 与 Session 中的 Code Agent 配置和路由体验，并修复历史
  Session 恢复、消息顺序、发送反馈与草稿保留问题。

## [0.2.0] - 2026-08-03

### Added / 新增

- 完成玄武 AI Engineering Control Plane 的 115 项建设路线与最终迁移收口。
- 六条 Golden Journey、容量基准、Supervisor 评测与统一可观测性。
- SQLite 迁移门禁、加密备份/隔离恢复演练和 daemon 生命周期管理。
- 可审计的 release update check、升级快照、release-owned file 回滚，以及仓库公开后启用的 GitHub artifact attestations。
- Work、Run、Evidence、Handoff、Attention 与 Automation 统一产品闭环。
- Codex 与 Claude Provider 路由、Run Detail 与真实 Attempt 归属。
- 中英文 README、贡献指南、安全策略与双语 Release Notes。

### Changed / 变更

- 产品与 GitHub 仓库统一使用玄武 / Xuanwu 品牌。
- 生产后端统一为 Bun/TypeScript，持久化 authority 仍为 `runner.db`。
- Issues/Sessions 用户入口迁移到 Work/Runs；旧 API 进入可观测的 compat v1 deprecation 窗口，保留到 `v0.3.x`。
- Release 安装使用隔离的 Web Gateway、Runner Core 与 Agentic Worker 用户服务。
- 公开许可明确为 PolyForm Noncommercial 1.0.0；项目属于 source-available，而非 OSI 开源。

## [0.1.0] - 2026-05-22

### Added

- 首个 GitHub Release，包含 macOS/Linux 的 arm64、amd64 预构建资产和一键安装脚本。

[Unreleased]: https://github.com/williamnie/xuanwu/compare/v0.2.14...HEAD
[0.2.14]: https://github.com/williamnie/xuanwu/compare/v0.2.13...v0.2.14
[0.2.13]: https://github.com/williamnie/xuanwu/compare/v0.2.12...v0.2.13
[0.2.12]: https://github.com/williamnie/xuanwu/compare/v0.2.11...v0.2.12
[0.2.11]: https://github.com/williamnie/xuanwu/compare/v0.2.10...v0.2.11
[0.2.10]: https://github.com/williamnie/xuanwu/compare/v0.2.9...v0.2.10
[0.2.9]: https://github.com/williamnie/xuanwu/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/williamnie/xuanwu/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/williamnie/xuanwu/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/williamnie/xuanwu/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/williamnie/xuanwu/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/williamnie/xuanwu/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/williamnie/xuanwu/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/williamnie/xuanwu/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/williamnie/xuanwu/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/williamnie/xuanwu/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/williamnie/xuanwu/releases/tag/v0.1.0
