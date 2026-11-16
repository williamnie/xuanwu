# TD-9：记忆页面与导入

- 状态：Draft
- 日期：2026-10-31
- 上游：ADR-XW-0098 第 3 节"记忆"一行（页面、分层展示、导入筛选迁自朱雀）；TD-4（存储与权威等级）；TD-3 第 8 节（受管记忆）
- 参考：朱雀 `src/memory-import.ts`、`web/src/pages/Memory.tsx`、`ImportMemory.tsx`

## 1. 目标与范围

1. 以朱雀的记忆页为准改造玄武的 `PiMemoryPanel`：按事实 / 情景 / 程序分层浏览，看得清每条记忆的权威等级和来源，能确认推断记忆、撤销放权规则、导出 Markdown。
2. 迁入朱雀的"导入记忆"：从本机 Codex、Claude Code 的记忆目录扫描候选，用户逐条筛选后入库。

存储真值仍是玄武的 `pi_memory_items`（authority / scope / revision），本文只做读写入口和导入。视觉按 `docs/design-system/` 实现（TD-5 统一说明）。

## 2. 现状（已核）

| 能力 | 玄武现状 |
| --- | --- |
| 页面 | `frontend/src/pages/PiMemoryPanel.jsx`：列表、启用 / 停用计数、手动补充、保存、Pin、启用 / 停用；状态行显示 layer、scope、出现次数 |
| 接口 | `http/pi/piMemoryApi.ts`：列表、创建、批量、编辑、删除、启用、停用、Pin、遗忘、历史；按类型批量操作（`typed-memory/*`、`lifecycle-memory/*`、`history-memory/*`）；审核队列相关接口已退役（410） |
| 导入 | 无 |
| 导出 | 无 |

## 3. 记忆页

### 3.1 结构

```
记忆
├─ 顶部：搜索框；筛选：层（事实 / 情景 / 程序）、权威（我说的 / 推断的 / 经验 / 旧记录）、
│        范围（全局 / 项目 / 人 / 会话）、状态（生效 / 已停用 / 已过期）；"待确认 N"快捷筛选
├─ 列表：每条一张卡片
└─ 侧栏 / 抽屉：选中记忆的详情与历史
```

### 3.2 卡片内容

| 元素 | 内容 |
| --- | --- |
| 正文 | 可内联编辑（受管记忆除外） |
| 层 | 由 kind 推导（TD-4 4.2） |
| 权威 | `user_explicit` → "我说的"；`evidence_backed` → "经验"；`source_inferred` → "推断"；`advisory` → "旧记录" |
| 来源 | `source_inferred`：来源插件 · 会话名 · 日期，点开跳到 Inbox 会话的对应消息；`evidence_backed`：issue / run 链接；导入的：原文件路径；受管记忆：放权规则 |
| 范围 | 全局 / 项目名 / 人 / 会话名 |
| 其他 | 出现次数、最近出现时间、到期时间（有的话） |

### 3.3 操作

| 记忆类型 | 可用操作 |
| --- | --- |
| `source_inferred` | 确认（可先编辑）、否决、停用、Pin |
| `user_explicit` / `evidence_backed` / `advisory` | 编辑、停用 / 启用、Pin、遗忘 |
| 受管记忆（`managed_by = autonomy_rule`） | 只有"撤销"（调用 TD-3 规则接口），不能编辑、停用、遗忘 |
| 任意 | 查看历史（现有接口） |

批量：在筛选结果上"全部确认"（仅推断记忆，二次确认）和"全部停用"。

### 3.4 导出

- `GET /api/pi/memory/export?format=markdown&include_disabled=false`
- 按层分节，每条一行：正文 + 括号里的权威与来源。受管记忆单独一节"放权规则"。
- 不导出已遗忘的记忆。

## 4. 导入

### 4.1 来源与解析

