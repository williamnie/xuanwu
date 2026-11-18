# TD-8：模型与登录；知识型与可执行技能并存

- 状态：Draft（A 部分 L1–L4 已实施，见 A5、A6；B 部分 K1–K3 后端已实施，见 B5）
- 日期：2026-10-31
- 上游：ADR-XW-0098 第 3 节"模型与登录""技能"两行、第 6 节（技能：两类并存已定）
- 参考：朱雀 `src/models.ts`、`src/skills.ts`；ADR-XW-0058（可执行 Skill Runtime）

本文合并两块，因为它们彼此独立、与 Inbox 主线也独立，体量都不大。

---

## A. 模型与登录

### A1. 目标

1. 网页上用 Pi SDK 各家 provider 的 OAuth（订阅）或 API Key 登录，不再只支持 OpenAI Codex 的 OAuth。
2. 可以从本机 Pi（`~/.pi/agent/auth.json`）一次性导入凭据，已有的不覆盖。
3. 按用途分模型：对话、分拣、记忆整理、简报、通知改写，各自可选，未设置时回落到对话模型。

### A2. 现状（已核）

| 能力 | 玄武现状 |
| --- | --- |
| 凭据存储 | `pi/runtime/piModelRuntime.ts` `piCredentialPaths`：`<数据目录>/pi-runtime/agent/auth.json` 与 `models.json`，玄武自己保管，不读用户的 `~/.pi/agent`（与朱雀相同） |
| API Key provider | `http/pi/piProviderSettingsApi*`：provider 目录（catalog / presets）、自定义 base URL、模型列表、测试连接、审计 |
| OAuth | 只有 `openai-codex`（`/api/pi/oauth/openai-codex/login|logout|status`） |
| 复用登录 | `credential_source = codex_login`：复用本机 Codex 登录 |
| 前端 | `PiProviderConnectionFlow.jsx`：API Key / OAuth / 复用 Codex 三个选项 |
| 按用途分模型 | `llmIntake.ts` 里有 `AssistantModelPolicy` 类型（`intake_model`、`memory_model` 等），**没有持久化**，调用方传参 |

### A3. 设计

**通用 OAuth 流程**：

- 新路由 `/api/pi/oauth/:provider/login|status|logout|respond`，`:provider` 必须在 Pi SDK 报告"支持 OAuth"的列表里。
- 流程沿用朱雀 `models.ts` 的做法：SDK 要展示链接或设备码时记入登录会话的事件；要用户输入（授权码、粘贴回调 URL）时挂起，等网页经 `respond` 提交。用户输入只经过内存交给 SDK，不进日志、不回显。
- 登录会话 10 分钟过期；同一 provider 同时只有一个进行中的登录。
- 旧的 `/api/pi/oauth/openai-codex/*` 保留为别名，转发到新路由（兼容窗一个正式版本，之后按 ADR-XW-0001 第 6.2 节删除）。
- `codex_login` 复用方式保留不变。

**从本机 Pi 导入**：

- `POST /api/pi/credentials/import-local-pi`：读 `~/.pi/agent/auth.json`（只读），逐个 provider 复制到玄武的 `auth.json`；玄武已有的 provider 不覆盖；返回导入了哪些、跳过了哪些。
- 只在本机部署（Mac mini）上可用；远程访问时返回 403。
- 记审计，不记凭据内容。

**按用途分模型**：

- 新设置 `pi.model_policy`：

```jsonc
{
  "chat": { "provider": "anthropic", "model": "…" },  // 必填，其余回落到它
  "triage": null,
  "memory": null,
  "brief": null,
  "notification": null
}
```

- 读取函数 `resolveModelFor(purpose)`；TD-1 分拣、TD-4 记忆整理、TD-6 简报与通知改写都经它取模型。
- 换模型只改玄武的设置，不写回任何 Pi 配置文件。

### A4. 步骤

| 步 | 内容 | 验收 |
| --- | --- | --- |
| L1 | `pi.model_policy` 与 `resolveModelFor` | 回落规则单测 |
| L2 | 通用 OAuth 路由与登录会话；旧路由别名 | 用 SDK 的假 provider 跑通链接、设备码、输入三种交互 |
| L3 | 本机 Pi 导入 | 不覆盖已有；远程 403 |
| L4 | 前端"模型与登录"页（TD-5） | — |

