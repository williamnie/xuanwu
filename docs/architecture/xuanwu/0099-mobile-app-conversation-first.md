# ADR-XW-0099：手机 App 以对话为唯一界面

- 状态：Proposed
- 日期：2026-11-06
- 决策范围：玄武手机 App 的信息架构、卡片合同、打扰与推送、放权在手机上的呈现、App 与 hub 的连接方式、第一版范围
- 相关：ADR-XW-0098（Inbox 管理域）及 TD-1（分拣）、TD-3（放权规则）、TD-6（联系我、简报）；`docs/design/personal-agent-experience.md`（玄武先做、你点头）
- 设计稿：`docs/design/mobile-app/`（以此为准：独立 HTML、夜 / 晨两套截图、`mobile-tokens.css`）；在线画布 https://claude.ai/artifact/1Hyh4Wwb41rUsFQhFj2TnN（16 屏 + 视觉语言板：日常对话、等你逐张、改一下、派任务、在跑与交付、放权与推送、扫码连接、语音、展开依据、任务卡住、问旧消息、忽略核对、我、清空、进到 run 里、直接跟 code agent 说）
- 命名：面向用户的助手就叫「玄武」，不再叫 Pi。本文中的"玄武"在指助手时即现有的 Pi supervisor；代码里的 `pi` 模块、表名和接口不因本 ADR 改名。

## 1. 背景

桌面 Web 端目前有 9 个一级页面（待我处理、任务、执行记录、自动化、对话、消息、圈子、统计、设置），另有 Skills、Activity、Policies 和十几个设置分区。它是**驾驶舱**：用来配置、排查、看全量。

手机上用户要做的事少得多，归结为四件：

1. 跟玄武说话（问事、交代事）；
2. 对玄武准备好的东西点头，或者说一句哪里要改；
3. 把事派出去；
4. 知道派出去的事做完没有。

把桌面页面裁成几个 Tab（待我处理 / 消息 / 对话 / 任务）的方案被否决（见第 8 节）：它仍然是"按系统对象分页面"，用户要自己知道去哪个页面找东西。personal-agent-experience 的原则是"玄武先做，你点头；纠正都是一句话"。手机上应该把这条原则贯彻到底：**没有页面，只有对话**。

## 2. 决策

### 2.1 App 只有一条对话流

> **2026-11-09 修订：拆成「动态」「对话」两个 Tab。** 本节下文是原始决定，保留作记录；结构以本段和设计稿 26（`docs/design/mobile-app/README.md`「26 动态 + 对话」）为准。
>
> 真机试用（2026-11-09）中，一条流里 code agent 会话的 stop 通知和交付卡远多于对话：一屏只有一问一答，其余十几张都是卡片，最新的卡片紧贴输入框，用户分不清在跟玄武说话还是在回某张卡。问题不在"一条流"，在于对话和事件混在同一条流里。
>
> - 底部两个 Tab：**动态**（左，默认首页）和**对话**（右）。只有这两个，不再加。
> - **动态**是一条信息流，放所有卡片和事件：`decide` 置顶，其后 `running`，再后是交付、会话完成、简报、回执，按新到旧排。顶部状态条 `N 件等你 · M 个在跑` 留在这里。动态里没有输入框。
> - **对话**只放用户和玄武说的话，最新在底部，输入框与语音在这里。卡片上的「改一下」「问玄武」切到对话，并在输入框上方带上「↳ 说的是：<这件>」；结果仍回写到那张卡。
> - 需要用户注意的状态变化，玄武在对话里说一句话并附上跳到那张卡的入口（与 2.2 的"额外说一句话"一致）；其余事件只进动态。
> - 第 8 节否决的四 Tab 仍然否决：两个 Tab 分的是"跟玄武说话"和"看发生了什么"两种动作，不按系统对象分页面；没有消息 Tab、任务 Tab。

App 打开就是用户和玄武的一条对话，没有底部 Tab，也没有侧边栏。玄武发来的消息、用户说的话、玄武准备好的东西，都按时间排在这一条流里。

顶部只有一行**状态条**：`● 3 件等你 · 2 个在跑`。点"等你"或"在跑"会**筛选**这条流，而不是跳到另一个页面：

| 视图 | 内容 | 对应桌面 |
| --- | --- | --- |
| 全部（默认） | 整条对话 | 对话 |
| 等你 | 只剩 `decide` 卡；进入**逐张模式**，一次一张，处理完自动下一张 | 待我处理 |
| 在跑 | 只剩 `running` 卡，按最近更新排序 | 任务 / 执行记录摘要 |

简报是独立的 `brief` 信息流条目，不属于下述三种动作卡：只展示最近一份且未读的简报，
默认折叠约四行 Markdown，支持展开/收起。点「已读」后从 App 消失，历史在 Web 查看；
已读最新一份不会回退展示更早的未读简报，下一份生成后重新显示。
`POST /api/app/briefs/:id/read` 使用 App 配对鉴权，复用已有首次已读时间与幂等逻辑，通过信息流更新同步其它 App。
`app.v1` 以新 feed type 扩展；旧 App 已有逐项跳过未知类型的解析，继续显示其它内容但不显示新版简报。

### 2.2 卡片只有三种

| 类型 | 何时出现 | 用户动作 |
| --- | --- | --- |
| `decide`（要你定） | 回复草稿、待办 / 提醒确认、issue 归属确认、派任务前的计划、高风险动作、需要人工验收的交付 | 主动作 / 改一下 / 不用 |
| `running`（在跑） | 任务派出之后 | 无；出问题时卡片自己转成 `decide` |
| `delivered`（交付） | 任务完成 | 接受 / 再改；低风险的交付只给一句结论。合并、部署由玄武提议成新的计划卡派给 coding agent（第 9 节第 2 条） |

所有卡片同一结构：**一句话结论 → 可展开的依据（原消息、改动摘要、为什么这样判断）→ 一个默认动作**。玄武永远先给出默认做法，用户最少一次点击就能处理完一张。

卡片**原地更新**：同一件事只有一张卡，状态变化（计划 → 在跑 → 交付）改的是这张卡本身，流里不追加新消息。只有需要用户注意的状态变化，玄武才额外说一句话。

### 2.3 消息不单独做一块

手机上没有"消息"入口。用户不在手机上读原始 IM，由玄武读完变成卡片带过来；每张卡里可以展开原消息。要找旧消息就直接问："孟浩上周说了什么？"

被分拣成 `ignore` 的消息不出卡，汇总成玄武的一句话："夜里 41 条消息，38 条是通知和闲聊，我没打扰你。[看看是哪些]"。

### 2.4 "改一下"用说的

点"改一下"不弹表单，输入框获得焦点并带上这张卡的引用，用户说"语气别那么正式""改到周四""不是 movo-web，是 movo-website"。玄武改完后**原地更新这张卡**，并在卡上标"已按你说的改"。

- 低风险卡（分拣 `risk: low`、放权模式允许的动作）：改完直接执行，卡上给撤销。
- 高风险卡（`risk: high`、对外发消息、花钱、删除）：改完回到 `decide`，再确认一次。

