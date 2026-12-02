# TD-5：页面——消息、插件中心与相关设置

- 状态：Draft
- 日期：2026-10-31
- 上游：ADR-XW-0098 第 2.4、3 节；TD-1 第 11.3 节、TD-2、TD-3 第 11 节、TD-4 第 7 节、TD-6 第 7 节、TD-7 第 8 节、TD-8、TD-9（本文只汇总各 TD 的接口，定页面结构与交互）
- 设计合同：`docs/design-system/README.md`、`docs/design-system/spec.md`（已完整阅读）。本文**不引入新的颜色、圆角、字号、阴影、图标或动效**；朱雀页面只提供信息架构和交互流程，不带入它的视觉（朱雀用 Tailwind，玄武不用）

## 1. 信息架构

### 1.1 现有导航（已核）

- 主导航（`frontend/src/pages/assistantModules.js` `PRODUCT_NAV_ITEMS`）：**待我处理**（路由 `inbox`）、任务、执行记录、对话、统计；底部：设置。
- 设置分区（`settingsNavigation.js`）：项目、AI 连接、通知与外部连接、通用、高级（运行维护、安全与权限、技能与工具、记忆、执行预设、处理记录）。

**命名冲突**：现有路由 `inbox` 是"待我处理"（首页）。新的消息收件箱不能再叫 `inbox`。

### 1.2 新增与改造

| 位置 | 名称 | 路由 / 分区 | 内容 | 来源 TD |
| --- | --- | --- | --- | --- |
| 主导航（新） | **消息** | `messages` | 按会话看消息与分拣结论 | TD-1 |
| 待我处理（改造） | — | `inbox` | 新增：简报卡片、Inbox 来的回复草稿 / 待办 / 提醒 / triage issue、放开提示、待确认记忆计数 | TD-1、TD-3、TD-4、TD-6 |
| 设置（新分区） | **来源插件** | `settings/plugins` | 插件中心 | TD-2 |
| 设置 · 通知与外部连接（改造） | — | `settings/notifications` | 新增：联系我、作息、简报设置 | TD-6 |
| 设置 · AI 连接（改造） | — | `settings/ai` | 模型与登录（多 provider OAuth、本机 Pi 导入、按用途选模型）；**Soul** 子区块替代 persona | TD-7、TD-8 |
| 设置 · 高级 · 安全与权限（改造） | — | `settings/security` | 新增：放权规则 | TD-3 |
| 设置 · 高级 · 技能与工具（改造） | — | `settings/skills` | 知识型 / 可执行分区、导入 | TD-8 |
| 设置 · 高级 · 记忆（改造） | — | `settings/memory` | 三层浏览、确认推断、导入 | TD-9 |
| 设置 · 高级 · 处理记录（改造） | — | `settings/activity` | 分拣调试（朱雀 TriageDebug） | TD-1 |

"来源插件"放在设置第一层而不是高级里：它决定什么进入消息页，是日常会调整的配置。

## 2. 消息页（`messages`）

### 2.1 布局

桌面两栏，沿用对话页的"左列表、右内容"骨架：

```
┌ 会话列表（侧栏宽度 --sidebar-width）┬ 会话详情 ───────────────────────────────┐
│ 筛选：来源 · 档位 · 有待处理         │ 头部：会话名 · 来源 · 档位选择 · 项目绑定  │
│ ─────────────────────────────────── │ Fact Strip：消息数 / 待处理 / 最近分拣 /   │
│ ● 张三（单聊）   DINGTALK  2 待处理  │            状态                           │
│   最后一条消息摘要 · 10:42           │ ─────────────────────────────────────── │
│ ○ 项目群         DINGTALK  CONTEXT   │ 时间线：消息按时间排列；每段分拣结论       │
│ …                                    │ 作为一条细线分隔的结论行插在段末尾         │
│                                      │ ─────────────────────────────────────── │
│                                      │ 底部操作：立即分拣                        │
└─────────────────────────────────────┴─────────────────────────────────────────┘
```

760px 以下单列：先列表，点进详情，头部带返回。

### 2.2 组件映射（只用规范已有组件）

| 元素 | 规范组件 |
| --- | --- |
| 会话列表项 | 5.4 侧边栏列表项：标题 `--text-md`，元数据行 mono `--text-2xs` |
| 来源、档位、结论类型标签 | 5.5 status-pill / 3.3 微标签；结论颜色映射：`reply_draft`、`todo` → warning；`triage_issue` → info；`ignore` → muted；`needs_review`、失败 → error；`remember` → muted |
| 会话状态 | 5.5 status-dot：`triaging` → info 脉冲；`collecting` → muted；`failed` → error；`waiting_model` → warning |
| 头部事实 | 5.6 Fact Strip |
| 消息 | 不用气泡（这些不是和玄武的对话）：发送方 mono 微标签 + 正文，本人消息左侧加 1px `--border-color-hover` 细边条区分，不用色块 |
| 结论行 | 细线分隔的行：结论 pill + 理由一句 + 关联对象链接（提案、待办、issue、记忆） |
| 档位选择、项目绑定 | 现有 select 控件 |
| 空状态 | 5.9：未启用任何插件时，lucide 图标 + "还没有启用来源插件" + secondary 按钮"去启用" |

