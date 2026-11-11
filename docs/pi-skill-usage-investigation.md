# 玄武的技能、MCP 与记忆：调查记录（R6.1 / T2 第 1 步）

- 日期：2026-11-10
- 基线提交：`4dd7a585`
- 方法：只读代码。没有连线上数据库，也没有调线上接口。路径相对 `backend-ts/src/`。
- 用途：给用户决定"给玄武装哪些武器"（R6.4）提供依据。

## 0. 先看结论

1. **浏览器工具到不了玄武手里。** 浏览器只读工具（`pi/tools/browserToolProvider.ts`）存在，但对话里直接挂载的外部只读工具只认 HTTP 类（`pi/tools/readOnlyRuntimeTools.ts:27` 的 `RUNTIME_READ_ONLY_PROVIDER_KINDS = {"http"}`）；`capability_search` 只搜已经挂上的工具定义（`pi/tools/capabilityTools.ts:142`），所以也搜不到。而且这个"浏览器"读的是环境变量 `XUANWU_BROWSER_SNAPSHOT_JSON` 里的快照，不是真浏览器。**玄武现在能联网的只有 HTTP 抓取一个网址。**

   > **2026-11-11 更正**：本条只说的是内置的快照式浏览器工具。11-10 晚上线 `host_shell`（`94d426c4`）后，玄武可以在中心机器上跑命令，用户已经给玄武装了 `chrome-use` 技能，经技能操作真实 Chrome。所以"玄武不能用浏览器"的结论已过时；待 `docs/status-review-2026-11-11.md` 3.4 的冒烟确认。内置快照工具是否删除另议。
2. **技能不是 86 个全给玄武。** 每回合只注入"已授权"的技能摘要，最多 5 个（`skills/promptContext.ts:56` 的 `MAX_INJECTED_SKILLS`）。授权来自：项目的 `default_skill_policy.allowed`、运行时或委派授权里的 `allowedSkillIntents`、技能库里被启用（managed enabled）的技能。手机对话没有绑定项目，只剩"技能库里被启用的"这一条来源。其余技能要玄武自己用 `skill_library_list` 查。
3. **MCP 现在只有一个服务 `jev-assist`**（11-10 线上数字）。MCP 工具不在对话的直接可用清单里，要先 `capability_search` 找到，再经 `capability_invoke` 或 `mcp_tool_call` 调用，每次写操作都过 Action Gate。
4. **使用记录早就有，只是没人统计。** 每次工具调用都写进 `pi_action_events`（`event_type = tool_call_audit`，见 `pi/actions/toolCallAudit.ts`）。R6.2 另外把"用了哪个技能、哪个 MCP"写进账本，方便玄武自己看。
5. **记忆每回合最多带 10 条、约 900 token**，按权威等级排序：用户明确说的 > 有证据的 > 推断的。分拣推断的记忆和对话里记下的记忆在检索时同等参与，只是权威等级不同。

## 1. 玄武在对话里怎么发现技能（T2 问题 1）

- **直接可用的工具**：`pi/tools/builtinToolRegistry.ts` 的 `CHAT_BOOTSTRAP_TOOLS`。技能相关的只有 `skill_use`（读一个已授权技能的完整说明或附带文本）。
- **按需发现**：`capability_search`（搜授权的工具注册表）和 `capability_invoke`（按搜到的 `tool_id` 和 `schema_hash` 调用），只在 `chat` 场景、且不是评审意图时附上（`pi/tools/piRuntimeTools.ts:219`）。技能管理工具（`skill_library_list`、`skill_inspect_source`、`skill_install`、`skill_manage`、`skill_verify`）要先搜到才能用。
- **提示词里的技能摘要**：`skills/promptContext.ts` 的 `buildSkillPromptContext`，只在 `chat` 和 `manager_cycle` 场景注入（第 57 行 `INJECTING_PROFILES`），最多 5 个，其余数量写在审计的 `omitted_skill_count` 里。

各场景的工具（按 `builtinToolRegistry.ts` 的 `runtimePolicy`）：

| 场景 | 工具来源 | 技能 | MCP |
|---|---|---|---|
| `chat` | `CHAT_BOOTSTRAP_TOOLS` + 能力搜索 + HTTP 只读 + R3/R4 新增的 7 个 | `skill_use`；其余要搜 | 要搜 |
| `chat`（评审意图） | `REVIEW_TOOLS` | `skill_list`、`skill_read` | 无 |
| `acceptance` | `ACCEPTANCE_TOOLS`（只读） | 无 | 无 |
| `recovery` | `RECOVERY_TOOLS`（只读） | 无 | 无 |
| `manager_cycle` | `MANAGER_CYCLE_TOOLS` | 注入摘要，无 `skill_use` | 无 |
| `memory_reflection` | 只有 3 个记忆工具 | 无 | 无 |
| `notification`、`brief` | 无工具 | 无 | 无 |
| `inbox_review`（R5） | 9 个只读工具 | 无 | 无 |

