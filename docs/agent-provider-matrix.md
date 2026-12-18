# Agent Provider Matrix

当前 live 后端为 Bun/TypeScript，provider 以可插拔 executor 形式接入。

## Provider 状态

| Provider | 状态 | 用途 |
| --- | --- | --- |
| Codex | tested | 默认完整 Provider；真实 issue execution、sessions、resume、interrupt 与交付链路已经过测试 |
| Claude / Claude Code | tested | SDK 与 herdr 原生终端模式都用真实账号跑通过任务；CLI fallback 只有自动化测试 |
| Antigravity CLI（agy） | preview | 经 `agy acp` 执行；真实任务只跑通过 1 次，恢复、中断、审批靠自动化测试 |
| Pi Coding Agent | preview | RPC 执行；有少量真实任务记录，未系统验收 |
| Qoder | preview | 已实现并有自动化测试；真实任务还没有成功记录 |

2026-12-18 按线上中心的 Run 记录核对：Claude 43 次 Run、27 次成功（2026-10-29 至 11-25），涉及 15 个 Issue，其中 14 个完成；
SDK 与 herdr 都有成功记录，含同一会话多次续跑和一次取消。失败原因是额度用完、达到轮数上限、节点离线，以及
herdr 刚接入时的启动问题（11-02 至 11-03，已修，之后没再出现）。

状态必须反映实际验收层级：adapter 存在或自动化测试通过，不等于真实 Provider 已完成端到端验收。
其余 Provider 在有足够真实任务记录前不得标记为 `tested`。

## 计划接入

| 顺序 | Provider | 当前状态 |
| --- | --- | --- |
| 1 | Kimi Code | planned / not implemented |
| 2 | zcode | planned / not implemented |
| 3 | OpenCode | planned / not implemented |

## 通用要求

- provider run completed 不等于 issue done。
- issue 执行必须通过 Runner CLI/API 显式回写 `done` / `failed` / `pending_verification`。
- provider status 统一从 `/api/system/status.providers` 暴露。
- token / API key 不得写入日志、issue、截图或文档。

## 验证

```bash
cd backend-ts
bun test src/providers src/http/system/systemStatus.test.ts
```