主色实底按钮：本页不放（"立即分拣"用 secondary）。符合 0.3 单点强调。

### 2.3 交互

- 档位修改即时生效并记审计；从 `context_only` 改为 `triage` 时提示"只对之后的消息生效"，并提供"分拣最近 20 条"。
- 结论行上的操作：对 `ignore` 可"这是闲聊 → 以后这个人的闲聊都不用管"（TD-1 第 8 节）；对 `reply_draft` 跳到待我处理里的那张卡。
- 列表实时更新沿用现有 SSE 机制（与对话页相同的订阅方式），不新增轮询。

## 3. 待我处理（改造）

- **简报卡片**：页面顶部，一张 5.8.1 Request card 样式的卡，展示最近一份简报正文（折叠，默认显示前 4 行），右侧 secondary "手动生成"。
- **Inbox 来的事项**：沿用现有的 Request card 列表，新增卡片类型：
  - 回复草稿：卡内显示对方原话（引用样式）、草稿（可编辑 textarea，沿用现有表单控件）、`purpose`；操作 secondary"发送"、"丢弃"、"改了再发"。"发送"二次确认。
  - 待办：标题、到期。可用待办内容起草玄武 Issue 或 cron 定时任务，也可选择“完成”或“忽略”。打开草稿不改变待办状态。（2026-12-02 改：待办不再出卡，见下方「待办」一节说明）
  - 提醒 / triage issue：沿用现有动作审批卡，按钮增加"批准，以后同类自动"（TD-3），对锁定为问的动作不显示。
  - 放开提示：一句话 + "以后自动" / "不用了"。
- **待确认记忆**：一行计数链接到记忆页的"待确认"筛选，不在首页逐条展示。
- 每张卡片的操作统一 secondary（规范 5.8.1 的 2026-10-15 补充）。

## 4. 设置 · 来源插件

### 4.1 列表

终端视窗容器（5.0）包住插件列表；每行：

| 列 | 内容 |
| --- | --- |
| 名称 | 插件名 + 版本（mono） |
| 来源 | `CATALOG` / `LOCAL`（未经审查，warning pill） |
| 状态 | status-dot + 健康状态（TD-2 7.3 五态） |
| 依赖 / 授权 | 依赖缺失、未登录时给出原因 |
| 操作 | 启用 / 停用开关；"设置" |

### 4.2 插件详情（抽屉，沿用 `IntegrationSettingsDrawer`）

分 Tabs（5.3）：

1. **概览**：说明、依赖检测结果、授权状态与"登录"（展示脱敏后的链接或设备码）、健康与最近错误（stderr 尾部，mono）、断档提示。
2. **设置**：按 manifest 的 `settings` 渲染表单；`role=self_id` 的字段单独标出"本人 ID（用于识别你自己发的消息）"；`secret` 类型只写不回显（沿用 API Key 字段的现有交互）。
3. **会话**：该来源的会话列表与档位（与消息页同一数据），可批量改档位；人的档位也在这里。
4. **授权**：该来源相关的放权规则（TD-3 的规则列表按来源过滤）。

保存设置后若插件在运行，提示"重启后生效"并提供 secondary "重启"。

## 5. 设置 · 通知与外部连接（改造）

在现有通知设置下新增三块，均为表单：

- **联系我**：渠道选择（已配置的飞书机器人 / Telegram / 指定插件会话），"发一条测试消息"，每日上限。
- **作息**：时区、工作日（7 个复选）、上下班时间、早晚报时间、下班行为两个开关。
- **简报**：启用、是否替代项目通知日报。

## 6. 设置 · AI 连接（改造）

- **模型与登录**：在现有 `PiProviderConnectionFlow` 上扩展：provider 列表来自 SDK，支持 OAuth 的显示"订阅登录"；登录过程中按 SDK 事件展示链接、设备码或输入框（TD-8 A3）；"从本机 Pi 导入"按钮与结果列表；"按用途选模型"表格（对话 / 分拣 / 记忆 / 简报 / 通知）。
- **Soul**：替换 `PersonaSettingsPanel`。左侧编辑器（沿用现有多行编辑器控件，等宽字体），右侧"Pi 实际看到的"编译预览；底部历史版本列表与回滚；保存带 revision 冲突提示。分拣摘要预览单独一块（只显示"关于我""我在意的"两节）。

## 7. 设置 · 高级（改造）

