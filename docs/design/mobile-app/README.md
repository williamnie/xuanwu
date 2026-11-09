# 玄武 App 设计稿

ADR-XW-0099（`docs/architecture/xuanwu/0099-mobile-app-conversation-first.md`）的界面原型。实现手机 App 前先读 ADR，再读本目录。

在线画布（可评论，需要登录 claude.ai）：https://claude.ai/artifact/1Hyh4Wwb41rUsFQhFj2TnN 。**以本目录为准**；画布改了之后要重新导出到这里。

## 目录

| 路径 | 内容 |
| --- | --- |
| `index.html` | 总览：16 屏并排，`?theme=day` 切浅色 |
| `screens/*.html` | 每屏一个独立页面（390×844），浏览器直接打开；`?theme=day` / `?theme=night` |
| `png/*-night.png`、`png/*-day.png` | 每屏两套主题的 2x 截图，可直接附给 coding agent（`codex -i png/01-conversation-night.png`） |
| `png/00-visual-language.png` | 视觉语言板 |
| `tokens.json` | App 令牌的唯一来源；`node scripts/mobile-tokens.mjs` 生成 `mobile-tokens.css` 与 `mobile/lib/design/tokens.g.dart` |
| `mobile-tokens.css` | 生成文件：颜色、字号、圆角、间距（变量以 `--m-` 开头） |

## 屏幕清单

| 屏 | 文件 | 说明 | ADR |
| --- | --- | --- | --- |
| 01 | `01-conversation` | 打开就是对话：玄武先汇报，下面是要你定卡和在跑卡 | 2.1、2.2 |
| 02 | `02-queue` | 「等你」逐张模式：一次一张，左滑不用、右滑同意 | 2.1 |
| 03 | `03-revise` | 改一下：说一句，卡片原地更新，标「已按你说的改」 | 2.4 |
| 04 | `04-dispatch` | 派任务：一句话 → 追问一个选项 → 计划卡 | 2.2 |
| 05 | `05-running-delivered` | 在跑卡、交付卡；接受后可让 codex 合并部署；「进去看 codex 在干嘛」进 15 | 2.2、9.2 |
| 06 | `06-trust` | 不带正文的推送、事后汇报可撤销、放权建议卡、用说的改作息 | 2.5、2.6 |
| 07 | `07-pair` | 第一次打开：扫码连上 hub（默认浅色展示） | 4 |
| 08 | `08-voice` | 按住说话：实时转写、松开发送、上滑取消 | 4 |
| 09 | `09-why` | 展开依据的底部面板：原消息、参考了什么、玄武认识的 TA | 2.2 |
| 10 | `10-stuck` | 卡住了：在跑卡变成要你定，带后果的选项；「直接跟 codex 说」进 15 | 2.2、2.8 |
| 11 | `11-ask` | 问玄武找旧消息，引用原话，人物名片 | 2.3 |
| 12 | `12-ignored` | 忽略了哪些：按通知 / 闲聊 / 已回过分类核对 | 2.3 |
| 13 | `13-me` | 我：连着哪台、玄武学会的规则（可收回）、断开 | 2.7 |
| 14 | `14-clear` | 都处理完了（默认浅色展示） | 2.1 |
| 15 | `15-run` | run 视图：codex 的时间线、停止、运行中发话先选「等做完 / 打断」 | 2.8 |
| 16 | `16-run-talk` | 直接跟 codex 说：打断后交给它，玄武旁听并记下约定 | 2.8 |
| 17 | `17-approval` | agent 要授权：任何页面主动弹出底部面板，仅这一次允许 / 拒绝 / 进去看看 / 稍后再说 | 2.10 |

## 实现时要守的规则

- 颜色只有一种动作色：萤火绿（`--m-accent`）只用于玄武的光点和主按钮。跟 code agent 说话一律用水蓝（`--m-run`），与跟玄武说话区分。
- 按钮、输入框、分段控件都是胶囊形；最小点击区域 44px，主按钮 52px。
- 玄武说的话不加气泡，用户的话是右侧气泡。
- 文案里的助手叫「玄武」，不叫 Pi。
- 截图里的人名、项目、数字都是示意数据，不是接口合同；卡片字段以 ADR 第 3 节 `app.card.v1` 为准。

