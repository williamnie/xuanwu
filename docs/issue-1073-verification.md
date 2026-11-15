# Issue #1073 验证记录

## 改动

网页待我处理的 Soul 卡及审批详情显示理由和逐行差异；手机动态使用 Soul 专用代码块，保留其他卡片正文现状（已获用户确认）。
后端只增加 `soul_change` 展示字段，不改变审批路由、权限、revision 校验或 Soul 设置页。
旧内容按提议时的 revision 读取；默认版本使用 DEFAULT_SOUL，历史缺失明确提示。文本原样展示，不解析 HTML。
新增／删除用 `+` / `−` 标记，不增加颜色。手机拒绝先展开原有原因选项，再走原 reject 流程。

## 先失败后通过

实现前：后端 `soulCardProjection.test.ts` 4 失败，网页 `SoulApproval.test.jsx` 2 失败，手机 `soul_card_test.dart` 2 失败。
相同的 8 项功能用例在实现后全部通过。手机拒绝用例补上既有接口要求的原因选择，并等待既有一秒防误触保护结束。
补充合同往返、长行／大字体、空行／重复行／大输入差异、默认与历史缺失测试及 golden 后，定向共 19 通过（后端 11、网页 2、手机 6）。

## 最终命令及结果

| 命令 | 退出码 | 实际摘要 |
| --- | --- | --- |
| `cd frontend && bun test` | 0 | 1014 pass、0 fail，222 files |
| `cd frontend && bun run lint` | 0 | eslint 无诊断 |
| `cd frontend && bun run build` | 0 | Vite 构建成功，2553 modules |
| `cd mobile && flutter analyze` | 0 | No issues found |
| `cd mobile && flutter test` | 1 | 258 通过、1 跳过、2 失败 |
| `cd mobile && flutter test test/soul_card_test.dart test/golden/soul_card_golden_test.dart` | 0 | 6 通过，包含夜／晨 golden |
| `cd backend-ts && bun test src/app src/http --timeout 60000` | 0 | 935 pass、0 fail，155 files、17 snapshots |
| `cd backend-ts && bunx tsc --noEmit -p .` | 1 | 180 项既有错误；本次修改的所有 TS 文件过滤后无输出 |
| `cd backend-ts && bun run scripts/export-app-contract.ts --check` | 0 | 导出合同一致 |
| `git diff --check` | 0 | 无输出 |

Flutter 使用 `/home/xiaobei/development/flutter/bin/flutter`。
改动的后端源文件和测试均不超过 300 行，未修改 sourceSize.test.ts。
完整本机日志在 `/tmp/issue1073/`。

## 手机全量失败：已用原始实现复现

失败是原有 `25 交付卡划走中 (night/day)`，夜间 116px、晨间 118px 差异（均 0.04%）。
将本次改动的 app_contract.dart、thread_dock.dart 暂时替换为 HEAD 原始内容，定向跑同一组测试，仍为 2 失败且像素数完全相同，随后恢复本次文件。
未更新这两个无关基线；原始／最终差异图保留在 `/tmp/issue1073/golden-{baseline,final}-failures/`。
因此本次功能与定向验证已交付，但「手机全量测试通过」尚未满足，不能报告整项验收通过。

## 视觉与交互

- [网页截图](design-system/screenshots/soul-proposal/README.md)：浅／深 × 980 / 760 / 390px，实际组件的隔离夹具，无页面或代码块横向溢出。
- 网页批准／拒绝分别触发原有 onResolve 的 approve / reject；仅使用夹具，不执行真实业务动作。
- 手机 `27-soul-{night,day}.png`：理由、增删行、批准和拒绝可见；长行在 320px、1.5 倍字体下无布局异常。
- 与设计稿 25 的差异仅为 Soul 专用理由和代码对比区；代码块使用既有 mono/sub、s2、tool 令牌。

## 风险和未做部分

- 旧 App 忽略新增展示字段，仍显示旧卡片；需要升级 App 才能看到对比。
- 极多短行时，差异算法在限定工作量后回退为中间区域整段删除／新增，仍能准确重建前后正文。
- 未修复两个既有交付卡划动 golden，未改通用正文、Soul 设置页、线上数据；未部署、重启服务或连接 Mac mini。