- **安全与权限 · 放权规则**：表格：动作、来源、范围、当前模式（select：问我 / 自动 / 禁止）、连续批准、自动次数、最近一次；顶部总开关、每日上限、"全部改回问我"（danger 按钮，二次确认）。
- **技能与工具**：技能库分两个区块"知识型""可执行"；知识型区块有"导入"入口，打开候选列表（来源、名称、描述、丢弃的文件清单、秘密拦截原因），逐个导入。
- **记忆**：按 TD-9 第 3 节；"导入"入口打开候选列表，逐条收进来 / 忽略，可先编辑。
- **处理记录 · 分拣调试**：按会话、按 run 查看分拣输入（上下文快照）、输出、校验结果、token；可标注"判断错了"及期望结论，写入 TD-1 的标注集。

## 8. 前端实现约束

- 新 CSS 只能引用 `tokens.css` 变量；先查 `components.css`，没有的组件才新增，并回写到 `docs/design-system/components.css` 与 `examples/index.html`（README "速查"）。本文预期**不需要新组件**：上面所有元素都映射到了 5.0–5.9。
- 新文件纳入现有样式合同测试（`Global.styles.test.js`、`Global.typescale-contract.json`、`Global.inlineStyles.test.js`），不加例外。
- 每页加组件测试（沿用 `*.test.js` 的模式）与页面模型测试（`*Model.js` + 测试）。
- 文案：中文说明，英文大写微标签（spec 第 8 节）。

## 9. 验收

每个新页面或改造区块：

1. 浅色 / 深色 × 980px / 760px 截图目检，对照 `examples/index.html`。
2. 同一交互层主色实底 ≤ 1。
3. 760px 下单列、无横向溢出。
4. 前端样式测试、组件测试、lint、build 全部通过。
5. 结果按 spec 11.1 的方式记录证据目录。

## 10. 实施步骤

| 步 | 内容 | 依赖（后端） |
| --- | --- | --- |
| F1 | 消息页（只读：会话列表、时间线、结论行） | TD-1 S7 |
| F2 | 消息页的档位、项目绑定、立即分拣、闲聊规则 | TD-1 S7 |
| F3 | 来源插件设置（列表、详情四个 Tab） | TD-2 P1–P4 |
| F4 | 待我处理：回复草稿 / 待办卡片、"以后同类自动"、放开提示 | TD-1 S5、TD-3 A3–A4 |
| F5 | 放权规则表 | TD-3 A6 |
| F6 | 记忆页改造与导入 | TD-9 I1–I4 |
| F7 | Soul | TD-7 U1–U3 |
| F8 | 模型与登录扩展 | TD-8 L1–L3 |
| F9 | 技能分区与导入 | TD-8 K1–K3 |
| F10 | 联系我、作息、简报设置；简报卡片 | TD-6 C1–C5 |
| F11 | 分拣调试 | TD-1 S5 |

F1 / F2 实现说明（2026-11-01）：消息页在 `frontend/src/pages/messages/`（`Messages.jsx` 页面与状态、`MessagesChatList.jsx` 左栏、`MessagesChatDetail.jsx` 右栏、`messagesModel.js` 纯函数），接口 `frontend/src/api/inbox.js` 对应 TD-1 11.3。实现补定与偏离：

- 导航位置：「消息」放在主导航「对话」之后（编号 05），统计、自动化顺延为 06、07。
- 两栏是页面内的网格（左栏宽 `--sidebar-width`），不像对话页那样把列表挂进应用侧栏。760px 以下由 `paneMode` 决定只渲染列表或详情之一（不是 CSS 隐藏）：未选中时显示列表，选中后显示详情，头部"返回"清除选择；桌面默认选中第一条，窄屏不自动进详情。
- 结论颜色：`reminder` 本节未列，按"等用户确认"取 warning；`superseded` 的旧结论不进时间线。
- 结论行操作：`ignore` →"这是闲聊 → 以后这个人的闲聊都不用管"（`POST /decisions/:id/chitchat-rule`）；`reply_draft` 与带提案 / 待办 / needs_review 条目的结论跳到待我处理；带记忆的结论跳到设置 · 记忆。
- 档位：选择"跟随默认"即清除会话覆盖（PATCH `tier: null`）；响应带 `tier_applies_to_future_only` 时在 Fact Strip 下提示"只对之后的消息生效"并给 secondary"分拣最近 20 条"（`POST /triage`，`recent = 20`）。人的档位不在本页，留给插件详情的"会话"Tab（第 4.2 节）。
- 空状态：前端按"一个会话都没有"判断，文案为"还没有来源插件送来的会话"；"去启用"按钮在 F3 后接到设置 · 来源插件。
- 结论 pill 与会话状态点是页面内样式（`.messages-pill`、`.messages-state-dot`），按 5.5 的配方用既有 `--warning/--info/--error` 与对应 `*-bg`、`*-glow` 令牌，未新增颜色或组件变体；triaging 的 1.4s 脉冲登记进 `Global.styles.test.js` 的循环动画白名单，pill 的 2px 内边距登记进 `Global.typescale-contract.json`。