## 等你队列：滑动交互

仅「等你」逐张模式启用 `SwipeCard`。卡片跟随横向位移，以底部为轴旋转，最大 ±12°；
达到卡宽 35% 或同向速度 800 逻辑像素/秒可触发。右侧使用主动作原文（如「发送」），
左侧使用 reject 动作原文（如「不回」，空文案才回退「不用」），印章与卡片描边随位移渐显；分别复用 `good` / `bad` 与 `s1`，不用萤火绿作装饰。
没有对应动作的方向只移动原位移的 18%，不出现印章，不触发。按钮点击与纵向滚动保留。

未达阈值以弹簧回到原位；参数为质量 1、刚度 260、阻尼 24。确认后以 220ms、
`cubic-bezier(0.4, 0, 1, 1)` 飞出，再提交决定；请求失败会复位。成功后等待 SSE，6 秒仍未移除则复位并解锁，避免断流时出现空白队列。左滑拒绝先回弹再收集原因，
因为取消弹窗或转入拒绝意见输入时卡片仍需可见；权限拒绝不问原因。
提交期间锁定手势与卡片按钮，页面忙碌时也禁用拖动。

后续卡片以 260ms、`cubic-bezier(0.2, 0, 0, 1)` 从 96% 放大至原尺寸，并上浮一个 `gap`；
本实现不预渲染下一张叠层，避免重复可交互的卡片。系统减少动态效果开启时不平移、旋转或缩放，
只用 120ms 淡出，失败后恢复。所有时长、曲线和弹簧/手势参数由 `tokens.json` 的
`motion` / `swipe` 生成 CSS 与 Dart，静态设计稿 02 的主卡片布局不变，底部提示按实际动作显示。

## 全部：最新未读简报

App 只展示最近一份简报：使用 `XwCard`、`s1` 底和 card 圆角，头部为「早报/晚报/简报 · HH:mm」（手机本地时间）。
正文复用 `XwMarkdown` 与 body 字阶，默认裁切约四行高度，点「展开全文/收起」切换；展开时由简报卡统一控制全文，
不再嵌套 Markdown 的长文展开按钮。底部「已读」复用 `XwButton.ghost` 次要按钮，展开开关使用 `tx2`，不以 run 强调。
点击已读经 App 配对接口确认成功后消失，SSE 同步其它 App；已读简报及旧简报留在 Web 查看，不在 App 收成一行。

与设计稿 01 的差异：简报由无气泡纯文字改为专用卡，卡片语言复用 20-A 的圆角、内边距与次要按钮，
新增本地展开/已读行为但没有新颜色、字阶、圆角或动效。四行是随系统字体缩放的预览高度，Markdown 标题/段落可占多行。
夜/晨基线为 `24-brief-{folded,expanded}-{day,night}`。

## 全部：最近交付摘要

仅在「全部」中将 `subject_ref.type = handoff` 且 `kind = delivered` 的卡片合并为
「最近交付 N 件 ›」。摘要的位置取最新一张交付的时间；点按原地展开/收起，展开后按新到旧显示，
复用完整卡片与 run 入口。`agent_session` 使用下述独立摘要组，通知直达与「等你」不折叠。
使用既有 `s1`、`tx`、`tx2`、card 圆角和 Material 线条图标，不新增动效。
夜/晨截图基线为 `19-deliveries-{folded,expanded}-{day,night}`。

## 我：推送自检

通知区域增加「发一条测试通知」，连接后可用，发送期间禁用重复点击。
未配置发送器（`NOT_CONFIGURED`）提示先在电脑上配置服务账号，认证失败（`AUTH_ERROR`）提示检查现有服务账号，
另显示服务不可用、设备未注册等人话结果；FCM 返回成功显示「已发送」，
手机实际收到消息后才显示「这台手机已收到测试通知」。页面可纵向滚动，容纳诊断结果和较小屏幕。