### A5. 实施记录（L1–L3）

| 位置 | 内容 |
| --- | --- |
| `pi/runtime/modelPolicy.ts` | `pi.model_policy`（存 `app_preferences`）读写、校验、`resolveModelFor(db, purpose)`，返回 `{ provider, model, purpose, source }` |
| `http/pi/piModelPolicyApi.ts` | `GET/PUT /api/pi/model-policy`；托管执行者写入 403；审计 `model_policy_updated` |
| `pi/inbox/triageModel.ts` | 分拣模型默认经 `resolveModelFor(db, "triage")` 取（TD-1） |
| `http/pi/piOAuthApi.beginLogin.ts` | 通用登录会话：events、挂起输入、`respond`、超时与重开 |
| `http/pi/piOAuthApi.status.ts` | 状态、provider 列表、退出 |
| `http/pi/piLocalPiImportApi.ts` | `POST /api/pi/credentials/import-local-pi` |

与上文的偏离或补充：

1. **旧路由别名**：`/api/pi/oauth/openai-codex/*` 与 `/api/pi/oauth/:provider/*`（`provider = openai-codex`）本来就是同一个 URL，所以不另做转发，由通用路由直接处理。兼容只体现在两点：响应里多带旧字段（`credential_source`、`pi_oauth`、`codex_login`），以及请求体不带 `interactive: true` 时，openai-codex 的 select（选登录方式）自动选第一个默认项（旧网页答不了 select）。新网页传 `interactive: true`。兼容窗结束后（ADR-XW-0001 第 6.2 节）删掉这两点。
2. **新增 `GET /api/pi/oauth/providers`**：列出 SDK 报告支持 OAuth 的 provider（名称、订阅名、是否已配置、登录状态），给 L4 页面用。不支持 OAuth 的返回 400，不存在的返回 404。
3. **登录会话**：`login` 最多等 15 秒，等到第一个交互（链接、设备码、输入）或流程结束就返回，之后网页轮询 `status`。`respond` 的请求体是 `{ prompt_id, value }`：prompt 过期返回 409，select 的值不在选项里返回 400。回答只记一条 `provider_oauth_prompt_answered` 审计，不记内容。状态值沿用旧的 `idle | pending | authenticated | error`。会话超时、重开或退出时，挂起的输入一起撤掉。
4. **chat 回落与同步**：没保存过策略（或 chat 缺失）时，chat 取 PI Supervisor 的 `model_provider/model_id`，老数据不用迁移。保存策略时 chat 同步写回 Supervisor（现有对话运行时继续从那里取模型）；经 `PATCH /api/pi/supervisor` 改模型时，已保存策略里的 chat 也跟着改，两处不会分叉。存储里的坏数据按未设置处理。
5. **调用方接入**：本次只接入分拣（TD-1）。记忆整理（TD-4）、简报与通知改写（TD-6）落地时调用 `resolveModelFor(db, "memory" | "brief" | "notification")`。
6. **导入范围与"本机"判定**：只导入 `auth.json`，不复制 `models.json`（朱雀会顺带复制，玄武的 provider 设置有自己的接口）。返回结果另有 `invalid`（源文件里无法识别的条目，只列 provider 名）。"本机"指请求方地址是 loopback。经 Web 网关转发时取网关注入的对端地址，这个头只在直接对端是 loopback 时才信任。拿不到对端地址时按远程处理（403）。源目录默认 `~/.pi/agent`，测试可以注入。
7. **开发模式下的"本机"判定**：`dev.sh` 经 Vite 代理转发，后端看到的对端总是 127.0.0.1，而 Vite 默认监听 `0.0.0.0`，所以开发模式下局域网访问也会被当成本机。生产经 Web 网关，不受影响。开发时如需限制，用 `FRONTEND_HOST=127.0.0.1`。

### A6. 实施记录（L4 前端）

