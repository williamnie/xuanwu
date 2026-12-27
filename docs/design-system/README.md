# Xuanwu Design System（前端设计规范）

本目录是 **整体项目唯一的前端视觉规范**。任何在本仓库中编写、修改前端 UI 的 Agent（Codex / Pi / 人工贡献者）都**必须先阅读并严格遵守**本目录中的规范。

## 目录结构

| 文件 | 作用 |
|---|---|
| `README.md` | 本文件，入口与使用方式 |
| `spec.md` | **设计规范正文**：设计原则、设计令牌（颜色/圆角/字体/字号/间距/阴影）、组件规范、动画规范、禁忌清单 |
| `tokens.css` | 可直接引入的设计令牌（CSS 变量），含浅色「简洁」与深色「极客」双主题 |
| `components.css` | 规范内全部标准组件的参考实现 |
| `examples/index.html` | 组件总览（厨房水槽页），浏览器直接打开即可预览 |
| `examples/chat.html` | 完整页面示例：对话工作台 |
| `skills/xuanwu-ui/` | **设计规范 Skill 源文件**（`$xuanwu-ui`），支持跨 Agent 调用的即插即用指令与规范 |

## Agent / Codex / Claude 使用方式

本仓库的 `AGENTS.md` 已要求所有前端任务先读取本目录。需要主动启用全局 Skill 时使用：

> `$xuanwu-ui 按玄武设计规范实现或改造当前前端，并完成明暗主题与响应式验收。`

安装 Skill 到本地 Agents 环境（Codex / Claude / ~/.agents）：

```bash
./scripts/install-agent-skill.sh all
```

全局 Skill 默认关闭隐式调用，不会把玄武风格自动应用到其他项目。

## 速查

- 改样式前：查 `tokens.css` 有没有现成变量 → 查 `components.css` 有没有现成组件 → 都没有才新增，并回写进这两个文件。
- 浏览器打开 `examples/index.html` 可一键切换明暗主题对照全部组件。

## 一句话原则

> **方形几何 · 等宽微标签 · 单点荧光强调 · 细线分割而非色块堆叠 · 克制且一致的动效。**

任何「大圆角、大阴影、大面积彩色色块、渐变花哨按钮」的设计在本仓库**一律不接受**。


## 外部会话续聊验收（2026-11-08）

网页待回复会话原先复用 Request card，2026-12-02 起改为「你的会话」细线行（见下）；外部会话页复用 Composer 外壳、发送控件、GFM 排版与既有令牌，不新增色彩/几何/动效档位。状态以 info / warning / success / error 表达，用户消息沿用运行态蓝色；无额外权限设置入口。
浅深色与响应式截图、隔离夹具说明见 [session-reply/screenshots](screenshots/session-reply/README.md)。新 CSS 已纳入 Global.typescale-contract，既有全局样式合同覆盖它。

## 待我处理 · 待办（2026-11-23）

「待我处理」页在「要你拍板」与「玄武在做的」之间新增「待办」一节：复用 `home-progress` 的头部、细线行与 `status-dot`（开着 `warning`、已关 `--text-faint`），
关掉的行标题降为 `--text-muted`，行尾「重新打开」沿用 `home-progress-link` 文字按钮，自动关闭的理由用 `--text-sm` muted 换行。
无新颜色、圆角、字号或动效；`TodoSection.css` 已纳入 Global.typescale-contract。浅深 × 1280 / 760 已目检。
2026-11-30：开着的行尾加「完成 / 忽略」两个 `home-progress-link` 文字按钮（`todo-row-actions` 只排间距），因为「先不做」记下的待办只在这里、不出卡。无新颜色、圆角、字号或动效，浅深 × 1280 / 760 已目检。
2026-12-02：待办在网页只放这一节，「要你拍板」不再出待办卡。行内加到期（`home-progress-meta`，今天到期 `--warning`、已过期 `--error`），过期和今天到期的排最前；行尾加「更多」（lucide 13px 箭头），展开一行右对齐的「创建 Issue / 创建定时任务」文字按钮。无新颜色、圆角、字号或动效，浅深 × 1280 / 760 / 390 已目检。

## 待我处理 · 你的会话（2026-12-02）

你自己在电脑上开的会话（在问你 / 玄武转进去的续聊）不再出 Request card、不计入「要你拍板」，改放「待办」与「玄武在做的」之间的「你的会话」一节；没有会话时整节不显示。
复用 `home-progress` 头部、`todo-row` 细线行与 `status-dot`（在问你 `warning`、在跑 `running`、没送进 `error`、跑完了 `idle`），问题摘要用 `todo-row-note`，行尾「看会话 / 先不看」为 `home-progress-link` 文字按钮。
设置 → 通知新增「电脑通知」：复用 `settings-preference-row`，每台电脑一行，secondary「试发一条」+ 原生勾选框。无新颜色、圆角、字号或动效，浅深 × 1280 / 760 / 390 已目检。

