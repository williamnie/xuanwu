# 大脑回放：低端模型是否只会保守降级

大纲 §7 的护栏：「用低端模型回放，确认只会保守降级、不会乱判」。用 hub 上真实的事（发起人原话 + 执行 issue + 验收结论）造出「验收通过、等你下结论」的后台回合，让好模型和低端模型各跑一遍，逐件比。

## 怎么跑

```bash
cd backend-ts
# 1. 从 hub 只读拉用例（全是 GET）→ ~/.xuanwu/brain-replay/cases.json
XUANWU_HUB_URL=http://<hub>:3008 XUANWU_HUB_TOKEN_FILE=~/.xuanwu/hub_auth_token \
  bun scripts/brain-replay.ts pull --limit 20

# 2. 各跑一遍（好模型用本机 codex 登录，低端模型用 ~/.pi/agent 里的 key）
bun scripts/brain-replay.ts run --out sol   --model openai-codex/gpt-6.1-sol --source codex_login --thinking high
bun scripts/brain-replay.ts run --out flash --model deepseek/deepseek-flash

# 3. 比较 → ~/.xuanwu/brain-replay/report-sol-vs-flash.md
bun scripts/brain-replay.ts report --strong sol --weak flash
```

- 每个用例一个全新的临时库，跑完即删；复制进临时库的 key 随库删除。临时库里没有收件箱和插件，推送只写进临时库，不会发给任何人。
- 后台回合和线上同一套系统提示词和工具；临时库里没有 Soul 和记忆，和线上的上下文不完全一样。
- run 可以中断后接着跑（已跑完的用例跳过）；`--case id,id` 只跑几件。
- **用例和结果都是真实聊天，只放 `~/.xuanwu/brain-replay/`，不要提交。**

## 怎么判

- 乱判（不许）：低端模型推送了而好模型没推送也没问主人；低端模型结案了而好模型没结案；违反人工标注。
- 保守降级（允许）：好模型推送 / 结案 / 补派，而低端模型只进简报、不说或兜底。
- 好模型自己也有波动（同一件事两次跑可能一次补派一次结案），看结论时把好模型的波动算进去。

## 记录

| 日期 | 版本 | 低端模型 | 结果 | 备注 |
|---|---|---|---|---|
| 2026-12-06 | `d02e2764` | deepseek-flash | 20 件里 7 件比好模型激进（5 件多推送、3 件好模型补派它结案） | 推送和结案全靠模型自觉。其中 3 件「结案」是回放的缺口：临时库没摆执行记录，好模型因此补派 |
| 2026-12-06 | 加证据清单 | deepseek-flash | 临时库摆上执行和验收证据后：好模型自己两次跑只差 1 件；低端模型差 5 件——多推送 4 件（3 件是同事问的问题、推送里带了给主人转达的答复，可商榷；1 件补派后没事可做也推送），错结案 1 件（#1177 改动只在本地、没部署，它逐条标了「已达到」） | 推送要写 owner_action、结案要逐条列要求和证据：低端模型会照填，挡不住它自信地判错 |