| 位置 | 内容 |
| --- | --- |
| `frontend/src/pages/PiSubscriptionLoginPanel.jsx` | 订阅账号登录面板（设置页与首次引导共用）：选服务商（来自 `GET /api/pi/oauth/providers`）；按会话 events 展示授权链接、设备码、进度；按 prompt 展示选择按钮或输入框（`secret` 用密码框），经 `respond` 提交；退出登录；从本机 Pi 导入 |
| `frontend/src/pages/piSubscriptionLogin.js` | `pi-oauth` 连接标记、事件整理、状态文案 |
| `frontend/src/pages/PiModelPolicySettings.jsx`、`piModelPolicy.js` | 设置页"按用途分模型"：对话一行只读（取上方默认模型）；分拣、记忆整理、简报、通知改写可选"跟随对话模型"或"单独指定"（服务商 + 模型 ID） |
| `frontend/src/pages/command-center/OnboardingSupervisorConnection.jsx` | 首次引导的"订阅账号登录"换成同一个面板；`firstDeliverySetup.js` 的已保存连接自检认识非 Codex 的订阅连接 |
| `backend-ts/src/http/pi/piProviderSettingsApi.*` | `test-connection` 与 `models` 接受 `auth: "oauth"`：非 Codex 的订阅 provider 读玄武的订阅凭据，模型取 SDK 目录 |

L4 的取舍：

1. **两种订阅连接**：openai-codex 沿用原来的 `openai-codex-responses` 连接，保留"复用 Codex 登录"。其他 provider 用前端标记 `pi-oauth`：不写模型连接配置（`models.json`），保存时只把 Supervisor 的默认模型设成该 provider 的 SDK 内置模型，凭据就是订阅登录存进玄武 `auth.json` 的那份。如果同一 provider 另外保存过 API Key 连接，运行时以 API Key 为准。
2. **登录交互**：网页发起登录时带 `interactive: true`，所以 openai-codex 的"浏览器 / 设备码"选择也交给用户（无头部署可以选设备码）。面板里全是 secondary 按钮，页面主操作仍是"保存并设为默认"（单点强调）。
3. **阶段顺序**：设置页"玄武助手"改为三段：01 连接助手模型、02 按用途分模型、03 助手偏好。
4. **已知遗留（与本次无关）**：980px 宽度下，设置页"连接助手模型"的主列只有约 270px，"保存后，玄武助手会使用…"这行提示被挤成竖排。改动前后测得的宽度相同，留给后续的布局整理。

---

## B. 技能：知识型与可执行两类并存

### B1. 目标

1. 技能库里明确区分两类：**知识型**（只是一份说明书，Pi 只能读）和**可执行**（ADR-0058 的 runtime，带 handler 与 capability 门禁）。分开命名、分开展示。
2. 迁入朱雀的知识型技能导入：从本机 Claude Code、Codex、Pi 的 skills 目录选择导入，只拷文字。
3. 不把技能列表全量塞进提示词：对话只注入当前相关的少数几个，分拣不注入。

### B2. 现状（已核 / 待核）

| 能力 | 玄武现状 |
| --- | --- |
| 技能库 | `skills/managedStore.ts`：`<数据目录>/skill-library`，来源 `local` / `git` / `inline`，带 revision 与 digest，范围 `instance` / `project`，可启停 [已核] |
| 可执行 | `skills/runtime*`、`runtimeManifest.ts`：有 runtime manifest 的技能走 0058 的 handler 与 capability gateway [已核] |
| 读取 | `pi/tools/skillLibraryTools.ts`：`skill_list`、`skill_read`（经 `readLibrarySkillResource`，按库内路径读）[已核] |
| 注入 | `skills/promptContext.ts` `buildSkillPromptContext`：按请求的 intent 与授权来源选出注入的技能摘要并记审计 [已核]。对话会话在没有 intent 时会注入全部已启用技能的摘要，并把它们全部交给 Pi SDK 加载 [已核，2026-11-11 用户决定去掉 K2 的 5 个上限] |
| 导入 | 无从本机 agent 目录导入的流程 |

现状里，没有 runtime manifest 的技能实际上已经是"知识型"，只是没有在模型和界面上区分。

### B3. 设计

**分类**：

