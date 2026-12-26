# 玄武 App（mobile/）

手机上的玄武：和玄武的一条对话，外加三种卡片。产品与技术决定见 ADR-XW-0099
（`docs/architecture/xuanwu/0099-mobile-app-conversation-first.md`），界面见 `docs/design/mobile-app/`。

## 运行

```bash
export PATH="$HOME/development/flutter/bin:$PATH"   # 本机 Flutter SDK
cd mobile
flutter pub get
flutter run --dart-define=XUANWU_DEMO=true          # 演示模式：不配对、不连网络，使用一条流演示仓库
flutter run                                         # 连真实 hub：先扫码或粘贴 xuanwu://pair?... 配对串
flutter analyze && flutter test                     # 提交前必须通过
```

Android 本机工具链使用 `$HOME/Android/Sdk`（`flutter config --android-sdk "$HOME/Android/Sdk"`）。
首次构建会按 Flutter/插件的要求下载缺少的 NDK 与 platform；Java 使用 OpenJDK 21。
演示包通过 `flutter build apk --debug --dart-define=XUANWU_DEMO=true` 构建，输出
`build/app/outputs/flutter-apk/app-debug.apk`。真实连接包去掉 `--dart-define` 后重新构建。

在无真机环境可用 Android 33 Google APIs x86_64 模拟器及 KVM 验证。
首页的在跑卡可点开最近步骤，再点「看运行详情」进入 run。输入框有文字时显示发送，空时可按住麦克风说话。

## 一条流首页

普通包打开即进入一条流。已有配对和 FCM 卡片链接继续可用。「我」在右上角，推送会在首页聚焦待决卡、展开交付卡，或直接按通知里的会话 ID 打开详情（包括会话提问）；从运行、会话和设置可以系统返回。未配对时从扫码页返回未连接首页。首页上的授权排在停靠队列中，其他页面仍能收到授权面板。

演示时先点「改一下」，输入「只问订单号」，核对划掉的旧句后点「撤销」。再依次点「发到 支付值班群」、「为什么现在叫你」、「评论到 MR !219」和「仅本次允许」。点停靠区上方的拖拽条可收起卡片，点数量胶囊可选其他事项。点左上角玄武光点打开的「演示故障」提供一次性发送、送达、改稿、配对故障，以及持续到手动恢复的断线。模拟配对失效后点「重新连接演示」重开剧情。

真实连接通过 `FeedController` 和 `FeedRepository` 复用带卡片版本的决定、消息与快照接口。成功提交回复表明 hub 已受理并交给 outbox，外部渠道的送达结果需要到目标处核对。提交前在系统安全存储写入未决卡片 ID、版本和 hub 来源。遇到超时、网关或服务端结果不确定时，重新打开 App 也只允许查询，卡片已离开待办仍可在清单内核对。更换配对会清除这台手机上的未决标记。

点「问玄武」会带着卡片引用进入手机主对话。玄武结合该版本的卡片正文和依据回答，可以留在对话里继续追问；对话记录里这句发言标着引用的卡片，hub 记下引用和当时的卡片内容，去掉引用后追问「刚才那条」玄武仍能对上。「为什么现在叫你」只在卡内展开已有依据，不代玄武作答。草稿直接编辑和撤销复用 `request_changes`，页面以 hub 返回的新版本为准；低风险提案和会触发返工的 review 只在手机上暂存修改意见，必须再点「提交修改」或「打回返工」才向电脑提交。去掉引用后的发言进入全局对话。断线时原话及引用的卡片版本留在本次 App 会话中，恢复连接后按顺序提交，卡片已变化会留下提示。对话记录由 hub 保存。回执原文、卡内展开的依据、15 分钟后再看和本次排序只在内存中保留。「稍后」调用 hub 已有的一小时提醒。

回复的「我已处理」「不回 · 闲聊或分错了」「记成待办」直接提交对应的拒绝原因。双向划走简报、完成会话或可收起的交付后，底部可在约四秒内撤销。交付收起需要支持迁移 120 的 hub，通过 SSE 同步到其他 App，Web 的交付记录继续可见；新的交付修订会再次出现。

夜／晨截图覆盖首屏、改稿、发送失败、划走中和不用原因。基线使用 Linux x86_64、Flutter 3.47.9、Noto Sans CJK；复现历史会话截图的本地时间请设置 `TZ=America/Los_Angeles`。定向运行 `flutter test test/thread_screen_test.dart` 和 `flutter test --tags golden test/golden/thread_golden_test.dart`。

## 架构

```
lib/
  main.dart                 读取安全存储里的配对信息 → ProviderScope → XuanwuApp
  app/
    app.dart                MaterialApp.router；夜 / 晨主题跟随系统
    router.dart             go_router：/（对话）、/pair、/me、/run/:id；未配对时重定向到 /pair
    providers.dart          demoMode、配对状态 hubConnectionProvider、feedRepositoryProvider（演示 / 真实二选一）
  contract/
    app_contract.dart       合同 app.v1 的 Dart 模型（与后端一一对应，见下文「合同」）
  design/
    tokens.g.dart           生成文件：颜色 / 字阶 / 圆角 / 尺寸 / 间距
    theme.dart              XwTheme（ThemeExtension）、buildXwTheme、xwText（可变字体 wght 轴）
    widgets.dart            基础组件：XwOrb、XwButton、XwLink、XwStatusPill、XwCard、XwFilterBar、XwComposer
  data/
    hub_client.dart         HTTP + bearer、/api/app/meta 握手、SSE 订阅；HubUnauthorized / HubIncompatible
    sse.dart                text/event-stream 解码
    pairing.dart            配对串解析、PairingStore（flutter_secure_storage）
    feed_repository.dart    FeedRepository 接口；HubFeedRepository（/api/app/*）与 DemoFeedRepository
  state/
    feed_state.dart         FeedState、applyStreamEvent（纯函数）、FeedController（Riverpod Notifier）
  features/
    thread/                 ThreadScreen（一条流首页，设计 25）
    feed/                   ConversationScreen（设计稿 01/02/03）、CardView（三种卡片、选项、进度、依据面板）
    pairing/                PairPage（设计稿 07）
    run/                    RunPage（设计稿 15/16，M2）
    approval/               ApprovalGate + ApprovalSheet：agent 权限请求主动弹出（设计稿 17，ADR 2.10）
    session/                AgentSessionPage：桌面 claude / codex 会话查看与续聊（ADR 2.11）
    me/                     MePage（设计稿 13）
contract/
  app.v1.schema.json        生成文件：后端合同导出的 JSON Schema
  fixtures/                 前后端共用的样例；后端校验符合 schema，App 校验能无损往返
assets/fonts/               Plus Jakarta Sans、JetBrains Mono（OFL，许可证在同目录）
test/
  contract_fixtures_test    合同往返、枚举线上名
  feed_state_test           筛选、实时事件合并（卡片原地更新）
  data_test                 SSE 解码、配对串、hub 客户端握手与错误
  conversation_screen_test  对话页行为
  golden/                   截图测试（夜 / 晨），基线在 golden/goldens/
```

