# 玄武技能库

技能库供玄武自己的对话和执行任务使用。入口是「设置 → 高级 → 技能」，也可以直接告诉玄武要安装、使用、更新或卸载哪个技能。内置 Pi SDK 当前锁定为 **1.4.0**。

## 对话使用

```text
看看这个仓库有哪些技能：https://github.com/owner/repository
把其中的 my-skill 安装到当前项目，启用并验证加载。
使用 my-skill 处理下面这份材料：……
把 my-skill 更新到最新版本，保留可回滚版本。
停用当前项目的 my-skill。
```

玄武通过 `capability_search` 发现管理工具，通过 `skill_use` 读取技能正文及引用资料；刚安装的技能可以在同一轮使用。后续对话会重新发现启用的技能，无需重启服务。

| 工具 | 用途 |
| --- | --- |
| `skill_inspect_source` | 识别来源中的技能名称和子目录，不安装或执行脚本 |
| `skill_template_draft` | 从多次验证的项目经验生成待用户选择的模板草稿，不安装或启用 |
| `skill_library_list` | 查询来源、作用域、当前版本、启用状态与实际授权状态 |
| `skill_install` | 校验、安装，默认启用；可只安装而不启用 |
| `skill_manage` | 启用、停用、更新、回滚、卸载；必须提供当前版本 |
| `skill_verify` | 校验完整性、Pi 加载、工具依赖和已注册 handler |
| `skill_use` | 读取当前允许使用的技能正文或指定的引用文件 |

技能只提供工作说明，不增加权限。技能自带的脚本由玄武用 `host_shell` 在 Mac mini 上直接运行（`cwd` 为 `skill_use` 返回的 `base_directory`），照常经过批准卡或「以后都允许 <程序>」；修改代码仓库、跑测试、开发新功能仍交给 Coding Provider。安装目录不可变，输出、依赖和缓存放在别处；不要直接改写已安装的技能包。

玄武可以按你的要求自己编写并安装技能，例如把反复处理的一类事情总结成技能。个人和业务技能默认装到实例级：App 对话不绑定项目，看不到项目级技能。只和某个代码仓库相关的技能才用项目级。带脚本的技能先由玄武用 `host_shell` 写到本地目录，再按「本地目录」来源安装。

## 安装来源

- **Git**：支持 GitHub、GitLab、Bitbucket 的 HTTPS 仓库，以及 GitHub 的 `tree/<ref>/<子目录>` 链接。可单独填写分支、标签或 commit SHA 及技能子目录。分支名含 `/` 时，优先分别填写仓库地址、ref 和子目录。私有或其他托管来源可先检出到本地，再使用本地目录安装。
- **本地目录**：复制包含 `SKILL.md` 的目录，保留 `references/`、`scripts/`、`assets/` 等资源。
- **从本机 agent 导入**（「从本机 agent 目录导入」）：扫描 `~/.claude/skills`、`~/.codex/skills`、`~/.pi/agent/skills` 与项目里的 `.claude/skills`，由你逐个选择。文字文件、脚本和 `LICENSE` 一起导入（单个 ≤ 256KB、整个 ≤ 2MB、过秘密扫描）；二进制、隐藏文件、符号链接不导入。脚本由玄武用到时运行，非只读命令要你批准。
- **直接编写**：提供带 YAML front matter 的 `SKILL.md`，支持多行描述。技能名称必须与 `name` 一致，为不超过 64 位的小写字母、数字和连字符。

```markdown
---
name: release-review
description: 汇总本次发布的变更、验证结果和剩余事项。
---
读取当前任务的证据，分别说明代码验证、发布结果和未验证项目。
```

页面中的「识别技能」可以列出一个仓库内的候选项，选择后自动填入名称和子目录。不会覆盖尚未选择的用户输入。

## 作用域与发现

- **项目级**：仅当前项目可用，同名技能优先于实例级版本。项目级显式启用是该项目的技能授权，仍受当前运行时和委派允许列表限制。
- **实例级**：供各项目共享；项目现有允许列表仍可限制使用。列表会标明被项目版本覆盖或被策略限制的状态。
- 同名项目技能被停用时，不会退回实例版本继续执行。
- 保留仓库内置、PI 资源包、项目 `.pi/skills`、运行时资源目录、Codex skills 等已有发现入口。注册表和对话加载共用解析结果；「发现」与「启用」分别展示。
- `disable-model-invocation: true` 的技能不进入自动推荐提示，但仍可显式调用允许使用的技能。

托管包及目录索引保存在 `<数据库所在目录>/skill-library/`。项目级安装按项目 ID 隔离，也使用这套目录，不向项目 Git 工作区写入安装产物。原始本地目录、Codex 全局目录和来源仓库不会被覆盖。