- 不加存储字段，由是否存在 runtime manifest 推导：`kind = executable | knowledge`，列表接口返回该字段。
- 页面分两个区块：知识型（朱雀的技能页交互）、可执行（现有 `SkillsRuntimePanel`）。
- 知识型技能被 `skill_read` 读取时，只能读技能目录内的文字文件；路径越出目录、非文字文件一律拒绝。

**导入（知识型）**：

- 扫描来源（只读）：`~/.claude/skills`、`~/.codex/skills`、`~/.pi/agent/skills`，以及项目目录下的 `.claude/skills`（按项目范围导入）。
- 列出候选：名称、描述（取 `SKILL.md` 头部）、来源、文件数，已导入的标"已导入"，源有更新的标"有更新"。
- 用户逐个选择导入；导入时只复制 `.md`、`.txt`、`.yaml`、`.yml`、`.json`，单文件 ≤ 256KB，整个技能 ≤ 2MB；脚本、二进制、隐藏文件全部丢弃，丢弃清单展示给用户。
  - **2026-11-18 修订（ADR-XW-0101，用户同意）**：脚本（按扩展名）与 `LICENSE` / `NOTICE` 等无扩展名说明文件改为随技能导入，同样要求 UTF-8 文字、≤ 256KB、过秘密扫描；脚本装进不可变技能目录并可执行，由玄武经 `host_shell` 运行，非只读命令仍要批准。二进制、隐藏文件、符号链接、依赖目录仍丢弃。导入哪些仍由用户逐个选择。
- 复制前做秘密扫描（复用 `redactSensitiveText` 的规则），命中的文件拦下，用户改掉源文件后才能导入。
- 导入后作为 `inline` 来源的托管技能（带 digest），范围默认 `instance`。
- 带 runtime manifest 的源技能**不能**经这个流程导入成可执行技能；导入时去掉 manifest，作为知识型导入，并提示"可执行版本需按 0058 的流程安装"。

**注入**：

- 2026-11-11 用户决定去掉对话注入 5 个技能摘要的上限。对话及项目管理周期注入全部已授权、允许模型调用的技能摘要，按 intent 与触发规则排序。每个技能的摘要、描述和触发说明超过 300 字时截取前 300 字并加「…」，审计日志沿用更严格的 180 字截断。
- 分拣：不注入任何技能（ADR 2.5 第 4 条）。
- 简报、通知改写：不注入。

**长期**：两类是否合并成一类，等阶段 A 用过之后再定（ADR 第 6 节）。

### B4. 步骤

| 步 | 内容 | 验收 |
| --- | --- | --- |
| K1 | 分类字段与 `skill_read` 的知识型读取限制 | 越界路径、非文字文件被拒的测试 |
| K2 | 全量注入已授权且允许模型调用的技能，截断摘要文字 | 提示词快照测试 |
| K3 | 导入扫描、候选、复制、秘密拦截 | 脚本被丢弃、秘密被拦的测试 |
| K4 | 前端技能页分区与导入（TD-5） | — |

### B5. 实施记录（K1–K3 后端）

| 位置 | 内容 |
| --- | --- |
| `skills/skillKind.ts` | `SkillKind`、文字文件扩展名白名单、`isKnowledgeTextPath`、严格 UTF-8 解码 |
| `skills/registry.ts` | `SkillMetadata.skill_kind`；`resolveSkillEntry` 同时返回文件与元数据 |
| `skills/libraryService.ts` | `skill_use` 读取（`readLibrarySkillResource`）对知识型技能的限制；`skill-library` 列表的 `installed` 与 `discovered` 都带 `skill_kind` |
| `skills/promptContext.ts` | 授权集合与注入集合分开，取消注入数量上限，摘要文字截断，按用途过滤 |
| `skills/localImport.ts` | 扫描候选、筛选复制、秘密拦截、安装或更新为 inline 托管技能、审计 `skill_local_imported` |
| `skills/managedSource.ts`、`managedTypes.ts` | inline 来源增加 `files`（SKILL.md 以外的文字文件）与 `origin`（导入来源与 digest） |
| `http/settings/skillLibraryApi.ts` | `GET /api/pi/skill-library/local-import`（候选）、`POST /api/pi/skill-library/local-import`（导入） |