数据流：`HubClient` → `FeedRepository` → `FeedController`（状态）→ 页面。页面只读 `feedControllerProvider`，只调 `FeedController` 的方法；不在页面里直接发请求。

## 合同（不要手写两份）

后端 `backend-ts/src/app/appContract.ts` 是唯一定义。改字段时，同一个 PR 里：

1. 改 `appContract.ts`；
2. `cd backend-ts && bun run scripts/export-app-contract.ts` 重新导出 `contract/app.v1.schema.json`；
3. 更新 `contract/fixtures/`；
4. 改 `lib/contract/app_contract.dart`；
5. `bun test src/app` 与 `flutter test` 都通过。

破坏性变化升到 `app.v2`，hub 的 `/api/app/meta` 在过渡期同时声明两个版本。

#1061 经用户于 2026-11-14 明确批准例外，手机与后端同步升级，在现有 `app.v1` 中将
`event_daily_limit` 和 `event_min_gap_minutes` 改为可空，`null` 表示不限。该次升级的旧版手机设置解析不兼容。

`app.v1` 新增可跳过的 `brief` 信息流条目（`id`、`brief_id`、`kind`、`body`、`read_at`、`at`）。
Hub 只投影最新一份且未读的简报；已读后不回退历史未读简报，下一份生成后重新显示。
旧 App 的 `_knownItems` 捕获未知 type 的 `FormatException`，SSE 也跳过未知条目，因此仍可加载其它卡片与消息，
但不会显示新版 hub 的简报；新 App 连接旧 hub 时仍按普通消息显示旧简报，无专用已读入口。
不改合同版本、配对 scope 或推送载荷。`POST /api/app/briefs/:id/read` 复用 `markBriefRead`，保留首次时间、400/404 语义；
成功发布 `app.feed_changed`，SSE 移除已读简报。`FeedController` 管理防重入与错误提示，HTTP 确认后本地移除，失败保留。

简报卡头部显示类型和本地时间，正文默认约四行高度，可展开/收起；底部「已读」为次要按钮，点后卡片消失。
与设计稿 01 的差异是无气泡文字改为复用 20-A 卡片语言的专用卡；无新令牌，未采用已读一行样式。
夜/晨 golden 为 `24-brief-{folded,expanded}-*`，小屏、大字体和只保留最新简报由 widget 测试覆盖。

`app.v1` 新增待办列表 `app.todo_list.v1`（`GET /api/app/todos?days=14`，`POST /api/app/todos/:id/{complete,dismiss,reopen}`），
为可选的新接口，不改信息流条目；旧 hub 返回 404 时面板显示读取失败。`TodoApi` / `TodoController` 在 `state/todo_state.dart`，
面板在 `features/thread/todo_sheet.dart`，夹具 `contract/fixtures/todo_list.json`。

## 令牌（不要手改生成文件）

`docs/design/mobile-app/tokens.json` 是唯一来源，`node scripts/mobile-tokens.mjs` 同时生成
`docs/design/mobile-app/mobile-tokens.css` 与 `lib/design/tokens.g.dart`；`node --test scripts/mobile-tokens.test.mjs` 检查是否过期。
组件只通过 `context.xw`（颜色）和 `XwText` / `XwRadius` / `XwSize` / `XwSpace` 取值，不写色值和魔法数字。

## 截图测试

`test/golden/` 用本机字体渲染：Plus Jakarta Sans、JetBrains Mono 来自 `assets/fonts/`，中文用系统 Noto Sans CJK
（`XUANWU_CJK_FONT` 可指定路径，找不到时跳过）。基线是本工程自己的截图；视觉改动先对照 `docs/design/mobile-app/png/`，
确认无误后 `flutter test --update-goldens --tags golden` 更新基线，并在 PR 里附前后对比。

## hub 接口进度

| 接口 | 状态 |
| --- | --- |
| `GET /api/app/meta` | 已实现（`backend-ts/src/http/app/appApi.ts`） |
| `GET /api/app/feed`、`GET /api/app/events`、`POST /api/app/cards/:id/decision`、`POST /api/app/messages` | 已实现 |
| 设备配对令牌（桌面端出二维码、可单独吊销） | 已实现：`/api/auth/devices` |
| run 时间线与接管：`/api/app/runs/:id`、`events`、`interrupt`、`say` | M2 已实现；内部复用 canonical Run 控制服务 |
| FCM 设备登记与不带正文的推送 | M3 已实现，见下方配置与验收 |

## 分发

本地安装自用，暂不上 Google Play。applicationId 固定为 `dev.xuanwu.xuanwu_mobile`（ADR 6.1）。

## M1 配对与网络

桌面「设置 · 远程访问」下生成手机专用二维码。填写**手机可访问**的 hub origin（含端口），
不要填写电脑的 localhost。手机默认扫码，相机不可用时可粘贴同一配对串；`/api/app/meta`
握手成功后才保存到 Android Keystore / iOS 钥匙串。设备令牌仅允许 `/api/app/*`，数据库只存
SHA-256 hash，桌面列表不返回令牌，支持逐台吊销。已连接的设备最迟在 5 秒心跳检查后断流，
下一次请求 401 时清除配对并返回扫码页。