## 更新、回滚与验证

每个安装版本保存来源、Git commit、文件摘要和安装时间。更新先取得新版本并校验，成功后原子切换索引；失败时保留原版本。相同来源、commit 和内容的更新不制造新版本。回滚使用本地保留版本，不需要网络。卸载会撤销索引并删除玄武管理的版本文件，保留已有审计记录，不删除原始来源。

校验结果分为 `ready`、`disabled` 和 `blocked`。文件被修改、资源缺失、工具依赖缺失或 handler 未注册时，技能不会加载使用。`skill_verify` 不执行真实任务，也不会把加载通过报告为任务执行成功；真实执行应以对话工具记录、Coding Provider 的 Run 或已有 Intake/Domain 运行记录为准。

安装包限制为 512 个文件/目录、16 MiB、12 层目录；单次正文和资源读取不超过 128 KiB。拒绝符号链接、目录逃逸、特殊文件和凭据文件，不运行 Git hooks、安装脚本或包管理器生命周期脚本。并发操作使用独占锁，崩溃后可识别已退出进程的锁；更新操作还检查调用方提供的版本，防止覆盖别人的新版本。

## HTTP 接口

使用现有玄武 API 身份认证：

```text
GET  /api/pi/skill-library?project_id=<可选项目>
GET  /api/pi/skill-library/:key
POST /api/pi/skill-library/inspect
POST /api/pi/skill-library/install
POST /api/pi/skill-library/manage
POST /api/pi/skill-library/verify
```

安装请求示例：

```json
{
  "id": "my-skill",
  "scope": "project",
  "project_id": "my-project",
  "source": {
    "kind": "git",
    "location": "https://github.com/owner/repository",
    "ref": "main",
    "subdirectory": "skills/my-skill"
  },
  "enabled": true
}
```

管理请求使用列表返回的 `key` 和 `revision`：

```json
{ "key": "<key>", "expected_revision": "<revision>", "operation": "rollback" }
```

管理动作经过现有 Action Gate 和 PI Action 审计；对话中的实际调用另有工具审计。权限拒绝、版本冲突和缺失依赖都会显式返回，不会自动扩大工具或委派权限。

## 业务技能：从经验到自动执行（ADR-XW-0101）

业务技能是玄武替你总结的、处理某一类请求的技能，可以带一份行动清单 `actions.json`，让分拣遇到同类请求时按技能出卡、执行。

**怎么来**

- 对话里说「把这件事总结成技能」，玄武用 `skill_candidate_propose` 出一张候选技能卡。
- 玄武每 2 天（「设置 → 高级 → 技能 → 业务技能」可改间隔或关掉）回看这 2 天的分拣和对话：同一个人或同一个会话出现 2 次相近的请求、你也做了相近的处理，就起草候选。每次最多 5 张。已授权技能出过问题（失败、被驳回、被标「做错了」）时，同样会提修订。

**候选卡**：留下 = 安装为实例级技能并授权；删除 = 丢弃，同一类事情要再发生 2 次才会再提；改一下 = 说一句哪里不对（手机、网页技能页和对话页的候选卡都有「改一下」，也可以在对话里直接说，玄武用 `proposal_revise` 改），玄武在后台改写，改完卡片更新并重新校验；没改成会在卡上写明原因。14 天没处理的候选自动归档，可在业务技能区找回。

**行动清单**（`xw.skill-actions.v1`）

```json
{
  "schema_version": "xw.skill-actions.v1",
  "trigger": { "summary": "有人请我上线服务", "people": [{ "source": "dingtalk", "sender_key": "…", "label": "张三" }], "chats": [] },
  "params": { "service": { "enum": ["order-service"] }, "env": { "pattern": "^(staging|prod)$" } },
  "commands": [{ "id": "deploy", "argv": ["./deploy.sh", "{service}", "--env={env}"], "cwd": "~/work/ops", "timeout_seconds": 600 }],
  "replies": [{ "id": "done", "to": "requester", "template": "{service} 已上线到 {env}，版本 {output.version}" }],
  "limits": { "on_duty_only": true, "daily_cap": 5 }
}
```

- 触发范围必须写明人或会话；不在范围内的人发来同样的话，最多得到一张回复草稿。
- 命令是 argv 模板，参数只能取 `enum` 或锚定正则里的值，取值不能含空白、Shell 元字符、`..`，也不能以 `-` 开头；解释器带 `-c` / `-e` 时不许用参数。`{skill_dir}` 是技能目录。
- 回复只能发给请求人，`{output.<键>}` 取命令最后一行 JSON 输出。**回复永远只出草稿**，由你发送。
- 授权绑定技能版本和清单摘要；技能更新、停用或清单变了，授权失效，要重新留下。

