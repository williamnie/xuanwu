# #1059 联系次数默认不限验收

本次证据属于 `issue-1059-attempt-2`，2026-11-13。人类确认将实际每日拦截点 `ownerNotificationPolicy.ts` 纳入修改。

## 行为与回归

- 默认 GET 返回 `daily_limit: null`、`urgent_per_day: null`，PUT 支持 null 和原有数字范围。
- 200 条普通消息全部入队，10 次紧急消息全部入队且保持紧急。数字上限仍阻止超额普通消息、降级超额紧急消息。
- 去除“今天先不发了”的自动追加文本。下班暂存、次日恢复和主动回合回归通过。
- 迁移 125 将旧数字默认值 100 / 3 分别转为 null，保留其他字段与数字，迁移完成后手动设回 100 / 3 不会再次被迁移。
- 实现前后端新增测试 0 pass / 5 fail，前端交互文件 3 pass / 1 fail。实现后同一后端文件 5 pass / 0 fail，前端联系我目录 21 pass / 0 fail。

| 命令（在对应目录运行） | 结果 |
| --- | --- |
| backend-ts `bun test src/pi/contact src/http/pi --timeout 60000` | 455 pass / 0 fail，68 文件 |
| frontend `bun test` | 1004 pass / 0 fail，220 文件，含全局样式合同 |
| frontend `bun run lint` | 通过。首次运行扫到临时浏览器夹具产生 2 个错误，清理夹具后重跑通过 |
| frontend `bun run build` | 通过 |
| backend-ts `bun test src/sourceSize.test.ts src/notifications/ownerPolicyRegression.test.ts src/notifications/personalNotificationMerge.test.ts src/pi/brain/proactiveTurn.test.ts --timeout 60000` | 24 pass / 1 fail，失败为现存文件行数超限 |
| backend-ts `bunx tsc --noEmit -p .` | 180 个现存错误，本次所有修改文件的错误筛选无输出 |
| `git diff --check` | 通过 |

行数检查列出 14 个超限文件，逐个与 HEAD 比较字节一致。本次所有修改和新增后端文件均不超过 300 行，未修改行数测试。

## 网页证据

使用本地 Chrome 隔离测试窗口，挂载真实 `ContactScheduleSettingsPanel` 和仓库 CSS，fetch 返回构造数据。运行时确认不限默认勾选、数字框禁用，取消后可设 12 / 2 并保存，重新勾选后可保存为不限。自动交互测试覆盖保存后重新挂载和 GET 回填。

浅深色分别检查 980、760、390px，截图为同目录的 `light-*.png` / `dark-*.png`。980px 上限字段并排，760px 及以下单列，字段和提示可见。复用现有 contact-field、contact-toggle 和令牌，未新增 CSS。

完整命令日志保存在执行节点 `/tmp/1059-*.log`，临时页面源码保存在 `/tmp/1059-ui/fixture.jsx`。浏览器夹具入口已从工作区清理。

## 风险与交付边界

旧值恰为 100 / 3 时按需求视为未自定义，无法区分曾主动选择该值的用户。测试确认应用启动迁移只执行一次，后续数字配置可正常保存。

验证使用临时数据库和构造网页数据，真实渠道投递与线上迁移未执行。本次未部署、未重启现有服务、未操作线上数据。作息规则和主动回合实现保持原行为。