局域网 HTTP 直连；在外使用用户自己的 WireGuard，外网 HTTPS 证书以后由用户自行配置。
Dart HTTP 客户端仅向已配对的 origin 发请求，所有请求
（含 SSE）禁止重定向，防止 bearer 被带到其他地址。Android manifest 保持
`usesCleartextTraffic="false"`，未加入全局 network-security 明文白名单。
Flutter 官方说明：[平台网络策略只限制平台原生 socket，不限制 Dart 拥有的 socket](https://docs.flutter.dev/release/breaking-changes/network-policy-ios-android)。
因此这里的动态 origin 约束位于 `HubClient`；以后更换原生网络插件时必须重新实现等效约束。
HTTP 没有传输加密，只应在受信任局域网使用。

## M1 数据与动作

- feed 重用桌面 Inbox、Attention、Work、Handoff 与 briefs 读取层。回复、提醒、任务提案、待办、
  人工验收、执行进度和交付卡都回到同一数据源。任务创建后保留同一 ID，明确确认「开始」才入队；
  计划 → 开始确认 → 在跑 → 交付沿用同一张卡。
- 决定携带 `expected_updated_at`；过期/重复操作返回 409，手机不乐观删除卡片。
  处理走既有提案、Action Gate、人工验收与任务生命周期服务，记录审计；关联分拣结论写标注。
  「稍后」延后一小时，桌面 Inbox 同步隐藏。手机不提供 `approve_always`，尤其不能放开回复发送；
  唯一例外是玄武在中心机器上跑命令的 Gate 卡「以后都允许 <程序>」（ADR 2026-11-11 修订）。
- 「改一下」在主输入框附卡片引用，模型无工具，只可修改内容白名单字段；不能改变回复目标、授权或风险。
  回复始终要求再次确认。低风险动作只有现有自治规则明确允许时才自动继续。
- SSE 使用 EventBus 和有界输出流。连接/重连先获取完整快照，清除断线期间消失的卡片；
  后续接收 upsert/remove/status。用户消息交给现有玄武主管会话执行。
- 当前首屏包含全部待处理提案及最近 100 项活跃工作/交付、最新一份未读简报、100 条手机消息；历史翻页待后续迭代。
  run 详情与接管见下面 M2；FCM 属于 M3。

## 本机验收记录

M0：Android 33 Google APIs x86_64 模拟器，390×844 逻辑尺寸，演示 APK；首屏对照设计稿 01。
M1：非演示 APK 连接隔离 Bun hub，粘贴配对 → 回复发送进入既有 outbox → 创建 triage issue →
单独确认开始进入 todo；桌面读取同一结果。重启 APK 保留配对，设备吊销后自动回扫码页。
验收数据均为 `demo-im` 构造数据，没有向真实联系人发送消息。

配对、等你、改一下均有夜/晨 golden 基线；桌面二维码面板检查浅/深色和
390、680、760、980、1280px，并验证生成、隐藏、吊销。没有物理相机环境：扫码解码使用
mobile_scanner，扫码回调有 widget 测试，真实光学扫码留待真机验证。模型改写与主管路由使用注入模型测试，未调用线上模型。iOS 不在本次验收范围。
模拟器截图与日志在本机 `/tmp/xuanwu-mobile-m1/`，APK 在上述 build 路径；不提交含设备令牌的配对串。

与设计稿的差异：保留 Android 系统安全区；「我」暂用人像图标；输入框用发送箭头；
尚未增加日期分组。四个卡片动作分两行避免截断，次动作没有被隐藏；相机区域由实时预览替代静态扫码框。

验证：Flutter analyze、Flutter tests（含 golden）、后端 `bun test src/app src/http`、前端 build/lint
及样式检查通过。仓库已有全量 tsc 177 项错误，以及 scripts 的 macOS 原子升级夹具失败
（缺失插件构建源）；本次未增加这两类问题。


## M2 运行视图与派工

- 设备令牌仍仅允许 `/api/app/*`。run 必须出现在当前卡片或最近 24 小时的卡片 `run_ref` 中；
  任意其他 run 返回 404。没有 retry 接口。`GET /api/app/runs/:id` 返回 `app.run_timeline.v1`，
  `events` SSE 返回 upsert/state，断线后重读快照；设备吊销会断流并清除手机配对。
- agent 文本原样显示；命令有结果、耗时与搜索匹配行数，文件修改可展开 diff。
  数据来自既有 transcript 与持久化 provider 日志，保留最近 2000 条日志及最近 200 条 agent 消息；
  大日志通过现有 artifact 校验读取。normal 日志也保留有界的命令开始快照和文件修改，供运行视图使用。
- `say` 支持 `after_step` / `interrupt`。等待消息持久化，可在交付前撤回；turn 结束先保留终态事实，
  消费排队消息后再收口，续跑沿用 provider session。服务重启遇到发送结果不明时标为待确认，不自动重发。
  Codex 排队恢复复用当前 turn 的补采服务；其他 provider 的重连依赖其既有运行事件恢复能力。
- 非终态 Run 的空闲输入直接续跑，停止后出现选择卡。权限请求位于运行页顶部，只允许本轮批准或拒绝，
  续跑继承既有执行策略。已收口 Run 只读；底部「接着做」生成一张高风险计划，带上次 Run 和交付摘要，
  用户点开始后才派工。交付验收的「改一下」仍走 human review 同 Session 返工服务。
- 对玄武说「让 codex / claude 修……」时先生成计划；缺项目先追问。计划 facts 包含项目、工作、验收、provider。
  单独确认开始后复用 proposal / enqueue，计划、在跑和交付沿用卡片 ID。
  「接受，合并部署到 dev」会另建高风险计划，确认后交 coding agent 执行；不会自动部署或放宽规则。
- **旁听的 M2 最小实现**：用户发给 agent 的原话持久化；退出或回合结束后在卡片 facts 显示，玄武回一句可撤销的记录。
  只有以「记住：」「请记住：」「约定：」开头的明确要求才尝试走现有 memory Gate 写 `user_explicit` 项目约定；
  Gate 拒绝时只保留本次任务记录。撤销同时禁用长期记忆。未启用模型自动改写计划/验收标准，也不把 agent 输出推断为用户授权。

## 本地签名 release APK

密钥在仓库外，默认 `~/.xuanwu/android/signing.properties`；可用 `XUANWU_ANDROID_SIGNING` 指定其他绝对路径。
没有签名配置时 release 构建失败，不回落到 debug key。

首次生成（已有密钥请复用，更新 APK 必须保持相同签名）：

```bash
install -d -m 700 ~/.xuanwu/android
keytool -genkeypair -keystore ~/.xuanwu/android/xuanwu-release.jks \
  -alias xuanwu-local -keyalg RSA -keysize 3072 -validity 10000
chmod 600 ~/.xuanwu/android/xuanwu-release.jks
```

在该目录创建 `signing.properties`，权限设为 600；密码由 keytool 交互输入，勿写进仓库：

```properties
storeFile=/绝对路径/.xuanwu/android/xuanwu-release.jks
storePassword=你的密码
keyAlias=xuanwu-local
keyPassword=你的密码
```

构建与安装：

```bash
cd mobile
flutter build apk --release
apksigner verify --print-certs build/app/outputs/flutter-apk/app-release.apk
adb install -r build/app/outputs/flutter-apk/app-release.apk
```

本地构建使用 JDK 21 和 Android SDK（通过 `JAVA_HOME` / `ANDROID_HOME` 指定）。如模拟器曾装 debug 包，
签名不同，需要先 `adb uninstall dev.xuanwu.xuanwu_mobile` 再安装；这会清除旧配对。
妥善备份仓库外的密钥与密码，APK 本身不含签名私钥。

## M2 验收记录

Android 33 模拟器安装签名 release APK，连接 `/tmp/xuanwu-mobile-m2/` 的隔离 Bun hub 和临时 git 仓库。
真实 Codex app-server：手机确认计划开始 → 进入运行页 → 打断并改变要求 → 原 Session 继续；
另一次运行在手机选择「等这一步做完」，消息先排队，原 turn 结束后同 Session 新 turn 消费，补负数测试并通过 `node --test`。
手机点击验收「接受」后记录 human_review accept，并交给既有 Pi acceptance 流程；终态运行页已核对夜/晨显示。
计划生成模型仍用注入模型做自动测试，实际 smoke 计划预置；验收请求和 Handoff 由隔离夹具发出，测试结果来自真实 Codex。
未运行完整 Pi 最终验收模型，不把该隔离 smoke 视为自动验收完成。
没有向真实联系人发送消息，没有执行真实合并或部署。截图、日志和时间线在上述临时目录。

夜/晨 golden 增加 15-run、16-run-talk，配对文案同步 WireGuard 决策。
与静态设计稿的差异：发送时机用底部弹层，保留 Android 安全区；工具行采用现有 14px 字阶；
尚无耗时秒表和顶栏文件总计；终态输入框按 ADR 新增「接着做」。FCM、语音和 iOS 验收不在 M2。

本次验证：Flutter analyze 无问题，38 项测试通过；Bun app/http 744 项、provider/recovery/log 195 项通过。
仓库既有 TypeScript 检查仍有 177 项错误；scripts 测试 35 过、1 项 macOS 升级夹具失败；hygiene 仍报告既有前端 CSS 孤立文件。
签名 APK：`build/app/outputs/flutter-apk/app-release.apk`（SHA-256 `667171f0afebb893562c15d81a5d416666444f2848a77a0a37677730dd4cb268`）。

M2 显示收尾：剥离 shell 包装和 RUNNER_OUTCOME 展示标记（保留原日志），未知/零耗时不显示；
终态隐藏停止按钮，发送弹层使用 scrim 令牌。新增终态夜/晨 golden；Flutter 40 项、相关后端 13 项测试通过。

## M3-A 推送

Android 构建从 `XUANWU_GOOGLE_SERVICES`（默认 `~/.xuanwu/android/google-services.json`）直接读取 Firebase Android 配置，
不复制到源代码目录。只使用 Firebase Core / Messaging，无 Analytics / Crashlytics。hub 设置
`XUANWU_FCM_SERVICE_ACCOUNT_FILE=/绝对路径/fcm-service-account.json` 后启用 HTTP v1 推送；私钥只在换取 OAuth token 时读取，
不会写日志或复制。不要将上述配置或密钥提交到 Git。Google 配置与服务账号必须属于同一个 Firebase 项目。

- `/api/app/push-token` 的 `{token: string | null}` 只接受当前设备 bearer；null 注销。设备吊销同时清除 token。
  FCM 明确返回 UNREGISTERED / INVALID_ARGUMENT 时清理对应 token；OAuth 缓存提前一分钟刷新。
- `/api/app/presence` 的 `{online: boolean}`、SSE 与 30 秒前台心跳维护 90 秒在线租约。
  App 切后台关闭订阅并发离线心跳；异常杀进程最迟 90 秒过期。在线时不推系统通知，并抑制同事项的 IM 通知与待决汇总。
- 每张新 `decide`（包括从 running 转回 decide）触发；同一 decide 的正文更新不重复触发。
  首张立即推，60 秒内新增的同会话卡在窗口末合并，Android 使用同一 tag 替换通知。
  未处理的静默期卡持久化等待；群聊源事件 `hints.mentions_self=true` 绕过作息，但不绕过合并或前台抑制。
  每 5 秒补查一次投影，事件到达时即时查；普通事后汇报不推。不使用飞书 daily_limit。
- 普通 notification 仅以「有 N 件等你」作标题，不重复正文；推送自检以「这是一条测试通知」作标题。应用名由系统通知头显示，data 只有 card_id 和 count；会话 collapse/tag 为摘要值。
  `agent_session` 是用户选定的唯一内容例外：title 为 agent · 项目（无项目只 agent），body 为用户 prompt 脱敏首行
  （约 40 字）加「— 跑完了 / — 在问你」。不传回复、完整路径、分支或机器名，同组替换通知取最新标题。
  审计在 `app_push_audit`，仅卡片 id、设备 id、结果码及时间；网络结果不明不自动重发。
  明确暂时不可用/授权错误隔一分钟重试；多设备成功记录防止重复发送。
- 初次申请通知权限，被拒后在「我 → 开启通知」重试或打开系统设置。点通知定位到该卡；卡已处理时显示说明及全部对话。
  前台仅 SSE。断开时注销 hub token 和 FCM token；离线无法完成注销时仍应在桌面吊销设备。

Firebase Messaging 固定在 16.x 的 FCM token API 系列；17.x 改为 FID 注册接口，不在此合同中混用。

M3-A 验收：Android 33 Google APIs 模拟器，签名 release，隔离 hub 3198。
后台实际收到 FCM「有 1 件等你」，杀掉后台进程后点通知冷启动直达该卡；通知权限由系统弹窗授予。
截图与不含 token 的审计在 `/tmp/xuanwu-mobile-m3/`。载荷字段白名单与 JWT 签名/缓存由独立测试验证。
「我」增加推送权限说明和开启入口（设计稿 13 的连接信息下方，夜/晨 golden）；没有添加规则编辑或其它设置页。
后台再次收到「有 2 件等你」并直接定位新卡；随后吊销设备再造卡，token 已清空，发送审计保持两条，无新通知。
验证：Flutter analyze、44 项 Flutter 测试（含夜/晨 golden）、834 项后端 app/http/contact/notifications 测试通过；
补充推送持久化收件人去重后 37 项 app/app-http 测试复验通过。令牌测试通过，tsc 仍为既有 177 项错误。

## M3 推送诊断与 Mac mini 部署

hub 的变量是 `XUANWU_FCM_SERVICE_ACCOUNT_FILE`，**不是** App 构建变量 `XUANWU_GOOGLE_SERVICES`。
在 Mac mini 上将服务账号文件通过受信任方式放到仓库外（例如 `~/.xuanwu/fcm-service-account.json`），
目录权限 `chmod 700 ~/.xuanwu`，文件权限 `chmod 600 ~/.xuanwu/fcm-service-account.json`。
在启动 hub 的 shell / launchd 服务环境中设置 `XUANWU_FCM_SERVICE_ACCOUNT_FILE` 为该文件的**绝对路径**，再重启 hub。
不把服务账号放进 App 或 Android 工程。Android 构建机独立保留 `google-services.json`，通过 `XUANWU_GOOGLE_SERVICES` 指定。

缺失/无效密钥、OAuth 失败及 FCM 401/403 使用从 30 秒开始、上限 30 分钟的指数退避；
配置文件元数据变化、发送成功或进程重启会复位退避，不会每 5 秒重复请求 OAuth。
现有 `/api/health` 的 `app_push` 及 `/api/system/app-push` 提供状态、最近失败和下一次重试时间；
手机经 `/api/app/push-health` 读取同一状态，在「我」中显示。尚未发送过时为待验证，不能视为已验证可送达。
这些接口不返回配置路径、密钥、token、载荷或 Google 的原始错误响应。

## M3-B 按住说话（2026-11-28 已移除）

App 内的按住说话依赖 Android 端上识别（`createOnDeviceSpeechRecognizer`），没有 Google 语音服务的机型
（如测试机 OPPO PKC110）上始终不可用。用户决定移除：输入框右侧固定为发送，语音输入交给系统输入法的语音键
（录音由用户自选的输入法处理，App 本身不录音、不申请 RECORD_AUDIO）。已删除 `speech_to_text` 依赖、
`OnDeviceSpeech.kt`、`VoiceComposer` / `VoiceOverlay` 和设计稿 08。以后若要恢复，优先考虑把录音发到用户自己
电脑上的 hub 转写，而不是在 App 内置识别。

M3 最终验证：Flutter analyze 无问题、55 项 Flutter 测试（含夜/晨 golden）通过；后端 app/http/contact/notifications
835 项通过，新增诊断接口与鉴权退避的 7 项定向复验通过；令牌测试通过，tsc 保持既有 177 项错误。
最终同密钥签名 APK SHA-256：`9d560e9ff73e25fc494c928d65d288438b888153d69f4c53743a8b9d4a74d9a3`。
本机保留 `/tmp/xuanwu-mobile-m3/m3-a-release.apk` 与 `m3-b-release.apk`，当前构建产物位于
`mobile/build/app/outputs/flutter-apk/app-release.apk`。

## agent 授权弹窗（ADR 2.10）

运行中 run 的未决权限请求（codex / claude 等）由 hub 投影成 `approval:<id>` 卡：进对话流、计入「等你」、按 `run:<id>` 合并推送，
run 视图顶部仍是同一张卡。`ApprovalGate` 包在 `MaterialApp.router` 的 builder 上，App 在前台时每来一张新卡就在当前页面弹出
`ApprovalSheet`；正在看该 run 时不弹，关掉后同一张不再弹，被别处处理掉时面板自动收起。动作只有「仅这一次允许」（scope turn）
和「拒绝」（不问 Inbox 原因）；不提供 `approve_always`，不受放权规则影响。命令与路径来自已脱敏的 provider 载荷，推送不带内容。
run 已结束的遗留请求不出卡；run 视图的授权列表同样只在 run 活着时显示。

与设计稿 17 的差异：面板直接复用 `CardView`，标签行与标题间距沿用卡片的 12px；其余一致（夜/晨 golden `17-approval-*`）。

## 桌面会话提醒（ADR 2.11）

在终端里直接开的 claude / codex 会话跑完一轮、2 分钟内没人在电脑上接着说，对话流里出现会话卡；
卡片按设计稿 `20-session-completion.html?variant=a` 显示用户 prompt 标题、末段结论、状态与复制命令。
明确提问进入「等你」，右滑禁用，左滑「先不看」仅标已读。主导航使用可选 `primary_navigation`，保留原决策动作格式；
点「看会话」或推送进 `/session/:id` 只读页。只读页版式沿用 run 视图：按轮显示原文，底部给电脑继续命令，不放输入框。

新增 M3 验收条款：检查 `agent_session` 标题推送包含脱敏 prompt 与项目名、同组替换取最新标题，
且不包含 assistant 回复、cwd 全路径、分支或机器。普通提醒与自检保持原格式。载荷、超长截断、无项目回退与 token/路径脱敏
由自动测试验证；本次未向真实手机发送通知，FCM 实机验收仍需安装后确认。用户选择这项隐私折中是为了从通知里分辨会话。

在桌面 Web 打开「设置 → 项目 → 执行节点」，点主节点或目标节点（例如 Hermes）下的「安装 hooks」。首次引导的「怎么找你」也提供可选的主节点入口。hooks 装在运行玄武服务的系统用户目录里；机器需要可用的 Node.js。远程节点须在线并升级到支持安装的版本，hook 会沿用节点连接中心的地址。安装后重开会话，首次在 Codex 中信任新 hook。手机配对和通知时段在各自的设置中配置。

「全部」将纯完成的 `agent_session`（非 `decide`）收进默认折叠的「code agent 跑完 N 个会话」，放在最新那条的位置。
展开后按新到旧用紧凑单行展示来源、标题和相对时间，整行进会话；组头「全部已读」（折叠时也可点）逐张走原有已读决定。
批量期间防重复提交，单张失败继续处理其余卡并保留现有错误提示，卡片移除仍由 SSE 驱动。
「在问你」、通知直达和「等你」逐张模式保持大卡；「最近交付」仍独立处理 handoff。
与设计稿 20-A 的差异是普通完成会话不再逐张展示正文和按钮，使用既有令牌的水蓝摘要组；
夜/晨 golden 为 `23-session-digest-{folded,expanded}-*`，小屏及大字体另有 widget 覆盖。不改后端合同或推送。

也可以在开发机的仓库目录里用 CLI 安装（hub 地址按实际填）：

```bash
XUANWU_AUTH_TOKEN=<桌面令牌> node scripts/agent-hooks/install.mjs --hub http://192.168.50.243:3008
node scripts/agent-hooks/install.mjs --uninstall
```

已经开着的会话要重开才生效；codex 首次会要求在 TUI 里信任新 hook。上报令牌出现在桌面端「连接玄武手机 App」的设备列表里，可单独吊销。

## Markdown 与页面恢复

`lib/design/markdown.dart` 的 `XwMarkdown` 使用 [flutter_markdown_plus 1.0.12](https://pub.dev/packages/flutter_markdown_plus)：这是原
`flutter_markdown` 停止维护后的持续维护分支，支持 GFM 表格、任务列表、代码块，并可定制 builder。
直接依赖 `markdown` 指定 GFM 扩展，`url_launcher` 仅以 externalApplication 打开 HTTP(S) 链接。
样式全部映射 App 令牌，图片（包括 file/data URL）只显示 alt，长正文折叠，代码长按复制。
标题、列表、表格、代码、链接与长回复有 widget 测试及 day/night golden；不改变会话卡纯文本摘要。

下拉通知栏的 `inactive` 保持前台；只有 paused/hidden/detached 暂停连接并上报离线。
repository 只随配对连接重建，controller 单独监听前后台状态，Feed/Run/AgentSession 在刷新期间保留已有快照，
首次进入才显示 loading。presence 优先于 FCM 注册发送；后台离线宽限仍由 hub 原有 60 秒规则处理。
`test/lifecycle_test.dart` 验证通知栏不重载、后台恢复不清空及 repository 身份不变。

## 继续桌面会话（ADR 2.11 P2）

`AgentSessionPage` 根据可选 `continuation.can_reply` 启用水蓝 `XwComposer`，不支持或机器离线时显示 reason 并保留复制命令。
`SessionReplyController` 管理本次 App 运行内的草稿、乐观消息及重试编号；不保持后台会话订阅，也不额外落盘保存私密草稿。
换页保留草稿，断开或更换配对清空。`HubAgentSessionRepository.send` 只发送 text 与本地随机生成的 client_message_id。
网络失败点「重试发送」沿用原编号；已经收到后端失败结果时，「重新编辑」是新的消息意图。
前台轮询将 message_id 绑定到原生轮次，合并乐观消息、更新状态及 Markdown 回复；HTTP 响应丢失但轮询确认后也会清理对应草稿，迟到的 HTTP 错误不覆盖已确认状态。发送请求 30 秒未返回时保留草稿，可用同一消息编号重试。
提问卡「回复」使用 `/session/:id?reply=1` 聚焦输入。失败回执显示时间、原因和操作建议，即使在原生轮次创建前失败，重进 App 也能从 hub 恢复提示；仅已保留原文时提供「重新编辑」。

Hub 本机默认只允许服务用户 HOME 内的目录（含未登记项目）；可在 runner-settings.local.json 中设置
`{"runner":{"sessionContinuationRoots":["/Users/example/Documents"]}}` 收窄。根目录、HOME 外及符号链接逃逸均拒绝，节点仍执行管理员配置的 allowed roots。
Codex/Claude 忙碌时先登记消息，按 3 秒起、15 秒封顶退避检查，10 分钟仍未空闲则返回明确失败原因。

## 「我」里的设置（2026-11-11）

- `MeSettingsSection`（`lib/features/me/me_settings.dart`）：「玄武主动找你」五行分段胶囊（开关、等多久、每天最多、最小间隔、午间），
  当前值不在选项里（电脑上改过）时追加一个显示当前值的分段；「以后都允许的命令」列表，每行「收回」。
  状态在 `lib/state/settings_state.dart`（`AppSettingsApi` 可在测试替换），经 `HubClient` 调 `/api/app/settings*`；
  提交中禁用，失败保留原值并显示「没改成：原因」。演示模式不显示。复用主题选择的分段样式和 `XwCard`，无新令牌。
  每天最多和最小间隔增加「不限」，默认选中，数字选项和电脑上设置的自定义值继续可选。
  golden `13-me-settings-{day,night}`；与设计稿 13 的差异：设计稿没有这两块，按 ADR 2026-11-11 修订新增。

会话绑定项目建议卡已从 App 合同移除（#1058）。旧 hub 发来的该卡片在分页和 SSE 中按未知类型跳过；
兼容性负例放在 `test/fixtures/legacy_binding_card.json`，不再作为当前合同样例。放权建议卡的行为不变。

#1058 验证记录（`issue-1058-attempt-2`）：

- `flutter test test/retired_binding_card_test.dart`：改实现前 3 失败，改后 3 通过；覆盖导出合同、分页跳过和 SSE 跳过后继续收消息。
- `bun run scripts/export-app-contract.ts --check` 通过；`bun test src/app src/http/app`：146 通过、0 失败。
- `flutter analyze` 无问题；`flutter test`：248 通过、1 跳过、2 失败。
  失败为 `25-thread-swiping-{day,night}.png`：日间 390px、夜间 386px 差异。
  临时使用 HEAD 的未修改 Dart 合同实现复测这两项，仍出现相同差异；已恢复本次实现，未更新无关 golden。
- `bunx tsc --noEmit -p .` 有 180 项既有错误，本次修改的两个 TypeScript 文件无诊断。
  `bun test src/sourceSize.test.ts` 因 14 个未修改文件超限失败；本次两个 TypeScript 文件为 299 / 56 行。
- 零匹配检查仅命中已批准保留的历史迁移及对应测试中的旧 intent；其他生产代码无匹配。

## #1061 验证记录（issue-1061-attempt-2）

- 主动回合默认不限次数和间隔，旧默认 12 / 30 由迁移 127 一次性转为 null，自定义值保留。网页和手机均可切换不限与数字。
- 定向测试在实现前后分别为后端 6 失败 → 13 通过、网页 2 失败 → 12 通过、手机 2 失败 → 5 通过。补充浅深主题 320px 自定义值检查后手机定向共 7 通过。
- `cd backend-ts && bun test src/pi/brain src/pi/contact src/http/pi src/app --timeout 60000` 为 606 通过、0 失败。`bun test src/app src/http/app` 为 146 通过、0 失败。
- `cd frontend && bun test` 为 1007 通过、0 失败，`bun run lint`、`bun run build` 通过。隔离组件夹具检查浅深主题各 980 / 760 / 390px，均无横向溢出，760px 及以下单列。
- `cd mobile && flutter analyze` 无问题。`flutter test` 为 252 通过、1 跳过、2 失败，失败是既有的 `25-thread-swiping-{night,day}`，分别差异 424 / 426 像素。临时使用 HEAD 的原始合同、设置组件和样例复测同样失败，随后恢复本次实现。
- `13-me-settings-{day,night}` 截图基线已更新并通过，复用设计稿 13 的现有设置组件，增加两个「不限」选项。原静态稿没有主动设置区，结构沿用 2026-11-11 修订。
- `cd backend-ts && bun run scripts/export-app-contract.ts --check` 通过。`bunx tsc --noEmit -p .` 有 180 项既有错误，本次改动的 TypeScript 文件没有诊断。
- 本轮日志与网页截图位于 `/tmp/issue1061/`。

## Soul 提议确认卡（#1073）

动态里的 Soul 提议增加 `soul_change` 展示字段：修改理由、提议所基于的旧版本、新正文和逐行差异。
使用现有代码块的 mono/sub、s2 和 tool 圆角，以 `−` / `+` 区分删除／新增，原文按纯文本显示。
正文可滚动，动作区继续固定在卡底；「批准一次」沿用 approve，「拒绝」展开既有原因选项后提交 reject。
后端仍核对原 revision；旧版本缺失时明确提示，不将当前 Soul 冒充旧版本。

用户已明确同意本次仅处理 Soul 卡；其他通用卡片正文与 Markdown 文档的历史差异不在本次改造范围。
与设计稿 25 的差异仅是 Soul 专用理由和代码对比区域，无新令牌；夜／晨基线为 `27-soul-{night,day}.png`。

## Codex Run 已结束轮次摘要（#1082）

已结束的 Core Codex 轮次复用 Run 页现有 Markdown 消息，显示「你说的、最后回复、跑了哪些命令、改了哪些文件」。
进行中仍用原来的总线通知与日志增量刷新，旧 Run 和 Claude 保留原展示。
`RunEntry.turn_summary` 保存原生会话入口元数据，`available=false` 时不显示入口；本次未增加原生会话读取。
SSE `run.state.entry_ids` 是可选的当前条目清单，用于移除已被摘要替代的过程消息，旧 hub 不传时保持原合并行为。
与设计稿 15 的差异仅是已结束轮次内容改为四项摘要；复用现有消息组件，无新令牌或操作。
新增夜/晨基线 `15-run-summary-{night,day}.png`；既有截图基线不改。

## Codex Run 按需完整过程（#1083）

摘要引用 `available=true` 时显示「看完整过程」。展开经 `RunRepository` 调用 App 的按轮详情接口，
`state/run_turn_detail_state.dart` 管理读取状态；只在展开时读取，保留本轮摘要。原生消息用 Markdown，命令与文件变更可展开完整内容。
节点离线、会话删除或旧节点不支持时显示机器名和原因，可「重试读取」。旧 hub 的 `available=false` 不显示入口。
与设计稿 15 的差异是摘要下增加次要文字入口与不可用说明，无新令牌；
`15-run-summary-{day,night}` 更新，新增 `15-run-detail-unavailable-{day,night}` golden。

## 从纠正学习规矩（#1095）

动态卡新增 `rule_suggestion` subject：展示规则原文、范围和可展开依据，按钮「记下这条规矩」/「不对」。
「不对」直接提交 reject，不收集无关的 Inbox 原因；其余状态、防重复与离线处理复用现有链路。
合同、共享 fixture 与 Dart 同步；旧 App 跳过未知卡片，需升级才显示。
复用现行动态卡，未增加颜色、字阶、圆角或动效；与设计 06 的差异是使用设计 26 的动态 Tab。
日夜 golden 为 `28-rule-{dark,light}.png`，320px 原文、依据、按钮及拒绝提交由 widget 测试覆盖。

## 候选技能卡（ADR-XW-0101）

动态卡新增 `skill_candidate` subject：玄武从你反复的处理里总结出的做法，不是等你办的事。
状态胶囊用 `xuanwu` 色调「玄武想学 · 新技能 / 修订技能」（与「已按你说的改」同一用法），正文先说明「不是要你办的事」，
技能内容放在 `s2` / inner 底的「玄武想学会的做法」区（`SkillCandidateView`），下方一行说明三个按钮的含义。
按钮只有「留下」(approve)、「改一下」(request_changes，说一句原地改)、「删除」(reject，不收集 Inbox 原因)、「稍后」；
不再出现「我已处理 / 不用做 / 记成待办」。Hub 不为这类卡推送「有 N 件等你」。
合同、共享样例 `contract/fixtures/skill_candidate_card.json` 与 Dart 同步；旧 App 把它当作未知 subject 跳过。
起因：2026-11-18 真机上用户把两张候选卡当成待办点了「我已处理」。复用 Soul 卡的区域语言，无新令牌；
夜/晨 golden 为 `29-skill-{dark,light}`，320px 按钮与删除提交由 widget 测试覆盖。

## 对话附件（2026-11-28，设计 31）

`ComposerAttachments`（`state/composer_attachments.dart`）由 `ThreadController` 持有：选中即经 `AttachmentRepository.upload`
（`POST /api/app/uploads`，multipart `file`）上传，发送时 `sayWithAttachments` 把 upload id 按顺序放进 `app.say.v1` 的 `attachments`。
数据源没有实现 `AttachmentRepository` 时「+」不出现。消息里的 `attachments` 用 `AttachmentImage` 带设备令牌读
`/api/app/uploads/:id/content`。选择器经 `attachmentPickersProvider`，测试替换。依赖 `image_picker`、`file_picker`。
测试：`thread_router_test`（传完才能发、失败重试、只发附件、超出 10 个）、`contract_fixtures_test`（`message_attachments.json`）、golden 31。

## 新玄武（backend-ts/src/core）

新玄武在自己的端口上提供 `/api/app/*` 里的一小部分：meta、feed、events、messages、presence、卡片决定，外加
`POST /api/app/cards/:id/shown`。其余接口返回 404。配对用它网页「设备」里的二维码或配对串。

- `intent: countdown` 是数完就动手的动作，只能取消。它固定在输入框上方（`CountdownStrip`），不进对话流，也不算待定。
  App 在前台并且真画出来了才报 `shown`，对方收到才开始数；剩几秒按对方的 `server_time` 算。
- `intent: confirm` 是要点了才做的动作，点不做不用写原因。
- 输入框里打 `@` 弹出能派活的代码 AI（`MentionMenu`，状态在 `state/mention.dart`），点一个写成 `@codex `，不会自己发出去。
  名单来自 `GET /api/app/agents`（`app.agent_list.v1`，夹具 `agent_list.json`），每次重新打 @ 都问一遍；问不到就不弹，所以连线上玄武时没有。
  改草稿时不弹。什么时候弹、选中变成什么，和网页、桌宠共用题面 `contract/fixtures/mention_cases.json`。
  设计稿里没有这一屏，样式沿用输入框和卡片的令牌，`@编号` 用水蓝。截图基线 `41-mention-{day,night}.png`。
- 想和正式 App 并排装：`ORG_GRADLE_PROJECT_xuanwuNext=1 flutter build apk --profile --target-platform android-arm64`。
  包名加 `.next`，名字是「玄武（新）」。Firebase 配置读 `~/.xuanwu/android/google-services-next.json`，没有这份也能编，只是收不到提醒。
- 锁屏提醒只有「有 N 件等你」或「玄武有话跟你说」，不带正文。后者的 `card_id` 是 `chat`，点开落到对话。
- 设计稿里没有倒计时这一条，样式沿用等待卡的令牌。截图基线是 `40-countdown-{day,night}.png`。
- 新玄武没有的功能回 404，入口就收起来，不报错：语音（`VoiceState.supported`）、事项和待办（`MatterListState.supported`）、「我」里的旧设置。
  代码都留着，hub 哪天有了这个接口，重开 App 入口就回来。考题在 `test/new_hub_test.dart`。
- 自己电脑上的会话跑完了，在主信息流占一行，App 开着时弹一次横幅（中心只给停下两分钟还没人接着说的）。
  会话里弹的批准（`intent: session_approval`）是要点同意的卡，不算会话提醒（`AppCard.isAgentSession` 为假）。
- 首页顶栏的「看板」按等你、在做、排队、待定、做完分组。做完收最近 20 件完成和最近 20 件取消，取消的单独标明。
  `GET /api/app/issues` 返回列表，`GET /api/app/issues/:id` 返回正文、结果、提交和版本。
  只有排队、退回待定、取消能在手机上做。点击时 `POST /api/app/issues/:id/move` 只带详情里的版本和去向，
  设备名只用来显示，倒数按配对 ID 认手机。暂停后放行要重新看满五秒，`POST /api/app/cards/:id/shown`
  带这一轮的 `expected_updated_at`（`app.card_shown.v1`）。旧版不带版本的回报只在第一轮有效。
  解除配对会撤销该设备的倒数。任务取消或退回待定后，之前的排队请求失效。
  远端没有确认停下时，看板会标明「未确认停下」。手机断线或超时也会留在详情页提醒核对。
  老玄武和没接看板插件的玄武返回 404 时隐藏入口。设计稿没有单独的看板页，沿用现有卡片与按钮，夜／晨基线为 `42-board-*` 和 `42-issue-*`。