F3 实现说明（2026-11-01）：设置新增第一层分区"来源插件"（`settings?section=plugins`，旧写法 `source-plugins` 同样落到这里），排在 AI 连接之后、通知与外部连接之前。前端在 `frontend/src/pages/source-plugins/`（`SourcePluginsPanel.jsx` 列表与状态、`SourcePluginDetail.jsx` 四个 Tab、`sourcePluginsModel.js` 纯函数），接口 `frontend/src/api/sourcePlugins.js`。实现补定与偏离：

- 后端补齐 TD-2 的 HTTP 入口 `backend-ts/src/http/settings/sourcePluginsApi.ts`：`GET /api/source-plugins`（目录插件 + 已安装实例，未安装的也列出）、`GET /:id/checks`（现场跑 `requires` 与 `auth.check`，只给退出码结论和脱敏首行）、`POST /:id/install|enable|disable|restart`、`PUT /:id/settings`、`POST|GET /:id/login`。写操作对托管执行者 403；审计沿用 `PluginRegistry`（新增 `restarted`、`login_started` 两个动作）。运行时改为先装配再启动（`createSourcePluginRuntime` 在 `startServer` 之前），HTTP 才能拿到同一个实例。
- secret 只写不回显：接口响应只有 `secrets.<KEY>.configured`，不出现值或 `secret://` 引用；明文经 SecretService 存为 `secret://source-plugins/<实例 id>/<KEY>`，库里只存引用。输入框沿用 API Key 字段的交互（`type=password`、`autoComplete=new-password`、"已配置，留空不覆盖"），留空提交即保留当前凭据；保存后输入框清空。
- 列表的启用 / 停用开关用原生复选框（与联系我设置的开关同一写法），未安装的插件打开开关即先安装再启用；"设置"为 secondary。列表与抽屉里除"保存"外没有主色按钮。
- 健康五态 → status-dot：healthy → success、degraded / disconnected → warning、failed → error、disabled → muted；插件健康不是运行中任务，**不脉冲**（不新增循环动画）。来源 pill：`LOCAL` 为 warning（title"本地插件，未经审查"），`CATALOG` 为 muted。
- 登录：`auth.login` 在独立进程组里起，最多 10 分钟，输出去掉终端控制序列、经脱敏注册表处理、只留最后 4KB；接口最多等 5s 拿到首段输出（链接、设备码）再返回，页面在进行中时每 2s 取一次进度，结束后自动重新检测授权。"登录"按钮只在检测为未登录或健康原因为 `auth_required` 时出现。
- "会话"Tab：会话列表取 `/api/pi/inbox/chats?source=`，单个或批量改档位都走现有 `PATCH /chats/:id`（批量是逐个请求，跳过已是目标档位的会话），"跟随默认"即清除覆盖；人的档位新增 `GET /api/pi/inbox/people?source=`（TD-1 11.3 同步补一行），改档位走现有 `PATCH /people/:id`。
- "授权"Tab：`GET /api/pi/autonomy/rules?source=` 的规则逐条显示动作、范围、连续批准、自动次数、最近一次，mode 用 select（问我 / 自动 / 禁止），不可放开的动作（`releasable = false`）禁用"自动"选项。总开关、每日上限、"全部改回问我"留在 F5 的放权规则表，不在这里重复。
- 保存设置时插件在运行，提示"设置已保存，插件正在运行，重启后生效"并给 secondary"重启"。
- 未做：卸载、改宿主（节点，P6）、`inboxDefaultTiers` 接入插件 manifest 的 `default_tier`（消息页生效档位仍只按会话 / 人 / 系统默认解析）。浅深色与断点目检在 Issue #1023。
- 样式 `SourcePlugins.css` 纳入字阶合同，4 处 2px 微间距（名称 / 规则堆叠文本、pill 内边距、行内 code 纵向内边距）登记进 `Global.typescale-contract.json`；未新增颜色、圆角、字号、阴影、图标或动效。

F10 实现说明（2026-11-01）：设置 · 通知与外部连接在通知设置下方新增"联系我与作息"子区块（`frontend/src/pages/contact/`），一个保存按钮依次写 `/api/pi/contact/settings` 与 `/api/pi/schedule`；本页已有通知设置的主按钮，所以这里的保存与"发一条测试消息"都用 secondary（0.3 单点强调）。渠道只列飞书机器人 / Telegram（形态 B 未做，不列"指定插件会话"）；"简报 · 启用"用早报、晚报各自的勾选表达（都不勾即不发）。待我处理顶部的简报卡片（`command-center/BriefCard.jsx`）沿用 `.ds-request-card`，状态点用仅告知的 `--text-faint`，正文折叠为前 4 行，"手动生成"为 secondary。