## 待我处理 · 最近交付带结果（2026-12-02）

「最近交付」从页底一行标题改为「要你拍板」下面的一节，最多 3 个任务：`home-progress` 头部与细线行，`status-dot`（已完成 `success`、失败 `error`、又重新开始 `idle`）+ 标题文字按钮 + 相对时间，结果正文用 `--text-sm` / `--text-secondary` 整行显示，不截断、可选中复制。
任务详情「现在怎样」在任务完成后直接显示同一句结果，沿用 `work-state-summary`。无新颜色、圆角、字号或动效，浅深 × 1280 / 760 / 390 已目检。

## 对话附件：图片和文件（2026-11-28）

玄武对话页的 composer 打开 `allowFiles`：左下「+」、粘贴、拖入都收任意文件，与图片合计最多 10 个；代码 agent 会话的 composer 仍只收图片。
文件卡复用图片附件卡的几何（92×76、`--radius-md`、底部名条），内容区为 `--bg-secondary` 底 + lucide `FileText` 16px + mono 大写扩展名微标签。
消息里的文件链接渲染为 `markdown-attachment-file` chip：1px `--border-color`、`--radius-xs`、`--surface-raised` 底、`--text-md`，hover 同 secondary 按钮，点击带登录头下载。
无新颜色、圆角、字号或动效；顺手修正图片附件错误态的非法背景值（改为 `--error-bg`）。浅深两套主题已在 1280 宽目检。

## 玄武对话：执行摘要（2026-11-30）

玄武对话页按 spec 5.8「会话执行过程」显示每回合在做什么：回复上方一条透明底、`--border-light` 底线的摘要，mono `--text-sm`，只有一个 13px lucide `Loader2` 转圈（`--info`）。
文案依次为「正在想… / 正在调用 X · 已用 N 个 / 正在回复…」，结束后为「用了 N 个工具（· M 个出错）」；没有调用工具的回复结束后不显示。
工具明细默认折叠，展开为细线列表：状态图标（`--info` / `--success` / `--error`）+ mono 工具名 + 截断的参数摘要，新事件不改变展开选择。替换了原先的「玄武正在处理」框，不新增颜色、圆角、字号或动效；样式在 `PiChatActivity.css`，已纳入 Global.typescale-contract。浅深色已在 1200 宽目检。

## 会话关联卡：操作整行放到正文下面（2026-11-30）

「待我处理」的会话关联卡（YOUR SESSION）有 6 个操作（接着做 / 另开 / 做完了 / 先不做 / 不是这个 / 换个会话），放在右侧会把正文挤成窄列。
按 spec 5.8.1 的 2026-11-30 补充，这张卡在所有宽度都用 760px 以下的布局：两列网格，操作组 `grid-column: 2` 整行放在正文下面、左对齐、可换行；按钮仍为 secondary、一次点击。新增「先不做」用 lucide `ListTodo` 13px。
无新颜色、圆角、字号或动效；浅深 × 1280 / 760 已目检。

## 待我处理 · 确认卡（2026-12-03）

分拣结论和用户以往的做法对不上时出的卡（`precedent_ask`，SAME AS USUAL）：沿用会话关联卡的布局，引用对方原话，4–5 个 secondary 操作整行放在正文下面，以往的做法排第一。
无新颜色、圆角、字号或动效，浅深 × 1280 / 760 / 500 已目检。

## 放权规则 · 你交代过的（2026-12-04）

设置 → 放权规则在规则表上面加「你交代过的」：细线行，一句话写清范围（`--text-md` / 600）+ 上次用到的时间（`--text-sm` muted），行尾原生下拉（直接做 / 先问我 / 不用管）和 secondary「撤销」。760px 以下操作换到正文下面。
确认卡多一个「以后都直接做」，用 lucide `ShieldCheck` 13px。无新颜色、圆角、字号或动效，浅深 × 1280 / 760 / 500 已目检。

## 记忆页 · 项目须知与导入原文（2026-12-04）

记忆页的层 Tab 增加「项目须知」「导入原文」，这两个 Tab 下把权威、范围两个下拉换成项目下拉；「全部」不含导入原文。
须知卡沿用记忆卡，正文下面的「依据 N 条笔记」是 `pi-memory-link` 文字按钮（lucide `FileText` 13px），点开用历史记录的细线列表列出原始笔记。无新颜色、圆角、字号或动效，浅深 × 1280 / 760 / 500 已目检。

## v0.4.0 AI-Native 主对话 + Matter 卡片（2026-12-05）