| 来源 | 位置 | 解析（沿用朱雀解析器） | 映射到 kind |
| --- | --- | --- | --- |
| Codex 总结 | `$CODEX_HOME/memories/memory_summary.md` | 按 `## User Profile`、`User preferences`、`General Tips` 等小节切条目 | 偏好 → `user_preference`；建议 → `workflow` |
| Codex 手册 | `$CODEX_HOME/memories/MEMORY.md` | 按 `# Task Group` 分块，取 `User preferences`、`Reusable knowledge`、`Failures and how to do differently`；`applies_to: cwd=` 用来定项目；`## Task n` 丢弃 | 偏好 → `user_preference`；知识 → `workflow`；教训 → `workflow` |
| Codex 回顾 | `$CODEX_HOME/memories/rollout_summaries/*.md` | 每个文件一条 | `episode` |
| Claude Code | `~/.claude/projects/*/memory/*.md` | 一个文件一条，读 frontmatter 的 `type`；`MEMORY.md` 索引不导；项目路径从目录名还原 | `user` → `user_preference`；`feedback` → `workflow`；`project` → `decision`；`reference` → `project_fact` |

Codex 的 skills 目录不在这里导入，走 TD-8 的技能导入。

### 4.2 候选与状态

```sql
create table if not exists pi_memory_import_candidates (
  id integer primary key autoincrement,
  origin text not null,          -- codex | claude_code
  file text not null,
  section text not null default '',
  content_hash text not null,
  content text not null,
  suggested_kind text not null,
  project_hint text not null default '',
  status text not null default 'new',   -- new | imported | ignored | blocked
  block_reason text not null default '',
  memory_id text not null default '',
  scanned_at text not null,
  unique(origin, file, section, content_hash)
);
```

- 每次打开导入页时重新扫描源文件（只读，不写回）。源文件更新后，新内容的哈希不同，作为新候选出现；页面菜单显示待筛选数量。
- 已忽略的同一内容（同哈希）不再出现。
- 像秘密的内容（复用朱雀 `looksSecret` 与 `redactSensitiveText` 的规则）标 `blocked`，不能导入；用户改掉源文件后重新扫描才会变成 `new`。

### 4.3 导入入库

用户逐条（或多选）点"收进来"，可以先改正文和 kind：

- authority：`user_explicit`（用户逐条确认过），`authorized_by` = 用户，`source_type = import:<origin>`，`citation_*` = 原文件。
- scope：`project_hint` 能匹配玄武项目的工作目录时为 `project`，否则 `global`。
- `memory_key`：`import.<origin>.<内容哈希前 12 位>`。
- 经 `reusableMemoryRejection` 校验：新增来源 `user_import`，要求 `userAuthorized = true`，kind 必须在现有 7 种 + `person_fact` / `project_fact` / `episode` 范围内。
- 不经筛选直接批量入库的入口**不提供**（朱雀铁律：不能让别的 agent 的指令绕过用户进库）。

### 4.4 部署限制

扫描读取的是运行玄武那台机器的用户目录（Mac mini）。远程访问时接口仍可用，但页面提示"读取的是服务器上的目录"。

## 5. 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/pi/memory?category=&authority=&scope=&status=&q=` | 现有列表接口增加筛选参数与返回 `category` |
| POST | `/api/pi/memory/:id/confirm`、`/reject` | TD-4 |
| GET | `/api/pi/memory/export` | 导出 |
| POST | `/api/pi/memory/import/scan` | 扫描，返回候选 |
| GET | `/api/pi/memory/import/candidates?status=new` | 候选列表 |
| POST | `/api/pi/memory/import/candidates/:id/accept` | 收进来（可带编辑） |
| POST | `/api/pi/memory/import/candidates/:id/ignore` | 忽略 |

## 6. 实施步骤

| 步 | 内容 | 验收 | 依赖 |
| --- | --- | --- | --- |
| I1 | 列表筛选参数、`category`、导出 | 接口测试 | TD-4 M1 |
| I2 | 导入解析器（移植朱雀并补测试样本） | 每种格式的解析单测 | — |
| I3 | 候选表、扫描、忽略、秘密拦截 | 源更新后出现新候选；已忽略不再出现 | I2 |
| I4 | 收进来入库 | authority、scope、key 的测试 | I3、TD-4 M1 |
| I5 | 前端记忆页与导入页（TD-5） | — | I1、I4 |