F4 / F5 实现说明（2026-11-01）：

- **数据来源**：`/api/command-center/inbox` 新增来源 `inbox`（`backend-ts/src/http/work/commandCenterInboxItems.ts`），一次读出三类：`origin = inbox` 且仍为 `proposed` 的回复草稿 / 提醒 / triage issue 提案；`kind = todo`、`status = new` 的待办；`primary_intent = inbox_autonomy_suggestion`、`status = new` 的放开提示。待办与放开提示原本也会作为通用 Attention 出现，现在由 `inbox` 来源专门呈现，Attention 来源排除同一批条目，一件事只有一张卡；`inbox_needs_review` 仍是通用 Attention 卡。前端卡片在 `frontend/src/pages/command-center/InboxItemCard.jsx`（纯函数 `inboxItemsModel.js`），接口 `frontend/src/api/inboxItems.js`。
- **回复草稿**：引用为结论覆盖的他人原话（≤ 600 字，1px `--border-color-hover` 左边条，与消息页本人消息同一写法）；草稿 textarea 默认只读，"改了再发"切换为可编辑（再点为"取消修改"，恢复原稿），"发送"总是发送框里的当前文字，并在卡内二次确认（"确认发送到 X？发出后无法撤回"）。"丢弃"即驳回提案。
- **发送路径**（补 TD-1 7.3 / TD-2 7.6 留下的接入）：新增 `POST /api/pi/inbox/proposals/:id/send`（`content` ≤ 2000 字，只接受用户、托管执行者 403）。提案动作由 `message.reply_draft` 改为 `message.reply_send` 后走提案批准路径：生成待批 PI 动作、由用户批准；执行时 Inbox 回复投进来源插件 outbox（`pi/inbox/inboxReplySend.ts`，`authority = human_approval`，`action_gate_ref = pi_action:<id>`，幂等键 `inbox-reply:<PI 动作 id>`）。回复目标与来源一律取会话（`inbox_chats.reply_target`），不读 payload。审计 `inbox.reply_send_requested` 记是否改过与长度，不记正文。
- **待办**："完成" / "忽略"为 `POST /api/pi/inbox/todos/:id/complete|dismiss`。`attention_inbox_items` 没有 TD-1 3.4 写的 `done / dismissed` 状态，分别落为既有的 `actioned` / `ignored`；审计 `inbox.todo_completed` / `inbox.todo_dismissed`。
- **待办只放一处（2026-12-02，用户反馈同一条待办在页面上出现两次）**：「要你拍板」只放玄武在等你点头的事；待办是你自己要做的事，只在「待办」一节（`/api/pi/inbox/todos`），`/api/command-center/inbox` 不再返回待办，计数也不含它。到期的待办不例外，在「待办」里标出并排最前。「创建 Issue / 创建定时任务」在行尾「更多」里。App 动态仍出待办卡，但只当提醒、不算「等你」（ADR-0099 2026-12-02 修订）。
- **提醒 / triage issue**：沿用提案批准 / 驳回接口；"批准，以后同类自动"即 `decision = approve_always`，卡内一个范围 select（本会话 / 这个人 / 整个来源，默认本会话，TD-3 第 6 节）。是否显示由后端的 `releasable` 决定：只有 `reminder.create` 与 triage 状态的 `issue.create`；回复草稿、非 triage 的 issue 等锁定为问的动作不显示该按钮和范围。卡片没有另开审批模态。
- **放开提示**："以后自动" / "不用了"调 `POST /api/pi/autonomy/rules/:id/suggestion`（`accept`）。状态点用仅告知的 `--text-faint`。
- 所有卡片按钮都是 secondary（含二次确认里的"确认发送"）；组件测试逐个断言。
- **放权规则表（F5）**：设置 · 高级 · 安全与权限的执行权限面板下新增"放权规则"块（`frontend/src/pages/autonomy/`），沿用该页的 `.settings-permission-table` 细线表格；七列按本节第 7 节。显式规则（用户写过的）排在前面；不可放开的动作禁用"自动"选项。顶部"允许按规则自动执行"复选框与"每日上限"（0–1000）共用一个 secondary"保存"，只写这两个字段，提示阈值与时区保持不变；"全部改回问我"是 danger 样式（error 文字 + error 边框，spec 5.1），没有自动规则时禁用，点了在本块内二次确认。本块不放主色按钮。
- **未做**：待确认记忆的计数行（属 TD-4 / F6 的记忆页联动，已在 F6 补上）；"跳到待我处理里的那张卡"的定位（消息页仍只跳到待我处理页）。浅深色与断点目检在 Issue #1023。
- 样式 `InboxItemCard.css`、`AutonomyRules.css` 纳入字阶合同；放权规则表两处堆叠文本的 2px 间距登记进 `Global.typescale-contract.json`。未新增颜色、圆角、字号、阴影、图标或动效。

