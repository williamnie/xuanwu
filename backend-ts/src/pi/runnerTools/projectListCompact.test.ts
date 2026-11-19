import { expect, test } from "bun:test";
import { insertIssue, insertProject, useTestDatabase } from "../../testing/harness.ts";
import { createPiRunnerActions } from "./runnerActions.ts";
import { createPiRunnerActionTools } from "./runnerActionTools.ts";

const openFixtureDatabase = useTestDatabase();

// 线上 2026-11-19：22 个项目的整行数据约 1.9 万字符，超过工具输出上限 8192 被截断，
// 玄武只看到前几个项目，以为列表不全，反复调用 project_list 和 capability_search。
test("project_list shows every project to the model without truncation", async () => {
  const db = await openFixtureDatabase();
  const ids = Array.from({ length: 30 }, (_, index) => `project-with-a-longish-name-${index}`);
  for (const id of ids) insertProject(db, id, { provider_config_json: JSON.stringify({ note: "x".repeat(200) }) });
  const tool = createPiRunnerActionTools(createPiRunnerActions(db, { source: "runner_chat" }))
    .find((candidate) => candidate.name === "project_list")!;
  const result = await tool.execute("list", {}, undefined, undefined, undefined as never);
  const text = result.content.map((block) => block.type === "text" ? block.text : "").join("");
  expect(text).not.toContain("tool result truncated");
  for (const id of ids) expect(text).toContain(id);
  expect(text).not.toContain("provider_config_json");
  expect(result.details).toMatchObject({ total: 30 });
});

// 同一问题：issue_list 默认 50 条约 9000 字符、project_status 中位约 1.9 万字符，总数与摘要排在后面，
// 截断后模型不知道列表不全、也看不到 compact_summary。摘要放最前面。
test("issue_list and project_status put totals and summaries before long lists", async () => {
  const db = await openFixtureDatabase();
  insertProject(db, "demo");
  for (let index = 0; index < 60; index += 1) insertIssue(db, { title: `Issue number ${index} with a reasonably long descriptive title` });
  const tools = createPiRunnerActionTools(createPiRunnerActions(db, { source: "runner_chat" }));
  const run = async (name: string, args: Record<string, unknown>) => {
    const result = await tools.find((candidate) => candidate.name === name)!.execute(name, args, undefined, undefined, undefined as never);
    return result.content.map((block) => block.type === "text" ? block.text : "").join("");
  };
  const list = await run("issue_list", { project_id: "demo" });
  expect(list).not.toContain("tool result truncated");
  expect(list.indexOf('"total"')).toBeLessThan(list.indexOf('"items"'));
  expect(list).toContain('"truncated": true');
  const status = await run("project_status", { project_id: "demo" });
  expect(status.indexOf('"compact_summary"')).toBeGreaterThan(-1);
  expect(status.indexOf('"compact_summary"')).toBeLessThan(status.indexOf('"latest_issues"'));
});

// issue_read：整行 issue（含长正文）在前，执行状态和待决事项在后，正文一长就把"现在怎么样了"截掉。
test("issue_read keeps status, execution and decision ahead of a long description", async () => {
  const db = await openFixtureDatabase();
  insertProject(db, "demo");
  const id = insertIssue(db, { description: `## 目标\n${"很长的正文。".repeat(3000)}`, status: "in_progress", title: "长正文的任务" });
  const tool = createPiRunnerActionTools(createPiRunnerActions(db, { source: "runner_chat" })).find((candidate) => candidate.name === "issue_read")!;
  const result = await tool.execute("read", { id }, undefined, undefined, undefined as never);
  const text = result.content.map((block) => block.type === "text" ? block.text : "").join("");
  for (const key of ['"status"', '"execution"', '"decision"', '"allowed_status_targets"']) expect(text).toContain(key);
  expect(text.indexOf('"execution"')).toBeLessThan(text.indexOf('"description"'));
});