## 会话完成卡：选用方案 A

`screens/20-session-completion.html?variant=a&theme=day` 可切换 `variant=a|b`、`theme=day|night`。
截图为 `png/20-session-completion-{a,b}-{day,night}.png`（390×844，2x）。

- A：结论卡。会话标题放在主层级，正常「跑完了」和「在问你」各有明确状态，后者显示实际问题并计入「等你」。
- B：会话合并行。问题优先显示，同一会话多轮合并为一张，最新结论置前，用紧凑时间线说明前两轮进展。

两案都展示项目、分支、机器、距今时间；标题取首条/最近一条用户 prompt，摘要为最后一段结论去除 Markdown 后的一句话。
主按钮「看会话」使用 coding agent 的 `run` / `onRun`；次按钮「先不看」。可复制电脑上的继续命令。
已实现 A：正常摘要用纯文本，提问摘要用 `s2` 灰底引用块；状态胶囊复用 `XwStatusPill`，不显示状态点，
时间与来源使用 cap 字阶，主按钮复用 `XwButton.run`，复制命令后显示轻提示。按钮沿用现有组件的 16px 字阶，
与 HTML 稿的 14px 按钮字阶略有差异；其余颜色、圆角和尺寸均复用令牌。
「等你」里此类卡只支持左滑「先不看」，不显示右滑提示。正常/提问状态和夜/晨主题均有 golden，
`18-session-card-*` 与 `20-session-question[-queue]-*`。B 保留为未采用的设计参考；示例命令与数据均为虚构。

### 全部：code agent 完成摘要（第一期）

在「全部」中，非 `decide` 的 `agent_session` 卡改为默认折叠的「code agent 跑完 N 个会话」，
位置取组内最新一条；`decide` 仍使用方案 A 大卡，通知直达和「等你」逐张模式也保留原卡。
展开后按新到旧显示「项目 · 标题 · 相对时间」紧凑单行；项目取来源第一段，缺来源时退回标签，
使用自然宽度且最多占行内宽度的 1/4，标题占剩余空间，两者溢出省略；整行进入会话，不标已读。
组头右侧提供水蓝「全部已读」，折叠时也可清空整组；标题区域与展开箭头负责展开/收起，各触区不重叠且至少 44px。
批量操作复用各卡已读决定、版本核对和错误提示；单张失败继续处理其余卡。

与设计稿 20-A 的取舍：普通完成会话不再展示大卡正文、单卡按钮和复制命令，保留在会话页/通知直达卡中；
这是跨会话的本地摘要，不采用方案 B 的同会话轮次时间线，也不改变 hub 投影或推送。
复用 `s1/tx/tx2/tx3/run`、card 圆角、sub/cap 字阶、44px 最小触区与 Material 线条图标，无新令牌或动效。
夜/晨基线为 `23-session-digest-{folded,expanded}-{day,night}`；`18-session-card-*` 保留通知直达大卡覆盖。

## Markdown 正文

会话页的双方文字、run 中 agent 的回复、玄武的信息流消息和非命令卡片正文统一使用 `XwMarkdown`。
会话完成卡的结论摘要保持纯文本。正文沿用 say/body 字阶，标题依次映射 title、hQueue、h、body、sub、cap；
代码使用 mono/sub、s2 底和 tool 圆角，引用使用 s2、inner 圆角，表格边线使用 s3。链接复用水蓝 `XwLink`，
在外部浏览器打开 HTTP(S) 地址；图片不加载，只显示 alt。代码块可以横向滚动，长按复制整块并给轻提示。
单条超过 4000 字符时先展示前 1200 字符，点击「展开全文」后解析全文；会话历史用懒加载列表，从最新一轮进入。
这是正文排版的补充，既有卡片与页面结构不变，无新令牌或动效；夜/晨基线为 `21-markdown-*`。