F6 实现说明（2026-11-02）：设置 · 高级 · 记忆改为终端视窗（`frontend/src/pages/PiMemoryPanel.jsx` 容器与状态，`pages/memory/` 下 `MemoryCard.jsx` 卡片、`MemoryToolbar.jsx` 筛选 / 批量 / 导出、`MemoryImportPanel.jsx` 导入、`MemoryCreateForm.jsx` 手动添加、`memoryPageModel.js` 纯函数），接口 `frontend/src/api/piMemoryClient.js` 对应 TD-9 第 5 节。实现补定与偏离：

- **筛选**：层用 Tab（全部 / 事实 / 情景 / 程序，spec 5.3）；权威、范围、状态为 select；"待确认 N"是 secondary 快捷筛选（`status = pending_review`），计数单独请求一次。范围"会话"对应 `scope = inbox_chat`。关键词输入 250ms 防抖，筛选都走服务端参数。
- **卡片**：pill 依次为状态（生效 success / 待确认 warning / 已停用、已过期 muted）、层、权威，受管记忆另加"受管"；范围右对齐。来源按 TD-9 3.2：推断记忆为"来源插件 · 会话名 · 日期"，点击跳到消息页并预选该会话（经一次性的页面跳转意图 `pages/navigationIntent.js`，不进 URL）；**只定位到会话，不滚到具体消息**。经验记忆有 `citation_url`（仅 http/https）时可点，否则显示引用文本；导入的显示原文件路径；受管显示"放权规则 #id"。
- **操作**：按 TD-9 3.3 由 `memoryActions` 决定，全部 secondary。受管记忆只有"撤销"（`PATCH /api/pi/autonomy/rules/:source_id {mode: ask}`），规则已回到问我（记忆已停用）时没有操作；推断记忆为确认（正文改过时按钮为"改后确认"，带 `content`）、否决、停用 / 启用、Pin，**不提供"只改不确认"的保存**；其他为保存（正文改过才可点）、停用 / 启用、Pin、遗忘。已 Pin 的不再显示 Pin（后端无取消 Pin 接口）。写操作都带 `expected_revision`。"历史"在卡片内展开（倒序），不另开抽屉。
- **批量**："全部确认 · N"（只含筛选结果里未停用的推断记忆，逐条调 confirm）与"全部停用 · N"（跳过受管与已停用的，走 `/batch`），二次确认在本块内展开（与放权规则表"全部改回问我"同一写法）。
- **导入**：入口按钮显示待筛选数量（`GET candidates?status=new` 的 `counts.new`，不触发扫描）；打开即 `POST /import/scan`，候选逐条"编辑 / 收进来 / 忽略"，kind 可在 10 种导入 kind 里改，只提交改过的字段；blocked 候选单列原因，不能导入；`server_local = false` 时提示"读取的是服务器上的目录"。导入与手动添加在页内展开，不用抽屉（设置抽屉的标题固定带"设置"后缀）。
- **导出**："导出 Markdown"带"含已停用"勾选，下载 `xuanwu-memory-<日期>.md`。
- **主色**：页面里唯一的主色实底是"手动添加"展开后的"添加"按钮；默认视图没有主色实底。
- **待我处理联动**：BriefCard 下方一行"待确认记忆 N 条 →"（`PendingMemoryLine.jsx`，N 为 0 时不显示），点击跳到记忆页并预设"待确认"筛选，补上 F4 / F5 未做的计数行。
- 样式全部在 `PiMemoryPanel.css`（已在字阶合同内），只用一般档间距令牌（pill 内边距、历史行堆叠文本用 `--space-1`），不使用 2px 微间距，`Global.typescale-contract.json` 没有新增登记。未新增颜色、圆角、字号、阴影、图标或动效。浅深色与断点目检在 Issue #1023。
- 顺带修复：`utils/projectOptionLabel.test.js` 的节点缓存用例改为手动替换 `Date.now` / `nodesApi.listNodes`（bun test 未实现 node:test 的 `t.mock`），并从真实时间之后开始计时，避免受其他用例留下的缓存影响。

F9 实现说明（2026-11-03）：设置 · 高级 · 技能与工具的技能库按 `skill_kind` 分"01 知识型""02 可执行"两个区块（`frontend/src/pages/SkillLibraryPanel.jsx` 的 `SkillLibrarySections`，纯函数 `pages/skills/skillSectionsModel.js`），导入在 `pages/skills/SkillLocalImportPanel.jsx`，接口 `api/skillLibrary.js` 的 `localImportCandidates` / `localImport` 对应 TD-8 B5 的 `GET|POST /api/pi/skill-library/local-import`。实现补定与偏离：

