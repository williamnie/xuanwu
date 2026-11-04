# Issue 列表接口

`GET /api/issues` 的响应体仍为数组。默认 `limit=100`，显式 limit 范围 1–100；`offset` 默认为 0，必须是非负整数。排序为 `priority DESC, created_at ASC, id ASC`，id 用于消除相同优先级与创建时间的排序歧义。数据不变时 offset 遍历不重不漏；并发新增、删除或修改优先级时不提供快照保证。

响应头 `X-Total-Count` 表示应用筛选后的总数（不受 limit/offset 影响）；`X-Next-Offset` 为下一页 offset，末页或空页为空字符串。两个响应头通过 `Access-Control-Expose-Headers` 暴露给浏览器。

`projectId`、`status`、`sourceSessionId`（别名 `source_session_id`）筛选保持不变。默认 `view=full` 保留原单项列表内容；`view=summary` 仅返回以下字段：

- `id`, `project_id`, `title`, `status`, `priority`
- `created_at`, `updated_at`, `source_session_id`, `agent_profile_id`
- `attempt_count`, `comment_count`

summary 不读取 description，不加载 latest_run，也不执行 dependency、decision、MCP 详情投影。需要详情时请求 `GET /api/issues/:id`，该接口没有变化。无效 view 返回 400。

需要全部结果的 HTTP 客户端必须显式遍历，例如：

```js
let offset = '0';
const issues = [];
do {
  const params = new URLSearchParams({ limit: '100', offset, view: 'summary' });
  // 按需加入 projectId / status / sourceSessionId，每页保持相同筛选。
  const response = await fetch(`/api/issues?${params}`);
  if (!response.ok) throw new Error(`Issue list failed: ${response.status}`);
  issues.push(...await response.json());
  offset = response.headers.get('X-Next-Offset');
} while (offset);
```

## 调用方排查（Issue #1024）

- `frontend/src/api/work.js` 的 `getIssues` 仅有定义，没有生产调用点；当前页面使用 Work 接口，无全量依赖需要迁移。此旧 helper 现在遵循默认单页契约。
- `backend-ts/src/cli/issue.ts` 提供创建、单项读取、事件与操作，没有 GET 列表调用。
- PI 的 `runnerTools/issueToolViews.ts`、`issues/issueStateManager.ts`、reports 与 orchestration 使用数据库 `listIssues`，不经过 HTTP。保留内部无 limit 查询语义，以免截断调度或报告。
- scripts 中 golden journeys 的集合请求为 POST；其余为单项读取。仓库 skill 没有依赖无参全量的列表脚本，已补充分页说明。

本接口变更显式替代 ADR-XW-0093 中保留 legacy 无参全量语义的约定；数组响应及单项详情契约保留。不修改数据库 schema 或索引。
