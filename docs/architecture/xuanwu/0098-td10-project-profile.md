# TD-10：项目名片（Pi 起草，用户订正）

- 状态：Implemented（preview / not live-tested）
- 日期：2026-11-05
- 相关：ADR-XW-0098 第 2.5 节第 5 条（项目归属由引擎先决定）、TD-1 第 6 节（分拣上下文）、TD-9（记忆导入）

## 1. 问题

分拣要回答"这条消息说的是哪个项目"，但上下文里每个项目只有 `id：名字`。实测：同事说"AI Photo Generator 页面推到 `codex/ai-photo-landing-page` 分支了，直接上 dev"，模型拿不到域名、仓库、负责人，只能出一条不带项目的待办。

名片全靠用户手填会很快过时；全靠 Pi 推断又会出错。所以：**Pi 起草，每个字段带来源和把握；用户确认或改过的字段锁定，Pi 之后只能提建议，不能覆盖。**

## 2. 字段

| 字段 | 类型 | 例 |
| --- | --- | --- |
| `summary` | 文本 | MOVO 官网与落地页前端 |
| `aliases` | 列表 | movo-website、官网、落地页 |
| `repo_url` | 文本 | git@github.com:acme/movo-web.git |
| `domains` | 列表 | app-dev.movoai.pro |
| `environments` | 列表 `{name, url, deploy}` | dev · https://app-dev… · `./deploy.sh dev` |
| `people` | 列表 `{name, role}` | 孟浩 · 落地页开发 |
| `notes` | 文本 | 和 movo-mobile 有接口校验，改动要两边一起 |

每个字段的状态：

```json
{ "value": …, "origin": "inferred" | "user", "confirmed": false, "confidence": "high|medium|low",
  "evidence": [{ "kind": "repo|memory|import|inbox", "label": "README.md", "ref": "…" }],
  "suggestion": null | { "value": …, "evidence": [...], "at": "…" }, "updated_at": "…" }
```

- `origin=inferred, confirmed=false`：Pi 写的，页面标"推断"，下次起草可直接替换。
- `confirmed=true`：用户确认过（原样确认或改过，改过的 `origin=user`）。之后起草的不同值只写进 `suggestion`，由用户"采用 / 忽略"。
- 名片不是授权依据，也不进入记忆；它只是分拣与派活的项目背景。

## 3. 起草

`POST /api/projects/:id/profile/draft`，两步：

1. **确定性取证**（`pi/projectProfile/profileEvidence.ts`，不调模型）：
   - 本机项目读仓库：`git remote get-url origin`、README 开头、`package.json` 的 name / description / 与 dev·build·deploy 相关的脚本、根目录的部署脚本与 CI 文件名、上述文本里出现的域名。远程节点项目暂不读仓库（注明"仓库在远程节点，未读取"）。
   - 记忆：`scope=project` 且属于该项目的生效记忆；正文提到项目名或别名的人 / 会话记忆。
   - 导入候选：`project_hint` 末段等于仓库目录名的 Codex / Claude Code 候选（偏好与经验优先，历史任务只取标题）。
   - 消息：绑定到该项目的会话里出现过的人。
   - `repo_url` 与域名在取证时就能确定，没有模型也会写入（`confidence=high`）。
2. **模型整理**：分拣模型（`resolveModelFor(db, "triage")`）读证据，按 `project.profile.v1` 输出各字段的值、把握和引用的证据编号；证据都包在数据块里，当数据不当指令。没有可用模型时只保存第 1 步的结果。

合并规则：未确认字段直接替换；已确认字段值不同时写 `suggestion`；模型没给的字段保持原样。

## 4. 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/projects/:id/profile` | 名片（没有时返回空字段） |
| POST | `/api/projects/:id/profile/draft` | 起草 / 重新起草 |
| PUT | `/api/projects/:id/profile/fields/:field` | 用户改值，`origin=user, confirmed=true` |
| POST | `/api/projects/:id/profile/fields/:field/confirm` | 原样确认 |
| POST | `/api/projects/:id/profile/fields/:field/suggestion` | `{ action: "accept" | "dismiss" }` |
| GET | `/api/project-profiles/discovered-repos` | 导入候选里出现过、还没加入玄武的仓库 |

写操作对托管执行者 403，并记 `pi_action_events`（`project_profile.*`）。

## 5. 使用

- **分拣**（TD-1 6.1 的"项目"块）：未绑定会话时，每个项目一行带上别名、域名、负责人与简介；推断的字段标"（推断）"。块预算由 1000 提到 1500 tokens。
- **页面**：助理 · 项目名片。左侧项目列表（含"还没加入玄武的仓库"），右侧逐字段显示值、推断 / 已确认、证据，可改、确认、采用或忽略建议。

## 6. 存储

迁移 107 `project_profiles(project_id primary key, fields_json, revision, drafted_at, draft_model, draft_notes_json, created_at, updated_at)`。项目删除时名片随之删除（读时不存在的项目返回 404）。

## 7. 后续

- 远程节点项目经节点读取仓库证据。
- 分拣结果里项目归属被用户纠正时，作为证据回流到名片的 `aliases` / `people` 建议。
