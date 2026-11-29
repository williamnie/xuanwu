# mobile/ Agent 规则

在 `mobile/` 下开发前必须读完：

1. `docs/architecture/xuanwu/0099-mobile-app-conversation-first.md`（ADR-XW-0099）；
2. `docs/design/mobile-app/README.md`，以及要做的那一屏的 `screens/*.html` 和 `png/*`；
3. 本目录的 `README.md`（架构、合同、令牌、截图测试）。

硬性规则：

- 助手默认叫「玄武」（不叫 Pi），用户可在「我」里改名：称呼助手的文案（问玄武、玄武回复了、对玄武说点什么……）用 `assistantNameProvider` / `assistantNameOf`；指软件本身的（升级玄武、玄武的配对码、推送服务）仍写「玄武」。拟人口吻是产品的一部分：助手可以用「我」说话，但不要写得用力过猛。
- 只用 `context.xw` 和 `tokens.g.dart` 里的令牌；不写色值、不新增圆角 / 字号。需要新令牌时改 `docs/design/mobile-app/tokens.json` 并运行 `node scripts/mobile-tokens.mjs`。
- 萤火绿（`accent` / `spark`）只用于玄武光点和主按钮；跟 code agent 说话一律用水蓝（`run`）。
- 页面不直接发请求：经 `FeedRepository` / `HubClient`，状态放在 `state/`。
- 合同字段以后端 `backend-ts/src/app/appContract.ts` 为准，按 README「合同」五步同一个 PR 修改。
- 不提交签名文件、`google-services.json`、`GoogleService-Info.plist`、keystore；这些在 CI 注入。
- 推送默认不得包含消息正文；唯一例外是用户明确允许的 `agent_session` 会话标题（本人 prompt 脱敏首行、约 40 字）与项目名，回复正文、cwd 全路径、分支、机器名不得进入推送（ADR 2.5、2.11、第 4 节）。
- 只面向海外 Android（有 Google 服务），不接国内厂商推送；`ios/` 保持可编译但不作为验收项。

提交前：

```bash
cd mobile && flutter analyze && flutter test
cd ../backend-ts && bun test src/app src/http/app        # 改了合同或 hub 接口时
cd .. && node --test scripts/mobile-tokens.test.mjs       # 改了令牌时
```

界面改动要更新截图测试基线（`flutter test --update-goldens --tags golden`），并在汇报里说明和设计稿的差异。