## 6.1 I1–I4 实现说明（与上文的细化或偏离）

代码：`pi/memory/memoryImportSources.ts`（解析器与读源）、`pi/memory/memoryImport.ts`（候选、扫描、忽略、收进来）、`pi/memory/memoryExport.ts`（筛选与导出）、`http/pi/piMemoryPageApi.ts`（列表、导出、导入路由）、迁移 `104_pi_memory_import_candidates`。

- **列表筛选（I1）**：`category ∈ {fact, episode, procedure}`；`status` 取 `active`（未停用且未过期）、`disabled`、`expired`（未停用但 `expires_at` 已过）、`pending_review`（TD-4，同样排除已过期）；`q` 按空白切词，全部命中正文 / kind / key / 来源标签 / scope_id 才返回。非法的 `category` / `status` 返回 400。
- **导出（3.4）**：除事实 / 情景 / 程序三节外，kind 推不出层的旧记录放在"其他"一节；`include_disabled=true` 时停用的条目标"已停用"，已过期的标"已过期"。来源：受管记忆写"规则 <id>"，导入的写"导入自 <原文件>"，其余优先 `citation_label`，再 `citation_type:citation_id`，最后 `source_type`。
- **解析（4.1）**：
  - Codex `User Profile` 整段一条，映射 `user_preference`；`memory_summary.md` 里不认识的小节按建议处理（`workflow`），`What's in Memory` 不导。
  - Claude Code 没有或不认识 `type` 的文件归到"笔记"，kind 给 `project_fact`（导入时可改）。
  - `section` 带上分组名，便于在页面区分：Codex 为 `偏好 · <Task Group>`、`历史任务 · <标题>`；Claude Code 为 `用户画像 · <name>` 等。
  - `file` 存源文件的绝对路径；读不了的文件和原因随扫描结果返回（`sources[].errors`）。符号链接、目录、大于 1MB 的文件不读；回顾最多 500 个。
  - 用户目录取 `os.homedir()`（测试经路由上下文 `localSkillHomeDir` 注入，与 TD-8 技能导入共用）；Codex 目录取 `$CODEX_HOME`，未设置时为 `~/.codex`。
- **秘密拦截（4.2）**：朱雀没有 `redactSensitiveText`；实际采用朱雀 `looksSecret` 的规则，加上玄武记忆写入的 `containsSensitiveMemoryContent`（否则入库时也会被拒）。命中的候选标 `blocked` 并写 `block_reason`；被拦下的候选即使带着改过的正文也不能收，只能改源文件后重新扫描（内容哈希变化，作为新候选出现）。
- **候选合并（4.2）**：
  - 同一次扫描里，同来源、同内容（归一化空白后的 sha256）只保留第一条（`memory_summary.md` 常从 `MEMORY.md` 摘抄）。
  - "已忽略不再出现"按**来源 + 内容哈希**判断，不看文件和段落：内容挪到别的文件后仍保持忽略；收过的同理保持 `imported`。忽略时同来源同哈希的所有行一起标 `ignored`。
  - 源里已经没有的 `new` / `blocked` 行在扫描时删除；`imported` / `ignored` 行永久保留，作为用户的决定记录。
  - 已收进来的候选不能再忽略（去记忆页停用或遗忘）。
- **入库（4.3）**：
  - `authorized_by = manual_settings`（与 TD-4 确认接口及记忆页其他写入一致），`source_type = import:<origin>`，`source_id = 候选 id`，`citation_type = file`，`citation_id = 原文件绝对路径`，`citation_label = "<Codex|Claude Code> · <section>"`，`layer = long_term`，`confidence = high`。
  - scope：`project_hint` 等于某个本地玄武项目的 `cwd` 或在其下（取最长匹配）时为 `project`，否则 `global`（`scope_id` 为空）；远程项目（`node://`）不参与匹配。
  - `memory_key` 用**源文件里的原始内容**的哈希（编辑过正文也不变）；同 key 已有生效记忆时走 `rememberPiMemoryItem` 合并；同 key 已被遗忘或停用时被现有抑制规则拒绝。
  - `reusableMemoryRejection` 的 `user_import` 分支：要求 `userAuthorized = true`，authority 只能是 `user_explicit`，kind 在 7 种 + `person_fact` / `project_fact` / `episode` 内，key 必须匹配 `import.(codex|claude_code).<12 位 hex>`（`claude_code` 含下划线，不走通用 `validMemoryKey`），低置信度与敏感内容拒绝。**不套用"当前状态快照"规则**：内容由用户逐条看过；检索时 `retrievableMemoryContent` 仍会过滤快照。
