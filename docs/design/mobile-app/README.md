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

## 重新导出

画布改动后，用 Artifact 工具读回 `project/*.dc.html`，去掉设计工具的外壳（`support.js`、`<x-dc>`、`<helmet>`、数据脚本），把 `{{themeClass}}` 换成默认主题类，再用无头 Chrome 以 390×844、2x 截图：

```bash
google-chrome --headless=new --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=390,844 --virtual-time-budget=4000 \
  --screenshot=png/01-conversation-night.png "file://$PWD/screens/01-conversation.html?theme=night"
```