与上文的偏离或补充：

1. **字段名用 `skill_kind`，不用 `kind`**：注册表与 `/api/pi/skills` 里的 `kind` 已经表示 runtime manifest 的 `intake | domain`，`SkillsRuntimePanel` 在用。新字段 `skill_kind = executable | knowledge`。推导规则："有**有效** runtime manifest"才算可执行；manifest 无效的按知识型处理（读取限制更严，不会放宽）。
2. **`skill_read` 即 `skill_use`**：玄武里读取技能说明与资源的工具叫 `skill_use`。知识型技能经它读取时：路径先按字面判越界（不存在的越界路径也报 400），再要求每段都不是隐藏文件、扩展名在 `.md .txt .yaml .yml .json` 内，内容须是合法 UTF-8 且不含 NUL。可执行技能沿用原规则。
3. 2026-11-11 用户决定取消 K2 的 5 个技能注入上限。`buildSkillPromptContext` 的 `authorized_skill_ids` 表示已授权且找得到的全部技能，`injected_skill_ids` 表示经过用途和模型调用许可过滤后注入的全部技能，`omitted_skill_count` 保留且恒为 0。`skill_use` 与技能库列表的"实际生效"按 `authorized_skill_ids` 判断。Pi SDK 资源加载器加载注入的技能。排序：项目/Issue 显式请求的 intent（按请求顺序）→ 可选的 Jev → 与 `query` 的触发词匹配度 → id；`disable-model-invocation` 的不进提示词。`query` 入参已就绪，但对话会话的系统提示词在第一条消息之前生成，目前调用方不传。`promptProfile` 不是 `chat` / `manager_cycle` 时一律不注入；分拣（TD-1）本来就不经过技能注入，测试固定了这一点。
4. **导入（K3）的来源与接口**：只按"来源 + 目录名"导入，不接受任意路径；目录名不含 `/`、`\`，且必须是扫描到的直接子目录（允许指向目录的符号链接，技能内部的符号链接一律丢弃）。接口只允许本机访问（与 A3 的本机 Pi 导入同一判定），远程 403。导入后的状态：同一范围内有从同一目录导入的同名技能且 digest 相同为"已导入"，不同为"有更新"，再次导入走 update（保留旧版本）；同名但不是从这个目录导入的拒绝（409）。
5. **丢弃与拦截规则**：丢弃隐藏文件/目录、符号链接、脚本（按扩展名）、非白名单扩展名、非 UTF-8 内容、单个超过 256KB 的文件、`node_modules` 等依赖目录、根目录 `manifest.json`（runtime manifest，同时返回"可执行版本需按 0058 的流程安装"提示）。白名单内的文件合计超过 2MB 时整个技能不能导入。秘密扫描用 `redactionRegistry` 的**秘密值**规则（私钥、Bearer、`XXX_KEY=值`、云厂商与 GitHub 令牌、JWT）和已登记的秘密，加上凭据文件名（`auth.json`、`credentials.*` 等）；没有用 `redactSensitiveText` 里"token is …"这类自然语言短语规则，那条对技能说明误报太多。命中的文件列在 `blocked`，整技能拒绝导入，直到源文件改掉。
6. **存储**：导入的技能是 `inline` 来源，`content` 是 SKILL.md，其余文字文件放在 `files`，`origin` 记来源与筛选后文件的 digest。`files` / `origin` 只能由导入流程生成：`skill_install` 工具与安装接口的 schema 不接受这两个字段；对外返回的 `source` 不含 `content` 与 `files`。带 `files` 的 inline 来源 SKILL.md 上限放宽到 256KB（与导入单文件上限一致），普通 inline 仍是 128KB。
7. **K4（前端分区与导入页）**：2026-11-03 按 TD-5 F9 完成，实现说明见 TD-5 第 10 节"F9 实现说明"。

## 待决

- [x] 2026-11-11 用户决定去掉对话注入 5 个技能摘要的上限，改用每技能摘要文字截断。
- [ ] 导入是否也支持 git 来源的知识型技能（现有库已支持 git 来源，可能不需要另做）。