### 2.5 打扰由玄武判断，有额度

- 推送就是玄武的一句话，不是系统事件通知。
- **App 推送不沿用 TD-6 的攒批额度。** `daily_limit`、`urgent_per_day` 是为飞书 / Telegram 机器人的发送限额设计的；App 推送走 APNs / FCM，没有这类限额，因此可以更及时：
  - 每张 `decide` 卡产生时就推送，不攒到简报；
  - **群聊里 @ 用户的消息，分拣出 `decide` 卡后立即推送**，绕过作息里的免打扰时段（只要不是 `ignore`）；
  - 同一会话短时间内的多张卡合并成一条推送（例如 1 分钟内），避免连响；
  - 用户可以对玄武说"这个群别推了"，变成一条可撤销的规则。
- 飞书 / Telegram 仍然是兜底渠道，继续按 TD-6 的额度攒批：App 在线（最近 N 分钟有心跳）时不再往 IM 渠道重复发同一张卡。
  - **2026-11-25 修订（用户要求「授权、找人都走 App」）**：按在线心跳决定发不发飞书，实际表现为同一类事有时在 App、有时在飞书。
    现在只要有登记了推送 token 的 App 设备，找你决定 / 授权 / 找人的通知（`pi_needs_user`、`pi_action_pending`、`approval_requested`；提醒、日报等有自选路由的不变）**一律不发 IM**：
    App 已有对应卡片（Gate 动作卡、仍 open 的验收卡）就靠卡片推送；没有卡片时写一条玄武消息进 App 信息流并推送（`contact:app-primary:*`）。
    没有 App 设备时照旧走 IM。实现见 `backend-ts/src/notifications/appPrimaryRouting.ts`。
- **电脑上的系统通知（2026-12-02，用户要求：坐在电脑前不用再拿手机看）**：网页走局域网 http，不是安全上下文，浏览器不给 Web 通知 / Web Push，
  所以由中心本机或节点上的玄武进程弹原生通知（Linux 走桌面通知 D-Bus 接口，点通知打开对应页面；macOS 走玄武自己的通知程序）。
  - macOS 不借用脚本编辑器（osascript）或 terminal-notifier：权限在别的应用名下，没授权时命令报成功、通知却被系统丢掉（2026-12-02 实测）。
    改为用一个不常驻的 `Xuanwu.app`（`backend-ts/native/macos-notifier`），用自己的名字申请权限，点通知打开网页；试发时等授权、没权限都如实报出来。
    编好的通用版（Apple 芯片 + Intel，临时签名）随代码提交在 `prebuilt/`，构建和发布包直接复制；只有改了源码或图标才在 Mac 上重跑 `backend-ts/scripts/build-macos-notifier.sh`，忘了重编测试会失败。
  - 内容：新出现的 `decide` 卡（含待办、会话在问你）、玄武联系你、早晚报；会话「跑完了」不弹。同时冒出几件合成一条。走中心与节点的自有连接，不经第三方，带标题和摘要。
  - 默认关，在 设置 → 通知 → 电脑通知 按电脑打开并可试发（`/api/desktop-notices`，节点指令 `desktop.status` / `desktop.notify`）。
  - 与手机推送互不影响；不受下班免打扰限制（横幅不响铃，不在电脑前看不到）。只记内存：打开开关、中心重启时已有的事当作看过，电脑离线时不补发。
  - 节点只接受本中心网页的 `/#/…` 路径，地址用节点自己配置的中心地址；中心本机用用户在设置页开关或试发时所用的网址（登录状态按网址分开存），不用只有接口的 Core 端口。实现见 `backend-ts/src/app/desktopNotices.ts`、`backend-ts/src/nodes/desktopNotice.ts`。
- **在线期间保留待推，离线后补推**（2026-11-07 定）：在线只暂停发送，不消耗新卡的 pending。
  手机显式切后台或 90 秒在线租约过期后，宽限 60 秒再补推；期间回到前台则继续暂停。
  卡片消失或用户已处理才清除待推；已成功发送或发送结果不明的通知不重复发。
  presence 变化立即检查，推送 worker 每 5 秒借用信息流缓存兜底检查租约、宽限和待重试项，
  不依赖出现新卡才刷新。同一缓存对象的心跳不重复同步卡片；没有 pending 时直接返回，
  租约/宽限检查只读，缓存刷新也只写实际变化的卡片，避免空闲心跳制造常驻写入。
  普通卡片的作息限制仍然有效；桌面会话完成按 2.11 豁免作息。
- 低风险、已放权的动作先做，事后合并成一条汇报，带撤销："5 条部署通知我都忽略了。[撤销]"。这类汇报不单独推送。
- `risk: high` 的一律先问。
- 作息（下班时间、免打扰）沿用上手时定好的设置；手机上改用说的："晚上 10 点后别找我"。

### 2.6 越用越少问：放权在卡片上发生

复用 TD-3 的 `pi_autonomy_rules` 和 Action Gate 的决策动作，不新建一套：

| 卡片按钮 | Action Gate 决策 |
| --- | --- |
| 发送 / 开始 / 接受 | `approve` |
| 改一下 | `request_changes` |
| 不用 | `reject`（沿用"驳回要选原因"，原因用一排短选项） |
| 稍后 | `snooze` |
| "以后这类直接做" | 把对应类别的规则改成 `auto` |

当某个类别的 `streak` 达到 TD-3 的建议阈值时，玄武在流里发一张放权建议卡："最近 5 次部署通知你都让我直接忽略，以后这类我直接处理，不再问你？[以后直接做] [还是问我]"。规则改了之后，玄武回一句"我记下了"，并带撤销。

TD-3 定下的限制在手机上不放宽：`message.reply_send` 第一版固定为问用户；日历写入固定为问用户。

用户在 App 上的每次同意、修改、驳回，同时写进 `inbox_triage_annotations`，作为本地分拣模型的评测和训练数据。

### 2.7 设置用说的

App 没有设置页。只保留一个"我"抽屉，里面有：

- hub 连接（扫码配对、当前连着哪台机器）；
- 玄武学会的规则列表（每条可撤销，只读展示 + 撤销按钮）；
- 退出登录。

其余设置都在对话里说，或者回桌面端改。

### 2.8 绕过玄武：直接进到 run 里

玄武会犯傻，或者听不懂。用户必须能跳过它，直接看 coding agent 在干什么、直接跟它说话。

