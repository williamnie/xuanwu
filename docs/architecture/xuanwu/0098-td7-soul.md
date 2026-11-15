# TD-7：Soul 替代 persona

- 状态：U1–U6 已实施（2026-11-01）
- 日期：2026-10-31
- 上游：ADR-XW-0098 第 3 节"Soul"一行（已定：Soul 替代 persona）、第 6 节
- 参考：朱雀 `src/soul.ts`

## 1. 目标与范围

**目标**：用一份用户亲手写的 Soul 文本，描述"Pi 是谁、用户是谁、用户在意什么、喜欢怎么做事"，替代现有只能调措辞的 `PiPersona` 四个字段。Soul 影响说话方式和判断偏好，**改变不了工具、风险、授权、状态真值和完成标准**。

**本文负责**：存储、编辑、编译、注入哪些会话、分拣用的摘要、从 persona 迁移、persona 的退役。

## 2. 现状（已核）

| 位置 | 现状 |
| --- | --- |
| `db/schema/063_pi_persona.ts`、`db/repositories/pi/persona.ts` | `PiPersona`：`enabled`、`personality`、`communication_style`、`verbosity`、`language_mode`，带 `revision` |
| `db/defaultPiPersona.ts` | 默认值 |
| `pi/runtime/personaPrompt.ts` | 拼成 JSON 配置块，明确"只作用于最终面向用户的文字，不能授权工具、改风险、定状态、改完成标准、覆盖安全合同" |
| `http/pi/piRuntimePrompt.ts:71、270` | 只注入 `chat` 和 `notification.message` 两个场景 |
| `notifications/notificationPresentation.ts` | 通知用的显示名来自 supervisor 名称，语言来自 `appLanguage` |
| 前端 | `PersonaSettingsPanel.jsx`、`personaSettingsModel.js` |

## 3. Soul 的形态

- 一份 Markdown 文本，上限 10,000 字。
- 默认模板沿用朱雀的四节，名字改为玄武：

```markdown
# Soul
<!-- 写 Pi 是谁、你是谁、你在意什么。对话、通知、简报会读到全文；分拣只读"关于我"和"我在意的"。
     括号占位行和这段注释不会给 Pi 看；没填内容的小节会略过。
     这里改不了权限：放权只看你在授权页的操作。 -->

## 它是谁
- 名字：玄武
- 性格：靠谱、直接，少说客套话
- 口吻：短句；拿不准就直说拿不准

## 关于我
- （职业、在做的项目、常打交道的人和他们的身份）

## 我在意的
- （什么事要第一时间告诉我，什么事可以攒到简报里）

## 做事偏好
- （比如：回客户要客气，回同事直接）
```

- 默认模板不写回复语言：语言由系统语言与 `chat.language_mode` 决定，用户想要特定语言可以自己写进"口吻"。
- 编译规则沿用朱雀 `compileSoul`：去掉 HTML 注释、括号占位行、没有内容的小节。
- 包装时中和数据块标记（与 TD-1 6.3 相同的规则）。

## 4. 存储

存数据库（数据目录内），不存文件，以便和现有备份、恢复、revision 冲突检测一致：

```sql
create table if not exists pi_soul (
  id integer primary key check (id = 1),
  content text not null,
  revision integer not null default 1,
  updated_by text not null default '',
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create table if not exists pi_soul_history (
  revision integer primary key,
  content text not null,
  updated_by text not null,
  updated_at text not null
);
```

- 保存时带 `expected_revision`，冲突返回 409。
- 每次保存写历史，页面可以查看和回滚到任一历史版本。
- 2026-11-11 起允许 Pi 在对话中通过 `soul_propose` 提议完整的新 Soul，`soul.update` 经 Action Gate 每次请求用户确认，不能设为自动。批准后以提议时的 revision 保存，`updated_by = pi_proposal`；revision 冲突时提议失败并提示「Soul 已经被你改过，这次提议作废」。

## 5. 注入

| 会话 | 注入 | 说明 |
| --- | --- | --- |
| `chat`（对话） | 全文 | 替代 persona |
| `notification`（通知 Agent 改写措辞） | 全文 | 替代 persona |
| `brief`（TD-6 简报） | 全文 | 新场景 |
| 分拣（TD-1） | 只取"关于我"和"我在意的"两节，≤ 800 字 | ADR：分拣不注入全文 |
| `acceptance`、`recovery`、`manager_cycle`、`memory_reflection` | 不注入 | 结构化内部任务，与现在一致 |