Web 端默认首页切为「对话（主对话 + 右侧可折叠 340px `MatterDrawer`）」，侧栏一级导航收敛为 `01 对话 / 02 事项 / 03 消息`，旧工程管理入口收进可折叠次级区，底部保留「设置 + 主题切换」双控件。
新增 `MattersPage`、`MatterCard`、`MatterDetailPanel`、`MatterDraftList`、`MatterDrawer` 及四份样式文件（`Matters.css`、`MatterDrawer.css`、`MatterDetail.css`、`MatterDrafts.css`），全部纳入 `Global.typescale-contract.json`，严格复用既有令牌与 5.1/5.3/5.5/5.8.1 几何（无新颜色、无新圆角、无新字号、无新动效，重复卡片操作统一 secondary，过期草稿以 `--warning` 标注并禁用发送）。

## Web 端改版：待我处理为首页、任务收进执行过程、去掉事项黑话（2026-12-07）

用户体验 v0.4.0 后反馈 Web「不知道要干啥」，拍板方案 B：侧栏一级导航改为 `01 待我处理（首页，带要你拍板角标）/ 02 对话 / 03 任务 / 04 消息`，「更多」只放圈子、统计，底部仍是「设置 + 主题切换」。事项（matters）与执行记录（runs）不再占一级入口：事项路由保留给卡片跳转，执行记录作为任务的子视图。
任务页默认看板，顶部 `TaskSubviewTabs` 为「任务 | 我的会话 | 定时任务」；列表多一个「正在跑」筛选，看板与列表头部有「正在跑 N」secondary 按钮（`status-dot running` + 文字）。任务详情「执行」Tab 在执行列表下内嵌选中那次（默认最近一次）的 `RunContextBar` + `RunDetail`，外壳 `work-run-panel` 为 1px `--border-color` + `--radius-md` 细线视窗，高度 72vh（760px 以下 80vh）、内部各自滚动；旧 `#/runs?runId=` 读到所属任务后 replace 到 `#/tasks?workId=&runId=`。
「我的会话」复用 `home-progress` / `todo-row` 细线行与 `status-dot`（在问你 `warning`、还开着 `running`、已结束 `idle`），空状态为 34px lucide `TerminalSquare` + 一句说明。待我处理、任务、我的会话页头下各加一句 `--text-sm` muted 的大白话说明。
事项抽屉与详情的字段标签改为中文大白话（你要的是 / 做到什么算完 / 你后来补充的 / 关联的任务 / 来龙去脉 / 待发的回复），状态与来源也用中文；对话页「在跟的事」抽屉默认收起并记住偏好。按 spec 8 的 2026-12-07 补充执行。
新 CSS `pages/work/MySessions.css`、`pages/work/WorkRunPanel.css` 已纳入 Global.typescale-contract。无新颜色、圆角、字号或动效；浅深 × 1200 / 760 已目检。

## 任务详情左右分栏（2026-12-07）

用户实测后定：任务详情在 1024px 及以上分两栏，视口锁高、各自滚动。左栏（`minmax(340px, 1fr)`）只放「这件事现在怎样、要我做什么」：工具栏、标题状态、「现在怎样」与人工确认卡。右栏（`2fr`）是唯一的 Tab 区「执行过程 | 需求说明 | 交付结果 | 动态」，Tab 条在顶部、内容全高铺满；执行过程 Tab 顶部一行横向执行切换（`work-run-chip`：`--radius-xs` + 1px 边，选中为 `--nav-active` 底 + `inset 0 -2px 0 var(--primary)` 下划线，沿用原执行列表的 7px 状态点与 1.4s 运行脉冲）+ 折叠的「执行配置」，下面 `WorkRunPanel` 铺满。
默认 Tab：待确认 / 排队中看需求说明，执行中 / 失败 / 等你处理看执行过程，完成看交付结果；自动选中的 Tab 读完是空的就换到有内容的那个，用户点过之后不再自动换。1024px 以下退回单列（左栏内容在上、Tab 区在下，执行面板 72vh / 80vh）。
左栏标题在分栏下用 `--text-3xl`。原纵向执行列表的样式已删除，圆形与循环动画白名单换成芯片选择器，未扩项。新 CSS `pages/work/WorkDetailSplit.css` 已纳入 Global.typescale-contract。无新颜色、圆角、字号或动效；浅深 × 1634 / 760 已目检。

## 设置 · 每日预算（2026-12-10）

设置 → AI 连接在「按用途分模型」与「助手偏好」之间加「03 每日预算」：复用 `model-policy-settings` 的细线行、`ds-mono-label`、`form-control` 与 secondary「保存预算」。三行：今天（已花 / 上限 + 一句状态）、上限（数字输入）、单价（当前对话模型的输入 / 缓存命中 / 输出三个数字输入）。
无新颜色、圆角、字号或动效，没有新 CSS；浅深 × 1280 / 760 / 390 已目检，无横向溢出。