**放权等级**：分拣命中技能后出「按技能办」卡（L1，每次问）。同一会话连续批准 3 次后会问「以后这种直接办？」，同意后是 L2：直接跑命令，结果进消息流，回复草稿仍等你发。自动执行失败、你标「做错了」都会立刻回到 L1。规则沿用收件箱放权（每日上限、值守时间、敏感词升级），技能自己的 `limits` 只会更严。在业务技能区可以看到每个技能在各处的等级，也可以撤销授权。

接口：`GET /api/pi/skill-candidates`、`POST /api/pi/skill-candidates/:id/restore`、`POST /api/pi/skill-candidates/discover`、`GET|PUT /api/pi/skill-candidates/settings`、`GET /api/pi/business-skills`、`POST /api/pi/business-skills/:key/revoke`；留下 / 删除用 `/api/pi/action-proposals/:id/approve|reject`。

## 从稳定经验提出模板

Pi 可以通过 `memory_search` 选择值得复用的经验，再调用 `skill_template_draft`。不会为每条记忆自动生成技能，也没有新的 Workflow 或 Skill 运行时。

Host 读取首期 `pi_memory_items` 及其版本历史，重新核验对应的 Work、Run、Evidence 和 Handoff。模板需要同一项目、同一经验内容及适用版本下至少两个不同 Work 的可信通过证据；出现次数、重复复盘、诊断结论或已被替代的证据不能充当验证。经验被编辑、缩小适用范围、停用或重新启用后，需在新范围重新积累验证。草稿携带输入要求、适用条件、步骤、验证方式和交付目标；原始来源与版本放在 `SKILL.md` 的 `xuanwu-experience-template` 元数据中，既有证据不被修改。

生成草稿可使用 Pi 工具，或调用已有认证保护下的 HTTP 接口：

```text
POST /api/pi/skill-library/templates/draft
```

```json
{
  "id": "timeout-cleanup",
  "project_id": "my-project",
  "memory_id": "<memory_search 返回的 ID>",
  "expected_memory_revision": 2
}
```

返回 `status: "draft"`、`enabled: false`、完整 `content`、`provenance` 和内容摘要 `template_revision`。查看草稿后，由用户选择入口提交同一组字段以及以下字段：

```text
POST /api/pi/skill-library/templates/select
```

```json
{
  "id": "timeout-cleanup",
  "project_id": "my-project",
  "memory_id": "<草稿中的 memory_id>",
  "expected_memory_revision": 2,
  "template_revision": "<草稿返回的 SHA-256>",
  "choice": "save"
}
```

- `save` 仅保存，保持停用；`save_and_enable` 明确选择保存并启用。没有选择字段不会安装。
- 保存会重读经验版本与验证证据，并比较草稿摘要，拒绝过期草稿。作用域固定为来源项目。
- 本期提供 Pi 草稿工具和 HTTP 选择接口；保存接口不注册成模型写工具，也不新增页面。模型不能通过普通安装或管理工具自动保存、启用或回滚经验模板。
- 通用 `install` 和 `manage` 不授予模板选择能力：模板安装、启用、更新和回滚必须使用 `templates/select`，通用入口返回 403。停用、校验和卸载仍沿用现有技能管理入口。
- 启用已保存的模板使用 `choice: "enable"`，并提供 `key`、当前技能 `expected_revision`、当前经验 `expected_memory_revision` 及该模板保存时返回的 `template_revision`。
- 回滚使用 `choice: "rollback"`，另提供明确的目标技能 `revision` 和该目标模板保存时返回的摘要。Host 重读当前经验、重建目标版本草稿并核验摘要及原证据，再调用技能库回滚；经验已被编辑、修正或停用时拒绝恢复旧模板。
- 更新需重新生成并查看草稿，在选择请求中追加安装记录的 `key`、`expected_revision`，使用 `choice: "save"`；更新保留原启用状态。需要启用时单独选择，旧版本继续可回滚。普通更新不能擦除模板来源。

模板沿用技能库的不可变版本、完整性校验、项目隔离、工具及委派允许列表和 Action Gate。新任务通过 `skill_use` 或现有 Coding Provider 技能入口重放，必须提供新输入并重新验证；旧任务 ID 只用于来源追溯，不作为执行目标。模板不复制旧任务状态或秘密，不授予额外工具权限，也不表示新任务已通过验收。

自动回归使用临时数据库、技能目录和明确用户选择 fixture，覆盖保存、启用、新任务加载、权限拒绝、证据失效、版本冲突、更新与回滚；不向正式项目安装模板，不调用真实 Provider，也不替代真实任务效果验收：

```sh
cd backend-ts
bun test src/skills/experienceTemplates.test.ts src/skills/managedSkills.test.ts src/http/pi/skillConversation.test.ts
```