- **分区**：两个区块共用顶部的作用域、查找与"安装技能"（手动安装的来源可能带 runtime manifest，装好后按 `skill_kind` 自动落到对应区块）；每个区块各有自己的列表与详情，详情只在选中技能所在的区块里显示。没有 `skill_kind` 的旧数据按知识型显示（与后端"manifest 无效即知识型"一致）。现有 `SkillsRuntimePanel` 的运行记录与配置紧接在技能库下方，标"02 · EXECUTABLE · RUNTIME"，作为可执行区块的内置部分；没有把它嵌进技能库的 DOM，避免技能库的表单样式串到运行面板。
- **导入入口**：只在知识型区块头部，secondary"从本机导入"，在区块内展开（与记忆页导入同一写法，不用抽屉）；打开即扫描，"重新扫描"可再扫。候选逐条展示来源（Claude Code / Codex / Pi / 项目 · Claude Code）、名称、描述、`来源目录/目录名`、文件数与大小、状态 pill（未导入 muted / 有更新 warning / 已导入 success）、manifest 提示、丢弃清单（折叠）与秘密拦截清单（默认展开，error 色）。逐个"导入"/"导入更新"，没有批量；被拦、有问题（如名称无效、同名冲突）或已是最新的禁用并写明原因。导入只发"来源 + 目录名"（项目来源带 `project_id`），范围由后端按来源决定。结果行显示复制 / 丢弃数量与提示，随后刷新技能库并选中导入的技能。远程访问时后端 403，原文显示在导入区块里。
- **导入的技能**：列表来源显示"直接编写 · 从本机导入"，详情显示源目录与"KIND"事实。不提供"编辑内容 / 更新版本"：inline 的编辑会以只含 SKILL.md 的来源覆盖，丢掉导入的参考文件，所以改为提示"改源文件后到从本机导入里导入更新"。
- **主色**：技能库里唯一的主色实底仍是页面级"安装技能"；分区与导入的按钮全部 secondary（组件测试断言）。
- 样式追加在 `SkillLibraryPanel.css`（已在字阶合同内），只用一般档间距令牌，pill 按 5.5 配方用既有 `*-bg` / `*-glow`；`Global.typescale-contract.json` 没有新增登记，未新增颜色、圆角、字号、阴影、图标或动效（图标 `FolderInput` 属 lucide）。组件测试：`pages/skills/SkillSections.test.jsx`（静态渲染：分区、候选状态与禁用规则）与 `pages/skills/SkillLocalImport.interaction.test.jsx`（happy-dom 挂载真实 `SkillLocalImportPanel` / `SkillLibraryPanel`，只在 fetch 层用构造数据替换后端：打开即扫描、逐个导入的请求体、导入后重新扫描与刷新技能库并选中、导入失败与 403 的提示、被拦候选点击不发请求）。为此新增 devDependency `@happy-dom/global-registrator`，只在该测试文件内注册并在结束时注销。浅深色与断点目检在 Issue #1023。

F11 实现说明（2026-11-03）：设置 · 高级 · 处理记录在 Activity 时间线下方新增"分拣调试"块（`frontend/src/pages/triage-debug/`：`TriageDebugPanel.jsx` 列表 / 详情与状态、`TriageAnnotationForm.jsx` 标注表单、`triageDebugModel.js` 纯函数与表单校验），接口在 `frontend/src/api/inbox.js`。实现补定与偏离：