## 你的会话 · 网页回答 agent 授权（2026-12-14 目检）

续聊里 agent 要授权时，会话页在状态下面列出命令 / 路径（`code`）、到点自动拒绝的时间和原生选项：secondary「仅这一次允许 / 这个会话里都允许 / 以后都允许 · 规则」+ `btn-danger`「拒绝」，复用 `external-session-message-status` 与 `external-session-actions`。
「以后都允许」后面的规则用 `external-session-approval-rule` 取消按钮的大写：大小写就是规则本身（同 `pi-chat-pending-action-program`）。无新颜色、圆角、字号或动效；浅深 × 1280 / 760 / 390 已目检，按钮换行、长命令不横向溢出。

## 缺工具时一键安装（2026-12-17）

上手引导缺 `dws` / `lark-cli` 时，唯一主按钮是「帮我装上」，「装好了，再试一次」退为 secondary；进度沿用 `onboarding-terminal` 输出卡与 `Working` 转圈。
来源插件概览的 REQUIRES 行尾给 secondary「安装」（lucide `Download` 14px），输出沿用 `source-plugin-terminal`。Claude herdr 不可用提示里给 secondary「安装 herdr」，输出块 `native-terminal-output` 与 `source-plugin-terminal` 同一组 `--terminal-*` 令牌。
无新颜色、圆角、字号或动效；浅深 × 1280 / 760 / 390 已目检，无横向溢出。

上手第 1 步「装好要用的工具」：复用 `onboarding-bind` 的选项行（`.onboarding-tool` 只加顶对齐和一行 `--text-muted` 说明），多选框勾选；唯一主按钮「装上选中的」，全部装好时换成「继续」。安装输出沿用 `onboarding-terminal`。

## 待我处理 · 要不要记成待办（2026-12-23）

你在聊天里答应了要自己去做一件事时出的卡（`todo_offer`，SAVE AS TO-DO）：标题是要记的事，引用你的原话，操作为 secondary「记下来」（lucide `ListTodo` 13px）和「不用」（`X` 13px），布局同「做过了」卡。
无新 CSS、颜色、圆角、字号或动效；浅深 × 1280 / 760 / 500 已目检，无横向溢出。

## 新玄武网页 · 左侧导航、待我处理、悬浮输入框（2026-12-26）

新玄武（`backend-ts/src/core/web`）原来是顶栏标签、输入框一直占着页面底部。改成和老版一样的外框，样式在 `shell.css`：

- 左侧导航 `--sidebar-width`：名字、状态和「全停」在上，中间是 `01 待我处理 / 02 对话 / 03 看板 / 04 项目 / 05 日报`（插件关了就没有对应那项），底部只有「设置」和主题切换。当前项沿用 `ds-nav-item` 的中性底 + 主色细线。980px 以下横到顶上；首次设置时也横着，只留名字和状态。
- 首页是「待我处理」：要你拍板（`ds-request-card`，操作都是 secondary）→ 最近交付（最多三件，带结果）→ 正在做 → 待办 → 闹钟和提醒，后几块沿用 `home-progress` 的细线行。侧栏角标只数要主人动手的。页面级主按钮只有「新建 Issue」，输入框点开以后它退成 secondary，实底留给发送。
- 输入框全站只有一个：对话页固定在底部，别的页是右下角 320px 的小条，点开成 `--radius-lg` 的卡片，Esc 或右上角收起，草稿一直在。它浮在内容上面，滚动区末尾留 72px，最后一行能滚到小条上方。
- 倒计时和按住的卡在每一页都露面（别的页弹在小条上方），其余要点的卡只在首页和对话页。没露面的不能报成看见了。

无新颜色、圆角、字号或动效；浅深 × 1280 / 1000 / 900 / 420 已目检，中英文都没有横向溢出。

## 新玄武网页 · 首次设置补全（2026-12-27）

- 五步：接上模型 → 装工具 → 配设备 → 确认项目 → 接上消息。页头左边是步数，右边能随时换语言。页脚左边「上一步」，右边「先用起来」（secondary）和唯一主按钮「下一步 / 开始使用」；接模型那步没有页脚。
- 装工具：一行一个，没装的是「装上」，装的时候和没装成时把输出放在行里的 `lab-code`，装好了换成带版本号的 `ds-status-pill`。同一块也在「设置 → 工具」，那里还能「再走一遍」。
- 接钉钉、飞书：在插件那一行里往下走（装工具 → 打开登录链接 → 钉钉发一句带码的话 → 认人），按钮都是 secondary。引导里没接的排在前面。
- 走完去对话页，输入框里备好第一句话，不自动发。

无新颜色、圆角、字号或动效；浅深 × 1100 / 420 已目检。