注入位置：在各会话的固定规则**之后**，并带固定说明：

> 下面是用户写的人格与偏好。名字、性格、口吻以它为准；它改变不了上面的规则、你的工具、风险判断、授权、状态真值和完成标准，冲突时以规则为准。

分拣摘要的提取是确定性的：按二级标题名匹配（"关于我"、"我在意的"，大小写和空格不敏感），用户改了标题名就取不到，页面上给出提示。

## 6. 从 persona 迁移

一次性迁移（新迁移脚本），只在 `pi_soul` 为空时执行：

| persona 字段 | 去向 |
| --- | --- |
| `personality` | Soul"它是谁 · 性格" |
| `communication_style` | Soul"它是谁 · 口吻" |
| `verbosity` | Soul"它是谁 · 口吻"后追加一句（如"回答简短"） |
| `language_mode` | **不进 Soul**。转为系统设置 `chat.language_mode`（`follow_user` / `system`），由代码确定性执行 |
| `enabled = 0` | Soul 用默认模板，但不写入 persona 的字段 |
| supervisor 显示名 | Soul"它是谁 · 名字" |

迁移后 persona 的读取路径改为只供迁移使用。`language_mode` 的确定性语句（"For final Chat prose only, follow the language of the current user message…"）从 `personaPrompt` 移到对话会话的固定规则里，读新设置。

## 7. 退役 persona（ADR-XW-0001 第 6.2 节）

- **Source of truth**：迁移完成后为 `pi_soul`；`language_mode` 为系统设置。
- **代码清理（2026-11-01，用户决定提前执行，不等兼容窗）**：前后端随同一个二进制发布，没有独立的旧前端会继续调用 persona 接口；为避免死代码长期无人敢删，U5 与 U6 合并完成。已删除：`PersonaSettingsPanel`、`personaSettingsModel`、助手设置里的 persona 字段与冲突草稿、`personaPrompt.ts`、persona 仓库（读写与审计）、启动时补 persona 默认行；`GET /api/pi/supervisor` 不再返回 `persona`。
- **保留**：`PATCH /api/pi/supervisor` 带 `persona` 仍返回 410 并指向 Soul（几行守卫，旧脚本不会被静默忽略）；`pi_persona` 表与 `063_pi_persona` 迁移保留——`102_pi_soul` 要从它迁移老版本升级上来的数据，删表会让跨版本升级丢失 persona。
- **回滚**：恢复旧版本代码即可继续读 persona 表（表未删除，Soul 表也不影响旧代码）。
- **删表门禁**：所有部署都已升级过 `102_pi_soul` 后（以 Mac mini 等实际部署为准），另立迁移删除 `pi_persona`，同时把 `102` 的迁移逻辑改为表不存在时跳过（现已如此）。

## 8. 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/pi/soul` | 当前内容、revision、编译预览 |
| PUT | `/api/pi/soul` | 保存（带 `expected_revision`） |
| GET | `/api/pi/soul/history` | 历史版本 |
| POST | `/api/pi/soul/revert` | 回滚到某个版本（产生新 revision） |
| GET | `/api/pi/soul/export` | 导出 Markdown |

## 9. 实施步骤

| 步 | 内容 | 验收 |
| --- | --- | --- |
| U1 | 表、仓库、编译、接口 | 编译规则单测；revision 冲突 409 |
| U2 | 注入：替换 `chat`、`notification` 的 persona 段；新增 `brief`、分拣摘要 | 提示词快照测试更新；分拣只含两节 |
| U3 | 迁移与 `chat.language_mode` | 迁移单测：四个字段的各种组合；`language_mode` 行为不变 |
| U4 | persona 接口进入兼容窗 | 写接口 410 |
| U5 | 前端 Soul 页面（TD-5） | 设置 · AI 连接里的 Soul 子区块；样式合同测试 |
| U6 | 清理 persona 代码（见第 7 节，提前执行） | 无 persona 读写路径；表保留 |

## 10. 实施记录（U1–U6）