- **入口**：`running` 卡上的"进去看看"、卡住时 `decide` 卡上的"直接跟 codex 说"。进去是一个 run 视图，不是列表页；手机上没有执行记录列表。
- **看过程**：复用 `GET /api/runs/:id/transcript` 加 SSE 实时追加。按手机阅读整理成一条时间线：agent 说的话原样显示；命令、读文件、改文件折叠成一行（命令 + 结果摘要、文件名 + 增删行数），点开看完整输出或 diff；正在执行的那一步置底并标"正在跑"。
- **直接说话**：底部输入框标明"直接对 codex 说"，和玄武的输入框在样式上区分开。
  - agent 正在执行时发送：先问"等这一步做完再说 / 打断它，现在就说"。打断走 `POST /api/runs/:id/actions/interrupt`，随后 `resume`（带 `prompt`）把用户的话交给同一个 provider session；等这一步做完则排队到当前 turn 结束后再 `resume`。
  - agent 空闲时：只有仍未收口的 Run 可以直接 `resume`；打断后的继续走同一 provider session 的 recovery，不新建 Run。
  - 已收口（`succeeded` / `failed` / `cancelled`）的 Run 只读，不可 resume 或重开，canonical Run 生命周期合同不变。底部保留输入框，改为「接着做」，说明会另起一件事；发送后由玄武生成新的计划卡，facts 带上一次 Run 引用与交付摘要，用户点「开始」后才派新 Run，不从手机直接创建 Run。
  - 交付验收阶段的「改一下 / 再改」走现有 human review `request_changes` → `resumeRevisionInSameSession`，这是在原 provider session 内返工的正规路径，与终态 Run 不可重开不冲突。
- **停下**：右上角一个停止按钮（`interrupt`），停止后卡片回到 `decide`。
- **玄武旁听，不插嘴**：用户在 run 里说的话和 agent 的回应都记在这次 run 上；退出 run 视图后，玄武根据新的进展更新卡片（计划、验收标准），并把用户给出的明确约定写成记忆，回一句"我记下了"（可撤销）。
- **权限**：直接对话等同用户本人在桌面端操作这个 run，不经过玄武，也不受放权规则约束；coding agent 自身的 sandbox 与审批策略不变，agent 在执行中发起的权限请求以 `decide` 卡出现在这个视图顶部，同时进入对话流并主动弹出（2.10）。

### 2.10 agent 要授权时主动弹出（2026-11-06 定）

coding agent（codex、claude 等）执行中发起权限请求后会停下来等人，等多久就空转多久。这是对话流里唯一一种**主动打断**用户的卡片，是对 2.1「只有一条对话流」的有意例外：

- **一张卡，三处出现**：同一张 `decide` 卡（id `approval:<id>`，`subject_ref.type = run`，`tone: problem`，标签「权限请求」）同时出现在对话流、「等你」计数和 run 视图顶部；任一处处理后其余地方同时消失。桌面、飞书里处理掉的也一样。
- **主动弹出**：App 在前台时，每来一张新的权限卡就在当前页面弹出底部面板（设计稿 17），内容就是这张卡。正在看同一个 run 时不弹（顶部已有）。点「稍后再说」或下滑关掉后不再弹这一张，卡留在对话流里。
- **内容**：一句话说 agent 想做什么（执行命令 / 改文件 / 用某个工具 / 要更多权限），正文是命令或路径（已脱敏，等宽字），facts 里带 agent 给的原因；来源一行是任务标题。
- **动作只有两个**：「仅这一次允许」（`approve`，scope 固定为本轮）和「拒绝」（`reject`，不问 Inbox 原因）。手机上不提供「以后都允许」，也不能被放权规则自动批准；agent 自身的 sandbox 与审批策略不变。
- **推送**：App 不在前台时按 2.5 推送「有 N 件等你」，同一个 run 的多次请求合并成一条；作息与免打扰照常生效，不当作紧急。
- **只看活着的 run**：run 已结束或中断时，遗留的未决请求不再出卡。

### 2.11 桌面上的 claude / codex 会话：提醒、查看与继续对话

用户日常也会在终端里直接用 claude、codex，这些会话不经过玄武。它们跑完一轮只有桌面通知，人不在电脑前就错过了，agent 一直空等。已有提醒与查看功能。2026-11-07 用户批准继续对话，Codex、Claude 和远程节点都覆盖；分 P1（后端与节点）、P2（App 输入框）、P3（已有网页外部会话入口）交付。外部会话保留原生身份，不派生新 Run。

- **来源是本机 hook，不是 hub 去读文件**：会话的 transcript 在开发机上，hub 在 Mac mini 上读不到。由开发机上的 hook 把要看的内容整理好发给 hub：
  - claude：`Stop`（一轮结束，载荷含 `session_id`、`transcript_path`、`cwd`、`last_assistant_message`）、`UserPromptSubmit`（用户在桌面上接着说了，说明看到了）、`SessionEnd`（会话关掉）。
  - codex：`~/.codex/hooks.json` 的 `Stop`（同样带 `session_id`、`turn_id`、`transcript_path`、`last_assistant_message`）与 `UserPromptSubmit`。
  - 安装用一条命令把 hook 追加进 `~/.claude/settings.json` 与 `~/.codex/hooks.json`，带标记，卸载只删自己那一项；不改动用户已有的 hook（如 Orca 的）。codex 对新 hook 要先在 TUI 里信任一次才会执行。
- **跳过玄武自己派的 run**：环境变量 `XUANWU_MANAGED_EXECUTION=1` 时 hook 直接退出，这些 run 已经有 2.8 的 run 视图，不重复出卡。
- **hook 不能拖慢 agent**：hook 只读 stdin 和本地 transcript、后台发送、超时 3 秒，任何失败都静默退出、不输出到 agent；hub 不可达（例如在外面没开 WireGuard）时写进本地 spool 文件，下次触发时补发，超过 24 小时的丢弃。
- **上报的内容**：每轮一条，`agent`、`session_id`、`turn_id`、机器名、`cwd`、git 分支、这一轮用户说的话、agent 最后的回复。只取对话文字，不带工具调用、命令输出和文件内容。hub 收到后先按现有脱敏规则去掉密钥、单条回复截断到固定长度再入库（开发机到 hub 走局域网或用户自己的 WireGuard，见 6.1）。
- **鉴权**：hub 给每台开发机发一个单独的上报令牌，只能写 `POST /api/agent-sessions/report`，不能读对话流或别的接口。令牌和手机一样记在设备表里（`scope = agent_report`），在桌面端「连接玄武手机 App」的设备列表里显示为「开发机 hook · 机器名」，可以单独吊销。
- **存储**：hub 一张会话表（一行一个 `agent + session_id`：项目、分支、机器、首句、最近一轮时间、是否已看）加一张轮次表，每个会话只留最近 20 轮，会话 7 天无活动后删除。
- **没看到才推**：`Stop` 到达后不立即出卡，而是等 2 分钟；这期间同一会话来了 `UserPromptSubmit`（用户在桌面上接着说了）就作废。2 分钟后仍没动静才出卡、按 2.5 推送。之后用户在桌面上接着说，卡片自动消失。
  2026-11-16 起这是「会话完成提醒」的默认档，用户可在「我」里改成「立即」或「不推送」，见文末修订记录。
