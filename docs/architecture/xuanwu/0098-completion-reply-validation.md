# Issue #1064 完成回复通知验证

## 实现与隔离边界

完成回复的验收后编排从 `pi/inbox/completionReply.ts` 整体迁至
`pi/issues/completionReply.ts`，测试同迁。Runner 的首次验收与重复验收恢复入口直接调用新模块；
Inbox 内不保留包装或转发入口。`piContactCommands.test.ts` 的分拣隔离扫描保持原样。

草稿持久化与 `sendContactMessage(kind=pi_user_notice)` 在同一事务内，使用 issue 固定标识；
重复、并发和重开数据库均复用原结果，草稿写入失败不通知，通知写入失败回滚草稿。
App 联系消息保存草稿 card_id，推送点击定位该卡；推送标题仍不包含正文。
网页现有 purpose 标题和手机现有 headline 已能显示「告诉对方 #N 已经做完」，未修改界面。
未改变通知上限、作息、草稿模型及其失败时生成备用草稿的行为。

## 测试先行

- 初次实现前：完成回复和 App 联系投递定向测试共 20 通过、4 失败；实现后 24 通过、0 失败。
- 模块迁移前：`bun test src/http/pi/piContactCommands.test.ts --test-name-pattern 'inbox triage code'`，0 通过、1 失败。
- 模块迁移后：`bun test src/pi/issues/completionReply.test.ts src/pi/contact/appContactDelivery.test.ts src/http/pi/piContactCommands.test.ts src/runner/piAcceptanceCompletionReply.test.ts`，41 通过、0 失败，退出码 0。

## 手机截图基线对照

基线提交：`168d8544bde2d8bc7b0a542c6d1eaa5de389252f`。
本 issue 未改 mobile 文件，`git diff HEAD -- mobile` 无输出。

在当前工作区和由 `git archive HEAD mobile` 导出的临时目录分别运行：

```sh
/home/xiaobei/development/flutter/bin/flutter test test/golden/thread_golden_test.dart --plain-name '25 交付卡划走中'
```

两次均退出 1，0 通过、2 失败：night 为 116 像素差异，day 为 118 像素差异，均 0.04%。
两次生成的全部 8 个 PNG（实测、基线、两类差异图）逐一 SHA-256 相同。
以下为实测图哈希：

- day：`f377913633fb63f7ce6348d4bc833fafccb6bcb242d9b14e23c2a99690480828`
- night：`99ab9ee42a9abe00fbb77972f38dced81eb3a7ded48055a7d8ad574a8627305d`

这证明当前环境中原始提交已有相同失败，不是本 issue 后端改动引入；不据此宣称手机测试全通过。
没有更新 golden 或修改无关动画。临时证据：`/tmp/issue1064-mobile-{repro,baseline}.log`、
`/tmp/issue1064-mobile-comparison.txt`、`/tmp/issue1064-golden-repro/` 和 `/tmp/issue1064-baseline/`。

## 其他验证与范围

前端代码未变化，复用本会话已执行结果：`bun test` 1007 通过、0 失败，`bun run lint`、`bun run build` 退出 0。
手机 `flutter analyze` 退出 0；全量 `flutter test` 退出 1，252 通过、1 跳过、上述 2 项失败。
`bunx tsc --noEmit -p .` 退出 1，180 项既有诊断；修改及新增文件没有诊断。
`bun test src/sourceSize.test.ts` 退出 1，14 个未修改文件超限；本次所有 TypeScript 文件均不超过 223 行。
不部署、不重启、不修改线上数据。

最终后端验证覆盖 Issue 指定目录，并补入迁移后的单测和 Runner 验收集成测试：

```sh
cd backend-ts && bun test src/pi/inbox src/pi/contact src/pi/issues/completionReply.test.ts src/app src/http src/runner/piAcceptanceCompletionReply.test.ts src/runner/piAcceptanceApplication.test.ts --timeout 60000
```

退出 0：1210 通过、0 失败，17 snapshots，7733 expect，191 个文件，153.35 秒。
日志：`/tmp/issue1064-backend-final.log`。迁移后的分拣隔离测试包含在内且通过。