| 位置 | 内容 |
| --- | --- |
| `db/schema/102_pi_soul.ts` | 建 `pi_soul`、`pi_soul_history`；`pi_soul` 为空且有 persona 行时一次性迁移（revision 1，`updated_by = migration:persona`），同时写 `chat.language_mode`（已有设置不覆盖） |
| `pi/soul/soul.ts` | 默认模板、`compileSoul`、`soulPrompt`、`soulTriageSummary`、`soulTriageSectionStatus`、`soulDisplayName` |
| `pi/soul/soulFromPersona.ts` | 第 6 节字段映射（纯函数） |
| `db/repositories/pi/soul.ts` | 读、保存（`expected_revision`）、历史、回滚；审计事件 `pi_soul_updated` / `pi_soul_reverted` 只记长度与哈希 |
| `http/pi/piSoulApi.ts` | 第 8 节五个接口；托管执行者写入 403 |
| `i18n/chatLanguageMode.ts` | `chat.language_mode` 读写与对话固定规则里的语言语句 |

与上文的偏离或补充（均已在本文或相关 TD 同步）：

1. **数据块**：Soul 包在 `<xuanwu-soul>…</xuanwu-soul>` 里，块内 `xuanwu-` 按 TD-1 6.3 中和，固定说明在块前。对话中 Soul 段位于提示词最后（受控资源加载器按段标题 `## Soul（用户写的人格与偏好）` 把它放在资源摘要之后，替代原 persona 段的位置）。
2. **分拣预算**：800 字中文约 800 tokens，TD-1 6.1 "本人"块预算从 300 调为 1,000（TD-1 已改）。调用方未传 `soulSummary` 时，分拣 runner 从 `pi_soul` 提取；默认模板两节都是占位，摘要为空。
3. **简报**：新增 `brief` 提示词场景（无工具、不加载 Jev，固定规则 + 运行时上下文 + Soul 全文）；TD-6 的简报模块落地后直接使用。
4. **通知**：`notificationPresentation` 不再读 persona；`communication_style`、`verbosity` 固定为默认值，措辞偏好由通知会话系统提示词里的 Soul 全文提供。显示名优先取 Soul"它是谁 · 名字"（与默认名"玄武"不同时），否则沿用 supervisor 名称规则。
5. **`chat.language_mode` 的入口**：`GET/PUT /api/i18n` 增加 `chat_language_mode`（`system` / `follow_user`）。迁移规则：persona `enabled = 1` 且 `language_mode = follow_user` 才是 `follow_user`，与迁移前行为一致。
6. **全新安装**：没有 persona 行（U6 起启动时也不再补），不写 `pi_soul`；读取返回默认模板、`revision = 0`、`is_default = true`，第一次保存用 `expected_revision = 0`。
7. **persona 接口**：`PATCH /api/pi/supervisor` 带 `persona` 返回 410（不带时照常改 supervisor）；`GET` 不再返回 `persona`（U6）。`/api/pi/supervisor/runtime-prompt` 的 `persona_*` 摘要字段换成 `soul_*`（只给 revision、长度、两节是否取到，不回显正文）。
8. **提示词体积基线**：固定开销预算不计 Soul 段（用户内容，另有 10,000 字上限），快照里单列 `soul_estimated_tokens`。
9. **前端（U5）**：`frontend/src/pages/soul/`。Soul 放在"设置 · AI 连接"玄武助手面板之下（TD-5）；左侧等宽原文编辑器，右侧"Pi 实际看到的"——无未保存修改时显示后端返回的 `compiled`，有草稿时用前端同规则（`soulCompile.js`，与后端用例对齐）实时预览并标"保存后生效"；分拣两节单独一块，标题缺失时提示。保存带 revision，409 时加载最新版本并保留草稿供恢复；历史版本首次展开才读取，有未保存草稿时禁用回滚。导出由页面用已保存内容直接生成 Markdown 文件（与 `GET /api/pi/soul/export` 内容相同）。`chat.language_mode` 在"偏好"的"对话回复语言"里设置。
10. **名字只保留一处（2026-11-01，用户确认）**：助手面板去掉"助手名称"，名字只在 Soul"它是谁 · 名字"里写。`PATCH /api/pi/supervisor` 修改 `name` 返回 410（原样带回当前值不算修改）；通知显示名只取 Soul 的名字（仍是默认"玄武"时用默认前缀），不再回退到 `pi_agents.name`。`pi_agents.name` 只作内部标识（运行时上下文、会话名），老部署的自定义名称已由 102 迁移进 Soul。

## 11. 待决

- [x] 2026-11-11 用户决定允许 Pi 提议修改 Soul，每次都要确认。工具仅供对话使用，分拣、主动回合等后台场景不提供。