- **卡片（方案 A）**：一个会话一张，原地更新，id `agent_session:<agent>:<session_id>`，`subject_ref.type = agent_session`。
  App 和会话详情优先显示 hook 上报的桌面会话名，缺少名称时使用首次可用的人类请求，只有回复时显示「<agent> 会话」。名称脱敏、去路径，最多 80 字。推送仍单独按新到旧取人类 prompt 首行，过滤工具注入消息。
  摘要移除 Markdown 的代码块、表格、标题/列表标记和链接地址，取最后一个非空段落，约 120 字。
  正常完成为 `kind=delivered`、`tone=done`、标签「<agent> · 跑完了」；完整末段明确向用户提问时才转为
  `kind=decide`、`tone=wait`、标签「<agent> · 在问你」，进入「等你」。示例、引用和已确认的陈述不当作提问，宁可漏判不误判。
  来源为项目 · 分支 · 机器，`updated_at` 仍取最近完成时间；末段提问判断发生在摘要截短前。
  新增可选 `primary_navigation: {label: "看会话", action: "open_session"}` 和 `resume_command`，保留原决策动作合同；
  「看会话」只打开 `/session/:id`，不发决定、不标已读。「先不看」作为次动作 `approve`，复用 `markAgentSessionSeen`。
  旧 App 可忽略可选字段，继续通过原有「看会话」链接访问；不向原有决策枚举添加导航。
  新 App 连接旧 hub 时，将原有主决定「知道了」作为「先不看」的兼容来源，保留已读能力。
  等你逐张模式对会话卡禁用右滑，只保留左滑「先不看」，不收集 Inbox 驳回原因。kind 变化会重置推送投递记录，
  同 kind 的摘要更新不重复通知。会话关掉（`SessionEnd`）且已看过的不再出卡。
- **推送**：这是 2.5「只有 `decide` 卡推送」的例外：`agent_session` 卡在出卡时登记待推，同一会话合并（`session:<id>`）。
  **会话完成不受作息与免打扰 hold 限制**（2026-11-07 定），但不改变 urgent 的语义或其它渠道；
  App 在线时暂停，离线宽限 60 秒后补推，已看或已消失的卡片不补推。data 仍只有卡片 id/count。
  用户选定的标题例外：notification.title 为「<agent> · <项目>」（无项目只显示 agent），body 为用户 prompt 标题加
  「— 跑完了 / — 在问你」；只取用户 prompt 的脱敏首行、最多约 40 字，同组 60 秒合并时使用最新一张卡的标题。
- **会话页**（沿用 run 视图的版式）：`GET /api/app/agent-sessions/:id`，从卡片或推送进入，不做会话列表（2.9）。顶部是 agent、项目、分支、机器、最近活动时间；下面按轮显示「你说的」和 agent 的回复，回复里的代码块用等宽字；最新一轮在最下面；页面开着时每 5 秒重拉一次，新的一轮自己出现。底部为下述 P2 输入区，并保留可复制的恢复命令（`claude --resume <id>` / `codex resume <id>`）。
- **色彩**：这类会话归 coding agent，沿用 run 蓝，和玄武的萤火绿区分开。
- **续聊归属**：以最近一次 report 的 `device_id` 为准，只接受已激活 `agent_report` 令牌的 `session-hook:<local|nodeId>:…` 前缀。
  无前缀的历史手动令牌不默认算本机。未知或未吊销的旧凭据提示「重新安装本机 hooks 后可续聊」；已吊销且没有有效替换关系时提示「这个会话来自已失效的上报凭据，等它在电脑上再跑一轮后可续聊」。
  本机/节点安装确认成功后，只对本次实际换掉的旧随机上报令牌，在同一事务中记录 app_devices.replaced_by、吊销旧令牌、回填该令牌的历史会话及未终结消息；不按机器名或时间猜其它令牌。解析最多跟随一跳，源/目标均须 scope=agent_report、目标未吊销且有合法归属前缀；替换关系不恢复旧 token 的鉴权能力。migration 119 仅加空字段，不推断已发生的换发，旧会话下一轮用新 token 上报后恢复归属。
  hook 令牌仍只能上报；手机发话必须使用已配对 App scope，网页发话使用桌面用户鉴权的独立路由。手机/网页均不能提供 cwd、agent 参数或 RPC 地址。
- **续聊合同**：`POST /api/app/agent-sessions/:id/messages {text, client_message_id}`（普通文字最多 4000 字符）；
  `(session_key,client_message_id)` 幂等，返回 message_id、状态及时间。详情新增可选 `continuation: {can_reply,reason?,delivery?:live|resume}`、
  最近 messages，以及轮次的 message_id。不可用原因包括归属不明、机器离线、agent 未就绪、需升级节点；旧 App 忽略新增字段。
- **本机与远程共用执行器**：本机默认允许服务用户 HOME 子树与本机项目目录（仍必须在 HOME 内），拒绝根目录及 HOME 外的路径；可通过 runner-settings.local.json 的 runner.sessionContinuationRoots 显式列表收窄，空列表拒绝所有目录。节点仍只允许自身 allowedRoots，目录不符明确提示配置 allowed roots。均做 realpath 校验及原生会话 ID/cwd 二次核对。
  远程经现有 NodeHub 连接发送 `sessions.inspect/send/status`（版本 1），版本不符或旧节点缺方法时明确提示升级，不回退到中心执行。
- **Codex**：目标机优先通过同用户桌面 IPC 找到原会话的 owner，向该 owner 提交一次普通文字。未找到 owner 时才用现有 app-server 的 `thread/resume → turn/start`。
  未传 model/sandbox/approval 等覆盖项，沿用原生会话策略。读取本机 rollout 首部核对 ID/cwd，并读取有界尾部的 task_started/task_complete/turn_aborted；
  存在未结束任务、文件仍在变化或最近 2 秒刚写入时接收为 sending，reason「电脑上正在运行，结束后自动发送」，与 Claude 一样等空闲后再输入；检查间隔 3/6/12 秒后上限 15 秒，最多等 10 分钟，超时说明未发送的真实原因。原生身份/目录无法核验时拒绝，不盲目 steer 另一 app-server 的 turn。
  桌面端接收后，按返回的 turn ID 从发送前记录的 rollout 偏移跟踪到结束；只认该轮次的回复。IPC 版本不兼容时提示更新桌面与玄武，恢复时遇到写锁冲突则提示回到原会话。（2026-11-30）Codex 写锁是 `<CODEX_HOME>/thread-writer-locks/<id>.lock` 上的系统文件锁，会话被 App 或终端 codex 加载着就一直占着，空闲也不放；发送前先用 lsof 只读查占用者（忽略玄武自己起的 app-server）：App 认领了就交给 App 续，否则不发，记一条带原文的「没发」消息并写明是 App 还是终端开着，不另开任务。（同日补充）ChatGPT 桌面版 26.1120 起不再监听 `~/.codex/ipc/ipc.sock`（旧文件残留、连接被拒）；App 开着且空闲时改用官方 `codex queue`（app-server `thread/queue/add`，不需要写锁），App 自动取出开一轮，玄武按发送后第一条内容相同的用户消息认出这一轮并跟踪到结束，10 分钟内没开跑就报告、不重发。codex 不支持 `queue` 或终端 codex 开着时仍不发、直接说明。提交后回执未知时提示先去电脑核对，不再换路径投递。
