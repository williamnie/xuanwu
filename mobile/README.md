# 玄武 App（mobile/）

手机上的玄武：和玄武的一条对话，外加三种卡片。产品与技术决定见 ADR-XW-0099
（`docs/architecture/xuanwu/0099-mobile-app-conversation-first.md`），界面见 `docs/design/mobile-app/`。

## 运行

```bash
export PATH="$HOME/development/flutter/bin:$PATH"   # 本机 Flutter SDK
cd mobile
flutter pub get
flutter run --dart-define=XUANWU_DEMO=true          # 演示模式：不配对、不连网络，数据来自 contract/fixtures
flutter run                                         # 连真实 hub：先在配对页粘贴 xuanwu://pair?... 配对串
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
| `GET /api/app/feed`、`GET /api/app/events`、`POST /api/app/cards/:id/decision`、`POST /api/app/messages` | M1 |
| 设备配对令牌（桌面端出二维码、可单独吊销） | M1 |
| run 视图：`/api/runs/:id/transcript`、`actions/interrupt`、`actions/resume` | 已有，M2 接入 |
| FCM 设备登记与不带正文的推送 | M3 |

## 待定

- **Android applicationId**：现在是 `dev.xuanwu.xuanwu_mobile`。首次上传 Play 前定下来，之后不能改。
- **明文 http**：hub 在局域网 / Tailscale 上通常是 http。Android 9+ 默认禁止明文流量；M1 决定是只允许 Tailscale 的 `*.ts.net` 走 https，还是用 network security config 放行指定地址。