- **后端入口**（补 TD-1 11.3，`backend-ts/src/http/pi/piInboxTriageDebugApi.ts`，挂在 `registerPiInboxRoutes` 下）：`GET /api/pi/inbox/triage-runs`（跨会话、新到旧，`chat_id` / `status` / `annotated=1|0` 筛选，`before` 游标分页）、`GET /api/pi/inbox/triage-runs/:id`（上下文快照、模型输出、校验说明、结论）、`PUT|DELETE /api/pi/inbox/triage-runs/:id/annotation`、`GET /api/pi/inbox/triage-annotations`（导出）。写操作对托管执行者 403，审计 `inbox.triage_annotated` / `inbox.triage_annotation_removed`，备注只记长度。
- **标注集**：新表 `inbox_triage_annotations`（迁移 `105_inbox_triage_annotations`），每个 run 至多一条，再标即覆盖；记期望结论、项目、备注、标注时玄武的判断（该 run 结论里最强的一个，TD-1 10.3 口径）与覆盖的消息。TD-1 10.2 的标注集原是数据目录里的 `labels.jsonl`；线上标注存库，"导出标注集"下载与 `labels.jsonl` 同形的 `xuanwu-triage-labels-<日期>.jsonl`（`segment_id = run-<id>`，`event_ids` 为插件给的事件 id），可直接交给回放 `report`。段按分拣 run 切，不按回放的"静默 10 分钟"切。
- **按会话、按 run**：会话用筛选 select（数据来自消息页同一接口），不另做会话列表；左列为 run 列表（spec 5.4），右侧详情：Fact Strip（状态、触发、模型、token 入 / 出、上下文 / 预算、时间）→ 01 输入（快照里的消息，段内 `SEGMENT` 与上文 `CONTEXT` 分开标；被裁剪时写明）→ 02 输出（结论 pill + 理由，模型原始输出与未通过校验的原始输出折叠）→ 03 校验（通过 / 无效 / 预分类跳过 / 失败 + 引擎校验说明）→ 04 标注。快照只存每条消息前 200 字，详情里显示的就是这段摘要。760px 以下单列。
- **表单校验**（前后端同一套规则）：期望结论必填，只能是六种之一（`needs_review` / `superseded` 是系统结论，不作标准答案）；与玄武的判断相同时拒绝（选项里禁用该项）；例外是玄武判为 `triage_issue` 时仍可选 `triage_issue` 只纠正项目（TD-1 10.3 的"项目归属错误"），此时项目必须不同于玄武给该结论选的项目（run 摘要的 `predicted_projects`，未归属为空串，选任何项目都算纠正），标注摘要显示"项目归属错了"；`triage_issue` 必须选已存在的项目，其他结论不带项目（切换结论时自动清空）；备注 ≤ 200 字，提供 self_handled / chitchat / notice / unrelated 建议。没有结论的 run（running / failed）不能标注。
- **主色**：本块全部 secondary（"判断错了""保存标注""撤销标注""导出标注集"），组件测试断言没有主色实底。
- **切换与乱序**：换选中的 run 时立即清空旧详情，新详情到达前不渲染标注 / 撤销操作；只采用与当前选择一致的详情响应；列表请求按序号只采用最后一次发出的（筛选、刷新、翻页的响应乱序到达时不覆盖）。
- run 状态点：running 只着 info 色、**不脉冲**（偏离 spec 5.5 的运行中脉冲）：分拣中的 run 很短，且不为此在 `Global.styles.test.js` 新增循环动画白名单。
- 样式 `TriageDebug.css` 纳入字阶合同，pill 内边距用 `--space-1`，没有 2px 微间距，`Global.typescale-contract.json` 只登记了文件；未新增颜色、圆角、字号、阴影、图标或动效（图标 `Bug`、`Flag` 属 lucide）。项目选项沿用 `projectOptionLabel`，已登记进它的合同测试。组件测试：`triage-debug/triageDebugModel.test.js`（校验规则、视图）与 `triage-debug/TriageDebug.interaction.test.jsx`（happy-dom 挂载真实面板，只在 fetch 层用构造数据替换后端：详情渲染、非法输入不发请求、合法标注的请求体、撤销、服务端拒绝留在表单内、状态筛选）。浅深色与断点目检在 Issue #1023。

## 11. 待决

- [x] 主导航新增项的名称（2026-10-31 定）："消息"，路由 `messages`；以后可调整。
- [ ] 消息页是否需要跨会话的"全部消息"时间线视图：第一版不做。

## 12. 2026-11-05 调整：「助理」一级页面

用户反馈记忆、导入、分拣排查分散在 设置 · 高级 的折叠节里，"都混在一起，没法用"。参照朱雀把个人助理相关的配置拆成主导航一级页面 **助理**（路由 `assistant`，编号 06，统计 / 自动化顺延为 07 / 08），左侧目录、右侧分区，版式复用设置页样式，不新增令牌或组件：

| 分区 | `section` | 内容 | 原位置 |
| --- | --- | --- | --- |
| 记忆 | `memory` | `PiMemoryPanel`（"导入"按钮跳到导入分区，不再内嵌） | 设置 · 高级 · 记忆 |
| 导入记忆 | `import` | `MemoryImportPanel`：按"偏好与经验 / 历史任务"、项目、关键词筛选；长正文折叠；逐条或勾选后批量收进 / 忽略（只处理勾选的，没有不经筛选的全部导入） | 记忆页内嵌 |
| 分拣排查 | `triage` | `TriageDebugPanel` | 设置 · 高级 · 处理记录 |
| Soul | `soul` | `SoulSettingsPanel` | 设置 · AI 连接 |
| 放权规则 | `autonomy` | `AutonomyRulesPanel` | 设置 · 高级 · 安全与权限 |

旧深链（`settings?section=memory|advanced:memory`、`#/pi-memory`）由路由层改落到助理对应分区；处理记录（活动时间线）仍留在 设置 · 高级。

同日新增 **设置 · 通用 · 时区**：用户时区（`pi.user_schedule.timezone`，经 `/api/i18n` 的 `time_zone` 读写）是分拣、提醒、简报、作息、放权日上限和页面显示的唯一本地时间口径；没选过时跟随服务器时区并在卡片上明示，不再写死 `Asia/Shanghai`。前端所有时间格式化经 `utils/appTime.js` 使用该时区，不用浏览器所在时区。