- **Claude herdr**：核验本机原生历史，搜索用户的默认/命名 herdr session 的 agent_session ID，活 pane 就向其输入；忙碌时先等已有 hook Stop 与 herdr idle。
  没有活 pane 才在玄武专用 session 中按原 cwd `claude --resume <id>`，不用用户 session 创建新 pane，避免打乱用户布局；失败不改开新会话。
  已有原生权限设置继续生效，不传 bypass/acceptEdits/danger 选项；恢复 pane 复用临时 PreToolUse gate，额外要求逐次副作用审批。
  每台机器同一 `(agent,session_id)` 互斥；等待检查同样从 3 秒指数退避至 15 秒，最多 10 分钟。写入前失败显示归属、目录、未就绪或超时原因；只有可能已输入后的未知结果才用未确认送达文案。herdr 未就绪时明确不可用，不回退 `-p`。
- **回流与状态**：选择由执行器直接写入绑定 message_id 的轮次。已有受管 app-server/herdr 的 managed 标记保持，避免额外全局 hook 重复；
  用户活 pane 的普通 prompt/Stop hook 仍会上报，按同一消息、原生 turn ID 和绑定轮次归并，不重复插入。
  本机 hook 另写无正文的 Stop 证据，用户 pane 的完成需新 Stop 与 idle 同时成立。
  状态为发送中、已送达、运行中、完成、失败、待电脑授权；队列/RPC ACK 不算完成，节点事件及状态查询补齐断连窗口。
  Hub 和目标机均在输入前登记消息；重启后不能确定的在途写入显示结果未知，禁止重发。Hub 的这一步恢复仅在 Core（兼容 all）启动打开写连接后、服务请求前执行一次；路由/SessionContinuations 构造与普通数据库打开都不改消息状态，支持独立只读连接和 query_only 的读接口剖析。上报与存储继续脱敏，完整回复不上推送。
- **审批与 App**：原生/provider 审批仍用既有回调；外部会话尚未绑定活着的 Run，P1 不把它伪装成 2.10 的 Run 权限卡，状态显示「待电脑授权」，去电脑/已有网页审批处理。
  P2 会话页底部复用 run 水蓝 composer/端上语音，按 can_reply 与本地在途状态启用，显示不可用原因并保留复制命令。草稿在 App 本次运行中跨页面保留，断开/更换配对清空；不额外落盘。发送即乐观显示，按 client_message_id/message_id 与原生轮次合并，展示发送中/已送达/运行中/等电脑空闲/待电脑授权/完成/失败及原因；传输失败的重试复用同一 client_message_id，POST 30 秒未返回可手动重试，轮询已确认的状态不被迟到的 HTTP 错误覆盖；后端已确认失败时可重新编辑为新的消息。回复沿用前台轮询与 Markdown；提问卡的回复入口进入会话页并聚焦输入框。

- **2026-12-02 改（用户反馈会话放在「要你拍板」不合适）**：`/api/command-center/inbox` 去掉 `agent_session_questions` 来源和计数，改由 `GET /api/agent-sessions` 供首页「你的会话」一节的细线行，没有会话时不显示；下条的 Request card 与计数说明作废，看会话、先不看的行为不变。App 不变。
- **网页待回复与 P3**：`GET /api/command-center/inbox` 新增 `agent_session_questions` 来源及 counts，直接复用 App 的 unseen 会话卡投影，仅纳入 `kind=decide`。网页卡显示标题、纯文本摘要、项目/分支/机器，使用现有 Request card 与 secondary 操作。看会话进入 `#/runs?externalSessionId=<agent:session_id>`，不自动标已读；先不看调用下述 seen 路由，复用 markAgentSessionSeen，App 与网页计数一起消除。报告/已读发布 agent_session.changed，网页固定窗口合并刷新并保留低频时间兜底。
  桌面等价路由为 `GET /api/agent-sessions/:id`、`POST /api/agent-sessions/:id/messages {text,client_message_id}`；与 App 共用序列化、续聊服务和本机/远程归属检查。`POST /api/agent-sessions/:id/seen {expected_updated_at}` 在事务中核对最新完成轮次再标已读，旧卡 409 不消除新问题。上述路由只供桌面鉴权，App/agent_report scope 不扩权，托管执行者不可发话或标已读。
  网页同样按 capability 启用输入、乐观显示、重试复用编号、按轮询回执/原生轮次归并、显示七种状态和原因、保留恢复命令；草稿/未合并消息仅在浏览器内存跨页面保存，换凭据清空。页面隐藏时停轮询，恢复时保留旧数据刷新。Markdown 复用既有 GFM 引擎/样式与字号令牌，远程图片只显示 alt、不执行原始 HTML；链接仅允许 http/https/mailto 并在外部打开，超长回复可展开全文。输入沿用桌面 composer 组件语言，隐藏该页的全局玄武 composer，保留单一输入区；不新增权限/模型覆盖项。


### 2.9 App 不做的

执行记录列表与原始日志下载、终端、自动化编辑、统计、Skills / MCP / 模型策略、连接器配置、runner 与远程节点、Policies、分拣排查、项目设置、圈子的完整页面。人和项目的认识只在卡片里以"玄武认识的 TA"小块出现，点开是一张只读名片。

## 3. 卡片合同 `app.card.v1`

App 不直接读 inbox decision、action proposal、handoff、work 这些表，而是由 hub 投影出统一的卡片：

```ts
type AppCard = {
  id: string;                    // 稳定 id：同一件事在生命周期里不变
  kind: "decide" | "running" | "delivered";
  subject_ref: { type: "inbox_decision" | "action_proposal" | "handoff" | "work" | "run" | "autonomy_suggestion" | "agent_session"; id: string };
  headline: string;              // 一句话结论
  body?: string;                 // 草稿正文、计划要点等
  evidence?: Array<{ label: string; text: string; source_ref?: string }>; // 可展开的依据
  risk: "low" | "high";
  primary?: { label: string; decision: "approve" };
  primary_navigation?: { label: string; action: "open_session" }; // 会话卡的主导航，不是决定
  resume_command?: string;        // 只供用户复制后在电脑上继续
  secondary: Array<{ label: string; decision: "request_changes" | "reject" | "snooze" | "approve_always" }>;
  progress?: { stage: string; done?: number; total?: number }; // running 卡
  person?: { key: string; name: string; note?: string };        // 玄武认识的 TA
  revised_by_user?: boolean;     // 2.4：已按你说的改
  undo?: { token: string; expires_at: string };
  updated_at: string;
};
```

来源映射：

| 现有对象 | 卡片 |
| --- | --- |
| `reply_draft`、`todo`、`reminder`、`triage_issue` 结论（TD-1） | `decide` |
| 待批 `action_proposals` | `decide` |
| 对话里派出的任务的计划 | `decide`（主动作"开始"） |
| 运行中的 work / run | `running` |
| `handoffs` | `delivered`；需要人工验收时是 `decide` |
| 放权建议（TD-3 `suggested_at`） | `decide`，`subject_ref.type = autonomy_suggestion` |
| 运行中 run 的未决权限请求（2.10） | `decide`，`subject_ref.type = run` |
| 桌面直接开的 claude / codex 会话跑完且没看到（2.11） | `delivered`，`subject_ref.type = agent_session` |