## 2. 手机上对玄武说话走哪个场景（T2 问题 2）

`POST /api/app/messages`（`http/app/appApi.ts:89`）→ `runPiConversationPrompt`，会话 id 固定为 `xuanwu-mobile`，场景 `chat`，来源 `runner_chat`（`http/pi/piConversationAuthorization.ts:72` 的 `runnerChatSource`：只有 `feishu-` 开头的会话是 `feishu_runner_chat`）。

| 能力 | 手机对话能不能用 |
|---|---|
| `skill_use` | 能，直接可用 |
| 浏览器工具 | **不能**（见第 0 节第 1 条） |
| HTTP 只读工具（抓一个网址） | 能，注册表里权限为 `read` 的 HTTP 工具直接挂上 |
| MCP 工具 | 能，但要先 `capability_search`；写操作按服务的审批模式过 Action Gate |
| R3 的 5 个全局只读工具、R4 的出卡和改卡工具 | 能 |

## 3. 技能和 MCP 有没有审计记录（T2 问题 3）

有。每次工具调用都写一行 `pi_action_events`：`event_type = 'tool_call_audit'`，`payload_json` 里有 `tool`（工具名）、`provider_id`（`runner-builtin`、`mcp-<服务 id>`、`skill-runtime` 等）、`status`、`input_summary.preview`（参数的脱敏前 512 字）。写入点在 `pi/actions/toolCallAudit.ts` 的 `recordToolCallAuditEvent`，调用方有 SDK 层（`http/pi/piSdkToolAudit.ts`）、能力调用（`pi/tools/capabilityTools.ts` 的 `recordTargetAudit`）、MCP（`pi/mcp/mcpToolCall.ts:129`）、技能运行时（`skills/runtime.tools.ts`）。

注意：同一次 MCP 调用可能在 SDK 层和 MCP 层各记一行；同一次 `capability_invoke` 会记一行 `capability_invoke`、再记一行目标工具。

统计用的 SQL（**只写，没有在线上执行**）：

```sql
-- 过去 7 天每个工具、每个来源被调用几次（含失败）
select json_extract(payload_json, '$.tool') as tool,
       json_extract(payload_json, '$.provider_id') as provider,
       json_extract(payload_json, '$.status') as status,
       count(*) as n
from pi_action_events
where event_type = 'tool_call_audit'
  and created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
group by 1, 2, 3
order by n desc;

-- 过去 7 天每个技能被 skill_use 读了几次（技能 id 在参数里）
select json_extract(json_extract(payload_json, '$.input_summary.preview'), '$.id') as skill_id, count(*) as n
from pi_action_events
where event_type = 'tool_call_audit'
  and json_extract(payload_json, '$.tool') = 'skill_use'
  and created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
group by 1
order by n desc;

-- R6.2 之后更简单：账本里的武器使用记录，每次真实调用一行
select kind, subject_ref, count(*) as n,
       sum(case when json_extract(detail_json, '$.ok') = 1 then 0 else 1 end) as failed
from pi_brain_events
where origin = 'weapon'
  and created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
group by kind, subject_ref
order by n desc;
```

第二条依赖参数预览是合法 JSON；参数超过 512 字被截断时会取不到 id，所以 R6.2 之后以第三条为准。

## 4. 技能接口那几个字段的含义（T2 问题 4）

来源：`http/pi/piSkillsApi.decoratedSkill.ts` 和 `skills/registry.ts`。

| 字段 | 取值 | 怎么来的 |
|---|---|---|
| `allowed_roles` | `["pi","executor"]` 或再加 `"human-approved"` | 按技能描述用正则猜（`skills/registry.ts:235`）：描述里出现 design、browser、figma、credential、deploy、publish、destructive 就加 `human-approved`。不是授权，只是标记 |
| `enabled` | true / false | 没被技能库禁用，并且（有运行时清单的技能）没有诊断问题、不是只有清单没有执行入口 |
| `availability_status` | `ready` / `blocked` / `disabled` | `disabled`：技能库里被禁用；`blocked`：有诊断问题，或是只有清单的领域技能；其余 `ready` |
| `missing_capabilities` | 工具授权名列表 | 技能声明需要的工具（`required_tools`）里，在当前工具注册表里找不到的那些 |

