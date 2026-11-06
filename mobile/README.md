# 玄武 App（mobile/）

手机上的玄武：和玄武的一条对话，外加三种卡片。产品与技术决定见 ADR-XW-0099
（`docs/architecture/xuanwu/0099-mobile-app-conversation-first.md`），界面见 `docs/design/mobile-app/`。

## 运行

```bash
export PATH="$HOME/development/flutter/bin:$PATH"   # 本机 Flutter SDK
cd mobile
flutter pub get
flutter run --dart-define=XUANWU_DEMO=true          # 演示模式：不配对、不连网络，数据来自 contract/fixtures
flutter run                                         # 连真实 hub：先扫码或粘贴 xuanwu://pair?... 配对串
flutter analyze && flutter test                     # 提交前必须通过
```

Android 本机工具链使用 `$HOME/Android/Sdk`（`flutter config --android-sdk "$HOME/Android/Sdk"`）。
首次构建会按 Flutter/插件的要求下载缺少的 NDK 与 platform；Java 使用 OpenJDK 21。
演示包通过 `flutter build apk --debug --dart-define=XUANWU_DEMO=true` 构建，输出
`build/app/outputs/flutter-apk/app-debug.apk`。真实连接包去掉 `--dart-define` 后重新构建。

在无真机环境可用 Android 33 Google APIs x86_64 模拟器及 KVM 验证。
演示首屏的在跑卡保持紧凑布局，点击进入 run；输入框使用发送图标，语音待 M3 接入。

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
    feed/                   ConversationScreen（设计稿 01/02/03）、CardView（三种卡片、选项、进度、依据面板）
    pairing/                PairPage（设计稿 07）
    run/                    RunPage（设计稿 15/16，M2）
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
| run 视图：`/api/runs/:id/transcript`、`actions/interrupt`、`actions/resume` | 已有，M2 接入 |
| FCM 设备登记与不带正文的推送 | M3 |

## 待定

- **Android applicationId**：现在是 `dev.xuanwu.xuanwu_mobile`。首次上传 Play 前定下来，之后不能改。

## M1 配对与网络

桌面「设置 · 远程访问」下生成手机专用二维码。填写**手机可访问**的 hub origin（含端口），
不要填写电脑的 localhost。手机默认扫码，相机不可用时可粘贴同一配对串；`/api/app/meta`
握手成功后才保存到 Android Keystore / iOS 钥匙串。设备令牌仅允许 `/api/app/*`，数据库只存
SHA-256 hash，桌面列表不返回令牌，支持逐台吊销。已连接的设备最迟在 5 秒心跳检查后断流，
下一次请求 401 时清除配对并返回扫码页。

推荐 Tailscale HTTPS。局域网 HTTP 由 Dart HTTP 客户端仅向已配对的 origin 发请求，所有请求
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
  「稍后」延后一小时，桌面 Inbox 同步隐藏。手机不提供 `approve_always`，尤其不能放开回复发送。
- 「改一下」在主输入框附卡片引用，模型无工具，只可修改内容白名单字段；不能改变回复目标、授权或风险。
  回复始终要求再次确认。低风险动作只有现有自治规则明确允许时才自动继续。
- SSE 使用 EventBus 和有界输出流。连接/重连先获取完整快照，清除断线期间消失的卡片；
  后续接收 upsert/remove/status。用户消息交给现有玄武主管会话执行。
- 当前首屏包含全部待处理提案及最近 100 项活跃工作/交付、20 条汇报、100 条手机消息；历史翻页待后续迭代。
  run 详情与接管仍属于 M2，FCM 属于 M3。

## 本机验收记录

M0：Android 33 Google APIs x86_64 模拟器，390×844 逻辑尺寸，演示 APK；首屏对照设计稿 01。
M1：非演示 APK 连接隔离 Bun hub，粘贴配对 → 回复发送进入既有 outbox → 创建 triage issue →
单独确认开始进入 todo；桌面读取同一结果。重启 APK 保留配对，设备吊销后自动回扫码页。
验收数据均为 `demo-im` 构造数据，没有向真实联系人发送消息。

配对、等你、改一下均有夜/晨 golden 基线；桌面二维码面板检查浅/深色和
390、680、760、980、1280px，并验证生成、隐藏、吊销。没有物理相机环境：扫码解码使用
mobile_scanner，扫码回调有 widget 测试，真实光学扫码留待真机验证。模型改写与主管路由使用注入模型测试，未调用线上模型。iOS 不在本次验收范围。
模拟器截图与日志在本机 `/tmp/xuanwu-mobile-m1/`，APK 在上述 build 路径；不提交含设备令牌的配对串。

与设计稿的差异：保留 Android 系统安全区；「我」暂用人像图标；输入框用发送箭头，语音待 M3；
尚未增加日期分组。四个卡片动作分两行避免截断，次动作没有被隐藏；相机区域由实时预览替代静态扫码框。

验证：Flutter analyze、Flutter tests（含 golden）、后端 `bun test src/app src/http`、前端 build/lint
及样式检查通过。仓库已有全量 tsc 177 项错误，以及 scripts 的 macOS 原子升级夹具失败
（缺失插件构建源）；本次未增加这两类问题。
