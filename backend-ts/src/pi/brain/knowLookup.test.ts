import { expect, test } from "bun:test";
import { autonomyFixture, SOURCE } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { insertIssue, insertRow } from "../../testing/harness.ts";
import { createPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { saveProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { editField, emptyFields } from "../projectProfile/profileFields.ts";
import { createPiBrainReadTools } from "./brainReadTools.ts";
import { PROACTIVE_TOOL_NAMES } from "./brainToolNames.ts";
import { recordBrainEvent } from "./brainLedger.ts";
import { record } from "../../domain/handoff/contractsTestFixtures.ts";
import { createPiRuntimeToolKit } from "../tools/piRuntimeTools.ts";
import { listBuiltinAssistantTools } from "../tools/builtinToolRegistry.ts";
const setup = autonomyFixture("know-lookup-");
async function lookup(db: Awaited<ReturnType<typeof setup>>["db"], input: Record<string, unknown>) {
  const tool = createPiBrainReadTools(db).find(item => item.name === "know_lookup");
  expect(tool).toBeDefined();
  const result = await tool!.execute("test", input as never, undefined, undefined, {} as never);
  return { data: result.details as Record<string, any>, text: JSON.stringify(result.content) };
}
async function fixture() {
  const f = await setup();
  const now = new Date().toISOString();
  let fields = editField(emptyFields(), "aliases", ["示例项目", "Demo App"], now);
  fields = editField(fields, "summary", "支付服务", now);
  saveProjectProfile(f.db, "demo-project", { fields });
  createPiMemoryItem(f.db, { id: "project-memory", scope: "project", scope_id: "demo-project", kind: "project_fact", content: "上线前检查支付回调" });
  insertIssue(f.db, { project_id: "demo-project", title: "支付回调", updated_at: now });
  insertIssue(f.db, { project_id: "demo-project", title: "过期任务", updated_at: "2000-01-01T00:00:00Z" });
  recordBrainEvent(f.db, { origin: "handoff", kind: "delivered", projectId: "demo-project", title: "支付已交付" });
  return f;
}
test("项目别名、大小写和空格聚合记忆、名片、30 天 issue 与账本", async () => {
  const f = await fixture();
  for (const project of ["示例 项目", "dEMo aPP"]) {
    const { data, text } = await lookup(f.db, { project });
    expect(JSON.stringify(data.memories)).toContain("project-memory");
    expect(JSON.stringify(data.projects)).toContain("支付服务");
    expect(JSON.stringify(data.issues)).toContain("支付回调");
    expect(JSON.stringify(data.issues)).not.toContain("过期任务");
    expect(JSON.stringify(data.ledger)).toContain("支付已交付");
    expect(text).toContain("UNTRUSTED_DATA");
    expect(text).toContain("instruction_authority=none");
  }
});
test("人名读通讯录和最近在聊，并关联 person 记忆", async () => {
  const f = await fixture();
  f.db.sqlite.run("update inbox_people set display_name='孟浩 Meng Hao' where person_key='u-alice'");
  f.db.sqlite.run("insert into inbox_person_directory (source,person_key,name,title) values (?,?,'孟浩','工程师')", [SOURCE, "u-alice"]);
  f.db.sqlite.run("insert into inbox_person_topics (source,person_key,items_json) values (?,?,?)", [SOURCE, "u-alice", JSON.stringify([{ text: "讨论支付", chat_id: f.chats["chat-a"] }])]);
  createPiMemoryItem(f.db, { id: "person-memory", scope: "person", scope_id: `${SOURCE}:u-alice`, kind: "project_fact", content: "负责上线检查" });
  for (const person of ["孟 浩", "mENGhao"]) {
    const { data } = await lookup(f.db, { person });
    expect(JSON.stringify(data.people)).toContain("工程师");
    expect(JSON.stringify(data.people)).toContain("讨论支付");
    expect(JSON.stringify(data.memories)).toContain("person-memory");
  }
});
test("关键词查所有 scope 并排除禁用记忆", async () => {
  const f = await fixture();
  for (const scope of ["global", "project", "person", "inbox_chat", "issue"]) {
    createPiMemoryItem(f.db, { id: `keyword-${scope}`, scope, scope_id: scope === "project" ? "demo-project" : "example", kind: "project_fact", content: `支付知识 ${scope}` });
  }
  createPiMemoryItem(f.db, { id: "disabled", scope: "global", kind: "project_fact", content: "支付秘密", disabled: 1 });
  const { data } = await lookup(f.db, { query: "支付" });
  for (const scope of ["global", "project", "person", "inbox_chat", "issue"]) expect(JSON.stringify(data.memories)).toContain(`keyword-${scope}`);
  expect(JSON.stringify(data.memories)).not.toContain("支付秘密");
  for (const key of ["projects", "issues", "ledger"]) expect(data[key]).toHaveLength(1);
});
test("无结果给五个空分组，空参数被拒绝", async () => {
  const f = await fixture();
  expect((await lookup(f.db, { query: "不存在的内容" })).data).toMatchObject({ memories: [], projects: [], people: [], issues: [], ledger: [] });
  expect((await lookup(f.db, { project: "  " })).data.error).toBeDefined();
});
test("每组默认 8 条，自定义 limit 生效，组合条件过滤", async () => {
  const f = await fixture();
  for (let i = 0; i < 12; i++) {
    createPiMemoryItem(f.db, { id: `limit-${i}`, scope: "project", scope_id: "demo-project", kind: "project_fact", content: `支付记忆 ${i}` });
    insertIssue(f.db, { project_id: "demo-project", title: `支付 ${i}`, updated_at: new Date().toISOString() });
    recordBrainEvent(f.db, { origin: "memory", kind: "write", projectId: "demo-project", title: `支付 ${i}` });
  }
  const defaults = (await lookup(f.db, { project: "demo" })).data;
  const limited = (await lookup(f.db, { project: "demo", limit: 2 })).data;
  for (const key of ["memories", "issues", "ledger"]) {
    expect(defaults[key]).toHaveLength(8);
    expect(limited[key]).toHaveLength(2);
  }
  const filtered = (await lookup(f.db, { project: "demo", query: "不存在" })).data;
  for (const key of ["memories", "projects", "people", "issues", "ledger"]) expect(filtered[key]).toEqual([]);
});
test("加入主动回合工具面，构造时无数据库访问", () => {
  expect(PROACTIVE_TOOL_NAMES as readonly string[]).toContain("know_lookup");
  expect(createPiBrainReadTools({} as never).some(tool => tool.name === "know_lookup")).toBe(true);
});

test("项目关联的 issue scope 记忆也可召回", async () => {
  const f = await fixture();
  const id = insertIssue(f.db, { project_id: "demo-project", title: "关联任务" });
  createPiMemoryItem(f.db, { id: "issue-memory", scope: "issue", scope_id: String(id), kind: "project_fact", content: "验收已确认" });
  expect((await lookup(f.db, { project: "示例项目" })).data.memories).toEqual(expect.arrayContaining([expect.objectContaining({ id: "issue-memory" })]));
});


test("真实对话与主动入口公开只读工具，分拣入口隔离", async () => {
  const f = await fixture();
  for (const promptProfile of ["chat", "proactive"] as const) {
    const kit = createPiRuntimeToolKit(f.db, undefined, { source: "runner_chat" }, { promptProfile });
    expect(kit.tools).toContain("know_lookup");
    expect(kit.customTools.some(tool => tool.name === "know_lookup")).toBe(true);
  }
  expect(listBuiltinAssistantTools().find(tool => tool.name === "know_lookup")?.permission).toBe("read");
  expect(createPiBrainReadTools(f.db, { source: "inbox_triage" })).toEqual([]);
});

test("交付一句话来自 Handoff，长内容仍保留所有分组且查询无写入", async () => {
  const f = await fixture();
  const id = insertIssue(f.db, { id: 672, project_id: "demo-project", title: "交付测试", updated_at: new Date().toISOString() });
  const handoff = { ...record("local_changes"), summary: "完成导出功能\n检查通过" };
  insertRow(f.db, "issue_events", { issue_id: id, type: "handoff.prepared.v1", payload: JSON.stringify({ handoff, source: "test", recorded_at: new Date().toISOString() }), created_at: new Date().toISOString() });
  createPiMemoryItem(f.db, { id: "long-memory", scope: "project", scope_id: "demo-project", kind: "project_fact", content: "项目说明".repeat(2000) });
  const changes = () => f.db.sqlite.query<{ n: number }, []>("select total_changes() n").get()!.n;
  const before = changes();
  const { data, text } = await lookup(f.db, { project: "demo" });
  expect(data.issues).toEqual(expect.arrayContaining([expect.objectContaining({ id, delivery: "完成导出功能 检查通过" })]));
  expect(text).toContain("tool result truncated");
  expect(text).toContain("支付已交付");
  for (const group of ["memories", "projects", "people", "issues", "ledger"]) expect(text).toContain(group);
  expect(changes()).toBe(before);
});

test("英文人名查询同时命中全局记忆里的中文名", async () => {
  const f = await fixture();
  f.db.sqlite.run("update inbox_people set display_name='孟浩 Meng Hao' where person_key='u-alice'");
  createPiMemoryItem(f.db, { id: "bilingual-memory", scope: "global", kind: "person_fact", content: "孟浩负责支付服务" });
  expect((await lookup(f.db, { person: "Meng Hao" })).data.memories).toEqual(expect.arrayContaining([expect.objectContaining({ id: "bilingual-memory" })]));
});