- **接口（第 5 节）**：
  - `POST /import/scan` 返回 `{ sources, candidates（仅 new）, counts（按状态计数）, server_local }`；`server_local` 表示本次请求是否来自玄武所在机器，供页面在远程访问时提示"读取的是服务器上的目录"（4.4，接口不做本机限制）。
  - `GET /import/candidates?status=` 返回 `{ candidates, counts }`，`status` 默认 `new`，可取 `new | imported | ignored | blocked`。
  - `accept` 只接受 `content`、`kind` 两个字段，其他字段返回 400；重复收返回 409，被拦下的返回 400。
  - 列表路由连同筛选解析一起移入 `piMemoryPageApi.ts`（`piMemoryApi.ts` 原已超过 300 行预算）；路由契约测试补上 TD-4 漏登记的 `confirm` / `reject` 与本次新增路由。

## 6.2 记忆页前端（TD-5 F6）的偏离

完整说明见 TD-5 第 10 节 "F6 实现说明"。与第 3 节不同的地方：

- 详情与历史在卡片内展开，不用侧栏 / 抽屉；导入候选列表同样在页内展开。
- 推断记忆的来源只跳到消息页的对应会话并预选它，不定位到具体消息。
- 推断记忆不提供"只改正文不确认"的保存；编辑后点"改后确认"一并确认。
- 已 Pin 的记忆不显示取消 Pin（现有接口没有 unpin）。

## 6.3 多机器扫描（Issue #1075）

- 点击扫描时扫描中心本机与所有在线节点，节点调用 #1074 的 `scanNodeMemories`。离线、旧版本或单机失败记录在 `machines[].errors`，其他机器继续。
- 响应保留本机 `sources`，增加 `machines`。每项包含 `machine`、`machine_name`、`count`、`errors`、`truncated`，`count` 为该机器返回的原始候选数，跨机器去重后的总数见 `counts`。
- 迁移 128 添加 `machine`，历史行回填 `local`，唯一键收敛为来源与内容哈希。历史重复行优先保留 imported，其次 ignored，再按 id 保留最早行，保存已有用户决定。
- 联合扫描按本机优先、节点返回顺序合并，已有候选保留首次扫描机器与出处。候选接口增加 `machine_name`，本机显示「本机」，节点解析当前节点名，节点记录缺失时回退到 id。
- 成功且完整扫描的机器才清理消失的待筛选候选，失败、离线、结果截断时保留旧候选。同一数据库的扫描请求串行执行，数据库合并在一次事务内完成。
- 页面使用现有元数据与提示样式显示候选机器及逐机结果。继续由用户筛选导入，无定时导入。

## 7. 待决

- [ ] 是否也支持导入 Pi（`~/.pi/agent`）的记忆：朱雀没做，先不做。
- [ ] Claude Code `project` 类型映射为 `decision` 是否合适：它常是"项目当前在做什么"的状态，可能更适合 `project_fact`。导入时让用户可改。

## 自动导入补充（Issue #1076）

人工导入仍逐条确认后写 `user_explicit`。2026-11-15 用户选择为每晚自动导入建立专门分类；该路径写 `agent_memory_import / agent_memory / source_inferred`，原候选分类保留供追溯，次日早报确认。调度、去重、失败与确认保护见 [TD-4 §3.3](0098-td4-memory-authority.md#33-code-agent-自动导入issue-10762026-11-15-用户确认专门分类)。