桌面端"待我处理"现在的聚合接口（`/api/command-center/attention`、`/api/pi/inbox/*`、`/api/handoffs`）是这个投影的数据来源；投影逻辑放在 hub 一处，桌面端以后也可以改用它。

## 4. 连接与隐私

- **推送自检**（2026-11-07）：「我」里的「发一条测试通知」调用 `POST /api/app/push-test`，
  仅已配对且未吊销的 App 设备可用，只发给调用设备；显式自检不受在线、作息与离线宽限限制。
  返回安全的 FCM 结果枚举，写入 `app_push_audit` 并刷新 push-health，不含 token、配置路径或消息内容。
  FCM 接受请求只表示已发送；手机前台实际收到测试消息时另显示「这台手机已收到测试通知」。
  未配置发送器返回独立的 `NOT_CONFIGURED`，push-health 保持 `not_configured`；
  与已配置但凭据认证失败的 `AUTH_ERROR` 区分。未注册 / 认证失败 / 服务不可用分别给出人话提示，
  用于确认设备的 Google 服务与通知链路。

- **App 是 hub 的客户端**，不在手机上跑模型，也不在手机上存消息全文。分拣、草稿、记忆都在 hub（Mac mini）上完成。
- **配对**：桌面端"远程访问令牌"生成一个二维码，App 扫码拿到 hub 地址和一个设备专用令牌；令牌可以在桌面端单独吊销。
- **出局域网**：第一版用 Tailscale 等用户自管的组网，不做玄武自己的中继。
- **推送默认不带正文；仅会话标题例外**：普通卡仅以「有 N 件等你」作标题（不重复正文、不加「玄武」前缀），data 只有卡片 id/count，
  App 被唤醒后从 hub 拉完整内容。用户为了在通知里分辨不同会话，明确允许 `agent_session` 通知包含 agent、项目名，
  以及用户本人最近一轮 prompt 的脱敏首行（与卡片 headline 使用同一函数、约 40 字）和完成/提问状态。
  标题中的 token 和绝对路径在截短前脱敏；不得包含 assistant 回复、cwd 全路径、分支或机器名。
  回复正文、代码块与完整会话仍不经过 Google；这项取舍只适用于 `agent_session`，不推广到其它 decide 卡。
  推送自检仅以「这是一条测试通知」作标题。系统通知头的应用名仍由系统显示。
- **实时更新**：复用现有 SSE 事件流（`http/events.ts`），App 订阅卡片变化。
- **语音**：~~优先用系统端上听写；不把录音发给第三方。~~ 2026-11-28 修订：App 内按住说话移除（无 Google 语音服务的机型上端上识别不可用），语音输入交给系统输入法；App 不录音。

## 5. 技术选型

**App 用 Flutter，代码放在本仓库 `mobile/`。**（2026-11-06 定）

- 理由：用户已在维护 Flutter 应用（movo-mobile：Riverpod、go_router、firebase_messaging），签名、推送、上架经验可直接复用；本设计是完全自绘的界面（胶囊控件、卡片堆叠与滑动、发光光点），Flutter 自绘渲染在两个平台一致且手势流畅；从桌面 React 前端能复用的只有很薄的 API 调用层。
- 放在本仓库：卡片合同 `app.card.v1` 变化时，后端与 App 同一个 PR 修改。仓库已于 2026-11-06 转为私有（App 与玄武一起闭源，以后可能重新开源）。
- 版本兼容：手机上的 App 与 hub 不会同时升级，hub 提供"支持的合同版本"接口，App 连接后先检查，不兼容时提示升级哪一端。
- 合同同步：后端用 TypeBox 定义卡片与事件，导出 JSON Schema，生成 Dart 模型；不手写两份。
- 令牌同步：`docs/design/mobile-app/` 的令牌改为以 `tokens.json` 为源，生成 `mobile-tokens.css`（设计稿）与 Dart `ThemeExtension`（App）。
- 原生能力：推送 `firebase_messaging`（载荷不带正文）、扫码 `mobile_scanner`、令牌 `flutter_secure_storage`、实时更新读 SSE。
- 构建：Linux 开发机可构建 Android、Linux 桌面与 Web，跑 widget / golden 测试；iOS 只能在 macOS + Xcode 上编译和签名（Mac mini 或 macOS CI）。开发顺序见第 6 节。
- 不选 Capacitor（手势与长列表体验差）、React Native（需要另起一套移动端工具链）、纯 PWA（iOS 推送与后台限制）。

**视觉独立于桌面端。** 桌面端是密集的驾驶舱（直角按钮、6px 卡片、等宽标签）；手机是单手、近距离、常在夜里看的对话界面。App 使用自己的视觉语言「玄夜 · 萤火」：

- 夜间优先：底色是偏蓝的墨黑（玄），适合 OLED 和夜里看；另有「晨」浅色主题。
- 唯一的动作色是萤火绿：只用在玄武的标识和主按钮上，看到它就是"玄武准备好了，点这里"。
- 状态用光的冷暖：等你 = 灯黄，在跑 = 水蓝，出问题 = 珊瑚红。
- 大圆角（卡片 22px、按钮和输入框胶囊形），按钮高 52px，正文 16–17px。

App 的令牌在 `docs/design/mobile-app/mobile-tokens.css`（变量统一以 `--m-` 开头），落地时由 App 入口直接引用，并补 spec 的移动端章节；桌面端令牌不变。AGENTS.md 的"规范、令牌、测试一致"要求在两套令牌内部各自成立。

## 6. 第一版范围

1. 一条对话流 + 三种卡片 + 状态条筛选（含"等你"的逐张模式）；
2. "改一下"用说的，低风险改完即执行、高风险再确认；
3. 对话里派任务：一句话 → 计划卡 → 在跑卡 → 交付卡；
4. 推送默认不带正文，会话标题仅按第 4 节例外；遵守打扰额度和作息；
5. 扫码配对 hub；
6. 进到 run 里看过程、直接跟 code agent 说话（2.8）；
7. 记录每一次决定（为第二版放权建议和本地分拣模型攒数据）。

第二版：放权建议卡、"我"抽屉里的规则撤销、玄武认识的 TA 名片、离线时的只读缓存。

### 6.1 平台顺序（2026-11-06 定）

**先做 Android，iOS 等有 Apple 开发者账号后再上。** 用户两种手机都用；在 Linux 开发机上开发并在 Android 真机上日常使用。`ios/` 工程从第一天起保留并保持可编译，但不作为验收项。

- 没有付费开发者账号时，可以用免费 Apple ID 在 Mac 上把调试包装到自己的 iPhone（签名 7 天过期），但**收不到 APNs 推送**、不能上 TestFlight。iOS 正式使用以开通账号为前提。
- **只面向海外 Android（有 Google 服务的设备）**，不适配国内无 GMS 机型、不接厂商推送通道。
- 推送两条路：App 在前台时走 SSE 应用内实时更新；不在前台时走 FCM 系统推送，普通卡只有「有 N 件等你」和卡片 id，`agent_session` 仅按第 4 节允许会话标题例外。飞书 / Telegram 渠道保留为用户自选的额外提醒，不是 App 的依赖。