**"在玄武对话里能用"和 `availability_status = ready` 不是一回事**：还要满足第 1 节的授权条件（技能库启用或项目策略允许），并且只有前 5 个会进提示词。要知道线上 86 个里有几个对手机对话可见，需要看技能库的启用状态。这一步要读线上数据，本次没做；如果要做，可以在 Mac mini 上执行：

```bash
curl -s -H "Authorization: Bearer $(cat ~/.xuanwu/hub_auth_token)" http://127.0.0.1:3008/api/pi/skills \
  | jq -r '.skills[] | [.id, .source, .availability_status, (.enabled|tostring), .description[0:60]] | @tsv'
```

## 5. 新增一个 MCP 服务的完整步骤（T2 问题 5）

接口在 `http/pi/piMcpDiscoveryApi.ts`：

1. **登记**：`POST /api/pi/mcp/servers`，请求体 `{ id?, name, description?, transport: { … } }`。新服务的状态是 `configured`、`readiness = not_introspected`，默认未启用。也可以先 `POST /api/pi/mcp/discovery/scan` 扫本机已有的 MCP 配置，再从 `GET /api/pi/mcp/discovery/results` 里挑。
2. **探测能力**：`POST /api/pi/mcp/servers/:id/introspect`，读出它提供的工具和资源，写进 `pi_mcp_capabilities`。
3. **启用并选审批模式**：`PATCH /api/pi/mcp/servers/:id`，`{ enabled: true, approval_mode }`。审批模式三选一：`dangerous_only`（只有高风险写操作要批）、`every_write`（每次写都要批）、`read_only`（拒绝所有写）。改传输方式或停用时会撤销已有的"以后都这样"授权。
4. **逐个能力开关**：`PATCH /api/pi/mcp/capabilities/:id`。
5. **之后的调用**：玄武用 `capability_search` 找到，经 Action Gate 调用；"批准并以后都这样"会生成一条项目级授权（`pi_mcp_approval_grants`），可用 `DELETE /api/pi/mcp/approval-grants/:id` 撤销。

## 6. 补充问题

**问题 6：手机对话的来源和技能摘要。** 来源是 `runner_chat`。手机对话不绑项目，所以技能摘要只来自"技能库里被启用的"技能，最多 5 个，按技能的触发规则和当前这句话排序（`skills/promptContext.ts` 的 `selectInjectedSkills`）。

**问题 7：86 个技能里哪些和个人助理有关。** 需要读线上技能列表，本次没做，命令见第 4 节。按 11-10 白天读到的来源分布（`codex-plugins` 46、`codex-home` 21、`codex-superpowers` 14、`runner-package` 5），绝大多数是写代码用的；和个人助理直接相关的只看到 `playwright`、`google-sheets` 这类。逐个分类留给用户确认要不要读线上数据。

**问题 8：记忆怎么进入主回合。** `pi/runtime/runtimeContextEnvelope.ts` 调 `retrievePiMemoryContext`：

- 按作用域（会话、项目、来源、全局等）取候选，最多扫 512 条，按关键词、同义词打分取前 24 条候选（`pi/memory/memoryRetrieval.ts`）。
- 默认最多带 10 条（上限 24）、约 900 token（上限 4000），见 `pi/memory/memoryContext.ts:103-109`。
- 排序先看权威等级（`memoryAuthorityRank`）：`user_explicit`（用户明确说的，包括对话里经用户确认的 `memory_remember`）排在 `evidence_backed`（有证据的）前面，`source_inferred`（分拣从别人消息里推断的）最后；再看是否技术类、再看分数。
- 分拣推断的记忆不会因为来源不同被排除，但权威最低，提示词里也写明"推断的，可能有误，只作参考"。

## 7. 缺什么武器（R6.4，给用户决定）

| 用户想让玄武做的事 | 现在有没有 | 缺什么 |
|---|---|---|
| 查日程、约时间 | 没有 | 日历类 MCP 或技能（钉钉日历、Google Calendar 等，用户定哪家） |
| 联网搜索 | 没有 | 搜索类 MCP（用户定哪家） |
| 打开网页读内容 | 有：`chrome-use` 技能经 `host_shell` 操作真实 Chrome（2026-11-11 更正，待冒烟确认） | 不缺；内置的快照式浏览器工具可考虑删除 |
| 读写表格和文档 | 技能库里有 `google-sheets` 一类，是否启用要看线上 | 用户确认启用哪几个；写操作要经 Action Gate |
| 查代码仓库、CI 状态 | 仓库读取有（`repo_search` 等）；CI 只有 GitHub 直通链路 | 如果要玄武主动问 CI，需要 GitHub 类 MCP 或工具 |

装哪一家，由用户定。执行者不会自己从网上找技能或 MCP 服务来装。