## 会话续聊（P2）

会话页底部复用设计 16 的 `XwComposer` 与设计 08 的端上语音交互，键盘、发送/麦克风和语音覆盖层均使用
`run/onRun`；不可用时禁用输入并显示原因，复制继续命令保留为紧凑的 `s2/tool` 单行。没有新增视觉令牌。
桌面 Codex 开着原会话时可直接续聊；只有需要用户处理的问题才显示提示。

发送后先显示用户消息，状态复用 `XwStatusPill`：发送中/已送达/运行中/等电脑空闲用 run；待电脑授权用 wait，
完成用 done。失败和送达待确认使用 problem 卡，显示时间、原因和下一步操作；重新进入会话也展示未生成轮次的失败回执。后端轮次到达后原位合并，保持单条用户消息。
网络重试复用同一消息编号；已经明确失败的消息可「重新编辑」后作为新消息发送。草稿跨页面保留，配对变化时清空。
「在问你」卡增加水蓝「回复」文字入口，保留「看会话」「先不看」两项；回复入口直接聚焦会话输入框。
小屏、大字体和键盘出现时，输入区可滚动，时间线仍懒加载。golden 为 `22-session-{ready,queued,running,approval,failed,offline}-{day,night}`。

## App 品牌图标（B2 龟甲纹）

`brand/` 的五份 SVG 是用户选定的图形来源，几何、配色与光晕透明度不改。
`scripts/mobile-brand-assets.mjs` 将 path/rect/circle 等价转换为 Android VectorDrawable：前景/背景为 108dp，
单色层保留无光晕的 alpha；通知图标按原 viewBox 裁到 66×66 并缩放至 24dp。
前景光晕使用 `fillAlpha=0.07/0.16`，圆角描边保留。自适应资源在 `mipmap-anydpi-v26`，包含独立 `<monochrome>` 层。
实现参照 [Android 自适应图标文档](https://developer.android.com/develop/ui/views/launch/icon_design_adaptive)。

安装固定版本的光栅化工具到仓库外，然后从仓库根目录运行（不增加项目依赖）：

```bash
npm install --prefix /tmp/xuanwu-icon-tools --no-save --package-lock=false @resvg/resvg-js@2.6.2
XUANWU_RESVG_MODULE=/tmp/xuanwu-icon-tools/node_modules/@resvg/resvg-js node scripts/mobile-brand-assets.mjs
XUANWU_RESVG_MODULE=/tmp/xuanwu-icon-tools/node_modules/@resvg/resvg-js node scripts/mobile-brand-assets.mjs --check
```

脚本生成五档旧版 mipmap（48/72/96/144/192px），round 版本只施加平台圆形遮罩；
商店图标为 `brand/icon-store-512.png`，不预加圆角/阴影；Web favicon 原样复制 `icon-full.svg`，入口指向 `/favicon.svg`。
`brand/previews/` 提供 432px（108dp×4）的合成/前景/单色层，以及 96px（24dp×4）的通知图标；
`*-on-light` / `*-on-dark` 仅用于检查透明图层，原始透明图层仍保留。

Manifest 的 `default_notification_icon` 指向 `ic_stat_xuanwu`；通知颜色采用系统默认，不覆盖主题着色。
App 没有另发本地/前台系统通知，前台仍使用 SSE。普通 FCM 通知直接以「有 N 件等你」或自检文案作标题，
省略正文避免重复；会话推送沿用 agent · 项目标题，系统通知头的应用名保持「玄武」。

## 重新导出

画布改动后，用 Artifact 工具读回 `project/*.dc.html`，去掉设计工具的外壳（`support.js`、`<x-dc>`、`<helmet>`、数据脚本），把 `{{themeClass}}` 换成默认主题类，再用无头 Chrome 以 390×844、2x 截图：

```bash
google-chrome --headless=new --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=390,844 --virtual-time-budget=4000 \
  --screenshot=png/01-conversation-night.png "file://$PWD/screens/01-conversation.html?theme=night"
```