- **连接方式（2026-11-06 定）**：先在局域网用 http 直连 hub；在外时走用户自己的 WireGuard，传输由隧道加密。需要直接暴露到外网时再由用户配置 https 证书。App 只连配对码指定的那一个 hub 地址、不跟随重定向（M1 已实现）。
- **分发（2026-11-06 定）**：暂不上架 Google Play，先本地安装自用（用户尚未注册开发者账号）。applicationId 暂保持 `dev.xuanwu.xuanwu_mobile`，上架前再定。

### 6.2 开发阶段

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| M0 骨架 | `mobile/` Flutter 工程；`tokens.json` → Dart `ThemeExtension` 与 CSS；夜 / 晨主题；golden 测试对照 `docs/design/mobile-app/png/`；Android SDK 与真机调试 | `flutter test` 通过；Android debug 包能装到真机 |
| M1 配对与对话流 | hub：设备配对令牌（桌面端出二维码）、卡片投影接口 `app.card.v1` + SSE；App：扫码配对、对话流、三种卡片、状态条筛选、逐张模式、四个决定动作、"改一下" | 在真机上处理一张回复草稿和一张建 issue 卡，桌面端看到同样结果 |
| M2 派活与 run | 对话里派任务 → 计划卡 → 在跑 → 交付；run 视图（transcript、停止、打断后说话、等这一步做完再说） | 从手机派一个任务给 codex，中途打断并改方向，最后在手机上验收 |
| M3 推送与语音 | hub 登记设备的 FCM token 并发送不带正文的推送（遵守 2.5 的合并与作息规则）；点推送直达对应卡片；按住说话（端上转写优先） | 关掉 App 后有 `decide` 卡能收到推送，点开直接到那张卡；推送载荷里没有消息内容；语音交代一件事成功 |
| M4 iOS | 开通开发者账号后：iOS 构建、APNs、端上语音、权限文案 | TestFlight 包在 iPhone 上跑通 M1–M3 的验收 |

## 7. 后果

- 好处：手机上没有导航成本；所有动作收敛成 approve / request_changes / reject / snooze，和 Action Gate 一一对应；每次点击都是放权和分拣模型的数据。
- 代价：需要在 hub 上新增卡片投影和"一件事一张卡"的稳定 id；~~对话流里要同时容纳聊天和卡片，长时间使用后需要按天折叠~~（2026-11-09 起卡片进「动态」Tab，对话只放说的话）。
- 风险：用户找不到"某个任务现在怎样了"——用"在跑"筛选和直接问玄武兜底；如果第一版试用中这类求助频繁，再考虑加任务列表。

## 8. 备选方案

| 方案 | 结论 |
| --- | --- |
| 4 个 Tab（待我处理 / 消息 / 对话 / 任务） | 否决：仍然按系统对象分页面，消息 Tab 在手机上没有明确用途 |
| 对话与卡片混在一条流（原 2.1、设计稿 25） | 2026-11-09 改为「动态 / 对话」两个 Tab：真机上 stop 通知与交付卡淹没对话，见 2.1 修订 |
| 桌面 Web 做响应式直接在手机上用 | 否决：页面数量和信息密度都不适合手机；也解决不了推送 |
| 纯 PWA | 否决：iOS 推送与后台限制 |
| 在手机上跑本地分拣模型 | 否决：分拣需要整段对话、项目和记忆上下文，这些都在 hub 上 |

## 9. 待定

1. ~~群聊里 @ 用户的消息是否绕过打扰额度~~ 已定（2026-11-06）：绕过，见 2.5。
2. ~~交付卡在手机上能否直接"合并 / 部署"~~ 已定（2026-11-06）：**派给 coding agent 做**。交付卡上"接受"只写验收结论；玄武随后提议"让 codex 合并并部署到 dev？"，生成一张新的计划卡（`decide`，`risk: high`），用户点"开始"后由 codex 在自己的工作区里执行。玄武和 hub 不新增 GitHub 合并或部署权限；这类计划卡不能被放权规则调成 `auto`。
3. GitHub 的定位（另立 ADR）：GitHub 的 issue、评论、review 请求改为来源插件产出的消息，走分拣 → 计划卡 → 派活，而不是写死在核心里的同步流程。本 ADR 不依赖现有 GitHub 集成。
4. 外部 claude / codex 会话续聊按 2.11 分阶段交付；外部会话的手机权限卡需补齐 continuation 与审批关联，P1 先提示到电脑授权。

## 10. 实现记录

### 2026-11-06 架构骨架

- 合同：`backend-ts/src/app/appContract.ts`（`app.v1`：卡片、对话流项、状态条、实时事件、决定、说话、握手），导出 `mobile/contract/app.v1.schema.json`；`mobile/contract/fixtures/` 前后端共用。
- hub：`GET /api/app/meta`（`backend-ts/src/http/app/appApi.ts`），其余 `/api/app/*` 在 M1。
- 令牌：`docs/design/mobile-app/tokens.json` → `scripts/mobile-tokens.mjs` → CSS 与 `mobile/lib/design/tokens.g.dart`。
- App：Flutter + Riverpod 3 + go_router；分层 contract / design / data / state / features，演示模式 `--dart-define=XUANWU_DEMO=true`；对话页、卡片、配对页、我、run 占位；17 个测试含夜 / 晨截图测试。架构说明见 `mobile/README.md`，开发规则见 `mobile/AGENTS.md`。
- M0 剩余：Android SDK、真机 debug 包。

### 2026-11-06 agent 授权弹窗（2.10）

- hub：`providerApprovalCard` / `pendingProviderApprovals`（`backend-ts/src/app/appRunAccess.ts`）把运行中 run 的未决 `pi_approval_requests` 投影成卡片，`feedProjection.ts` 放进对话流；`POST /api/app/cards/approval:<id>/decision` 与 run 视图共用 `resolveProviderApprovalDecision`（scope `turn`）；推送按 `run:<id>` 合并。
- App：`mobile/lib/features/approval/approval_sheet.dart` 的 `ApprovalGate` 包在 `MaterialApp.router` 的 builder 上，监听对话流状态弹出 `ApprovalSheet`；合同不变（复用 `subject_ref.type = run`），共用样例 `mobile/contract/fixtures/approval_card.json`。

### 2026-11-06 桌面会话提醒与只读查看（2.11）

- 开发机：`scripts/agent-hooks/session-hook.mjs`（hook 入口只写本地 spool 并起一个分离的子进程发送，自身不输出、总是退出 0）；`scripts/agent-hooks/install.mjs --hub <地址>` 安装 / `--uninstall` 卸载，不带 `--token` 时用桌面令牌（`XUANWU_AUTH_TOKEN`）向 hub 申请上报令牌。测试 `node --test scripts/agent-hooks/session-hook.test.mjs`。claude 的 `UserPromptSubmit` / `Stop` 载荷已用真实会话核对；codex 的字段按同名处理，缺 `last_assistant_message` 时从 transcript 尾部取最后一条回复。
- hub：迁移 `115_external_agent_sessions`（`external_agent_sessions`、`external_agent_turns`，`app_devices.scope`）；`backend-ts/src/app/externalAgentSessions.ts`（入库、2 分钟没人接才出卡、读会话）；`backend-ts/src/http/app/agentSessionApi.ts`（`POST /api/agent-sessions/tokens`、`POST /api/agent-sessions/report`、`GET /api/app/agent-sessions/:id`）；`server.ts` 限制上报令牌只能调上报接口；推送对这类卡用「<agent> 跑完了，等你看看」，按 `session:<id>` 合并。
- 合同：`subject_ref.type` 新增 `agent_session`，新增 `app.agent_session.v1`；共用样例 `mobile/contract/fixtures/agent_session_card.json`、`agent_session.json`。
- App：`mobile/lib/features/session/agent_session_page.dart`（路由 `/session/:id`）；卡片上「看会话」；点推送直接进会话页。截图基线 `goldens/18-session-*.png`、`18-session-card-*.png`。

### 2026-11-11 「我」里的设置、命令的「以后都允许」、绑定建议卡（用户要求）

用户明确要求，以下三处修订 2.6、2.7 和 M1「手机不提供 approve_always」的约定：

- **2.7「我」里的设置**：增加两块。①「玄武主动找你」：主动回合（`docs/design/pi-proactive-turn.md`）的开关、事情等多久提醒、每天最多、最小间隔、午间时刻，与网页「联系我与通知 · PROACTIVE」是同一份设置。②「以后都允许的命令」：玄武在中心机器上跑命令（`host_shell`）时用户点过「以后都允许」的程序，每个可收回，属于 2.7 的"玄武学会的规则（可撤销）"。接口 `GET /api/app/settings`、`POST /api/app/settings/proactive`、`POST /api/app/settings/host-shell/revoke`，合同 `app.settings.v1` 等。其余设置仍在对话里说或回电脑改。
- **`approve_always` 只开放给玄武的命令卡**：`host.shell_exec` 的 Gate 卡在单条简单命令、程序不在禁止名单（shell、sudo、rm、脚本解释器、git 等）时，次动作多一个「以后都允许 <程序>」。2.10 的 coding agent 权限卡不变：手机上仍然只有「仅这一次允许」和「拒绝」；回复发送仍不能放开。
- **会话绑定项目的建议卡**：`subject_ref.type` 新增 `project_binding_suggestion`（`app.v1` 内扩展；旧 App 逐项跳过未知卡）。动作「绑定」(approve) /「不用了」(reject) /「稍后」(snooze)。建议卡（含 `autonomy_suggestion`）的「不用了」不收集 Inbox 分拣原因。

### 2026-11-16 会话完成提醒三档（用户要求，修订 2.11「没看到才推」）

实测 Mac mini 三天的推送记录：会话卡从 `Stop` 到 hub 发出推送的时间，绝大多数为 120–134 秒，正是 2 分钟等待加最多 15 秒的投影兜底周期；FCM 返回成功 94/96。用户感到的延迟主要来自这条规则，不是 FCM 积压。用户要求让这段等待可选：

- **三档**，存 `app_preferences` 的 `app.session_notify`：
  - `unseen`（默认，原行为）：跑完 2 分钟没人在桌面上接着说才出卡、推送；
  - `immediate`：跑完就出卡并推送，并跳过刚离开 App 的 60 秒宽限期（仅会话卡；其它卡仍等）。同一会话 60 秒内再跑完仍合并成一条；
  - `off`：照常（2 分钟后）出卡进信息流，但会话卡（含「在问你」）不推送。
- 出卡等待同时作用于网页首页的「你的会话」（`GET /api/agent-sessions`），两边保持一致。
- 接口：`GET /api/app/settings` 增加 `session_notify`；`POST /api/app/settings/session-notify`（合同 `app.session_notify_update.v1`），保存后发布 `app.feed_changed` 立即重投影。`app.v1` 内向后兼容扩展：旧 App 忽略新字段；新 App 连旧 hub 时字段缺失，「我」里不显示这一块。
- App：「我」新增「电脑上的会话跑完」一块，复用 2.7 设置的分段胶囊：立即 / 没看到再提醒 / 不推送。
- 实现：`backend-ts/src/app/sessionNotifyMode.ts`、`externalAgentSessions.ts`（`unseenAgentSessionCards` 等待随档位）、`appPush.ts`（推送与宽限期）、`http/app/appSettingsApi.ts`；`mobile/lib/features/me/me_settings.dart`。

### 2026-11-18 候选技能卡（ADR-XW-0101，用户反馈）

真机上用户把候选技能卡当成待办点了「我已处理」：卡片沿用通用提案的 `action_proposal`，App 按 Inbox 卡给出三个驳回原因。
`subject_ref.type` 新增 `skill_candidate`（`app.v1` 内扩展，旧 App 跳过）：`tone: xuanwu`、标签「玄武想学 · 新技能 / 修订技能」，
动作「留下」(approve) /「改一下」(request_changes) /「删除」(reject，不问原因) /「稍后」(snooze)；这类卡不推送。

### 2026-11-23 待办面板（用户反馈：待办能建，但没地方看）

开着的待办只以「要你定 · 待办」卡出现在动态；点了完成 / 忽略、点了稍后，或你回复对方后玄武顺手关掉，卡就消失，之后哪里都看不到。卡片上的「记成待办」也只写了分拣标注，没有真的建待办。

- 动态头部「我」左侧加一个「待办」图标，打开底部面板（与「等你和在跑」同一种面板，不是新 Tab、不是新页面，2.1 的两个 Tab 不变）：开着的待办可「完成」，点一行回到动态里那张卡；「最近 14 天关掉的」写明已办 / 已忽略、谁关的（你点的 / 你回复后自动关掉 / 你说办完了）和自动关闭的理由，可「重新打开」，卡片回到动态。
- 新待办仍由玄武推到动态（2.2 的 `decide` 卡），面板只负责回看和纠错。
- **2026-12-02 修订**：待办不是要你定的事。卡片 `kind` 仍是 `decide`（旧 App 照常显示），`intent = todo`，标签只写「待办」，不计入 `status.waiting`；`app.status.v1` 新增可选的 `todos`（开着的待办数，含「先不做」和点了稍后的），显示在清单图标上。新待办照常推送，标题为「新记了一条待办」。玄武的现状摘要里待办也单列，不算「等你决定」。
- 「记成待办」（App 与网页的驳回原因 `todo`）现在真的建一条待办，同一提案只建一次；标注照写。
- 接口：`GET /api/app/todos?days=14`（`app.todo_list.v1`），`POST /api/app/todos/:id/{complete,dismiss,reopen}`，写后发布 `app.feed_changed`。网页同样的数据走 `GET /api/pi/inbox/todos`、`POST /api/pi/inbox/todos/:id/reopen`，在「待我处理」页新增「待办」一节。玄武多了只读工具 `todo_list`，能回答「我有哪些待办」「那件事办了没」。
- 实现：`backend-ts/src/pi/inbox/todos.ts`、`http/app/appTodosApi.ts`；`mobile/lib/state/todo_state.dart`、`mobile/lib/features/thread/todo_sheet.dart`；`frontend/src/pages/command-center/TodoSection.jsx`。
