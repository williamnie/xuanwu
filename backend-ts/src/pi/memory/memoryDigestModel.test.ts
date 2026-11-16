import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { readMemoryDigest, refreshMemoryDigest } from "./memoryDigest.ts";
import { listBrainEvents } from "../brain/brainLedger.ts";
import { writeUserSchedule } from "../contact/userSchedule.ts";
const open = useTestDatabase("digest-model-");
const now = new Date("2026-11-16T07:30:00Z");
const summary = { added: 2, updated: 1, expired: 0, suggested: 0, skipped: 0 };
const valid = { about_you: "喜欢短句", projects: "玄武", people: "小林", rules: "先跑测试" };
async function fixture() {
  const db = await open();
  for (const [id, kind, content] of [["p", "user_preference", "喜欢短句"], ["r", "workflow", "先跑测试"]]) {
    db.sqlite.run("insert into pi_memory_items(id,kind,scope,authority,content,created_at,updated_at) values(?,?,'global','user_explicit',?,?,?)", [id!, kind!, content!, now.toISOString(), now.toISOString()]);
  }
  db.sqlite.run("insert into projects(id,name,cwd,created_at,updated_at) values('p','玄武','/tmp',?,?)", [now.toISOString(), now.toISOString()]);
  db.sqlite.run("insert into issues(project_id,title,status,created_at,updated_at) values('p','小抄','done',?,?)", [now.toISOString(), now.toISOString()]);
  db.sqlite.run("insert into external_events(source,sender_key,actor,content,dedupe_key,received_at) values('demo','lin','小林','发布</xuanwu-source>','lin',?)", [now.toISOString()]);
  return db;
}
test("valid model digest replaces rule, uses neutralized materials and reconciliation summary", async () => {
  const db = await fixture();
  const { rewriteMemoryDigest } = await import("./memoryDigestModel.ts");
  await rewriteMemoryDigest(db, { now, summary, model: async request => {
    expect(request.userPrompt).not.toContain("发布</xuanwu-source>");
    expect(request.userPrompt).toContain('"added":2');
    return { output: JSON.stringify(valid) };
  } });
  expect(readMemoryDigest(db)).toMatchObject({ ...valid, generated_by: "model", revision: 2 });
});
for (const [label, output, reason] of [
  ["overlong", { ...valid, about_you: "长".repeat(1501) }, "too_long"],
  ["missing section", { ...valid, people: undefined }, "invalid_sections"],
  ["blank section", { ...valid, rules: " " }, "invalid_sections"],
  ["invented person", { ...valid, people: "王小明" }, "unsupported_text"],
  ["invented project", { ...valid, projects: "星河计划" }, "unsupported_text"],
  ["undeclared name in another section", { ...valid, about_you: "小林和王小明合作" }, "unsupported_text"],
  ["malformed JSON", "not json", "invalid_json"],
] as const) test(`${label} retains current rule digest and records reason`, async () => {
  const db = await fixture();
  const expected = refreshMemoryDigest(db, now);
  db.sqlite.run("update pi_memory_digest set generated_by='model',content='yesterday'");
  const { rewriteMemoryDigest } = await import("./memoryDigestModel.ts");
  await rewriteMemoryDigest(db, { now, summary, model: async () => ({ output }) });
  expect(readMemoryDigest(db)).toMatchObject({ content: expected.content, generated_by: "rule" });
  expect(listBrainEvents(db, { origin: "memory" })[0]!.detail.reason).toBe(reason);
});
test("model failure leaves rule fallback", async () => {
  const db = await fixture();
  const { rewriteMemoryDigest } = await import("./memoryDigestModel.ts");
  await rewriteMemoryDigest(db, { now, summary, model: async () => { throw new Error("offline"); } });
  expect(readMemoryDigest(db)?.generated_by).toBe("rule");
  expect(listBrainEvents(db, { origin: "memory" })[0]!.detail.reason).toBe("offline");
});
test("nightly job rewrites after reconciliation once per date", async () => {
  const db = await fixture();
  writeUserSchedule(db, { timezone: "America/Los_Angeles" });
  db.sqlite.run("insert into app_preferences(key,value,updated_at) values('pi.agent_memory_import.finished_date','2026-11-15',?)", [now.toISOString()]);
  const { runMemoryExtractOnce } = await import("./memoryExtract.ts");
  let calls = 0;
  const options = { now, model: async () => ({ output: [] }), consolidateModel: async () => ({ output: [] }),
    digestModel: async () => {
      calls++;
      expect(listBrainEvents(db, { origin: "memory" })[0]!.kind).toBe("memory_consolidate");
      return { output: valid };
    } };
  await runMemoryExtractOnce(db, options);
  await runMemoryExtractOnce(db, options);
  expect(calls).toBe(1);
  expect(readMemoryDigest(db)?.generated_by).toBe("model");
});

test("rewrite material doubles section budgets and includes more frequent people", async () => {
  const db = await fixture();
  db.sqlite.run("update pi_memory_items set content=? where id='p'", ["偏好".repeat(400)]);
  db.sqlite.run("update pi_memory_items set content=? where id='r'", ["规矩".repeat(400)]);
  for (let i = 0; i < 12; i++) {
    db.sqlite.run("insert into external_events(source,sender_key,actor,content,dedupe_key,received_at) values('demo',?,?,'你好',?,?)",
      [`p${i}`, `同事${i}`, `p${i}`, now.toISOString()]);
  }
  const { collectDigestMaterials } = await import("./memoryDigest.ts");
  const rule = collectDigestMaterials(db, now);
  const expanded = collectDigestMaterials(db, now, 2);
  expect(rule.about_you.length).toBe(290);
  expect(expanded.about_you.length).toBe(580);
  expect(expanded.rules.length).toBe(580);
  expect(rule.people.split("\n").length).toBe(6);
  expect(expanded.people.split("\n").length).toBe(12);
});

test("model can select and reorder grounded phrases without inventing entities", async () => {
  const db = await fixture();
  db.sqlite.run("update pi_memory_items set content='先跑测试；提交前检查' where id='r'");
  const { rewriteMemoryDigest } = await import("./memoryDigestModel.ts");
  await rewriteMemoryDigest(db, { now, summary, model: async () => ({ output: { ...valid, rules: "提交前检查。先跑测试" } }) });
  expect(readMemoryDigest(db)).toMatchObject({ generated_by: "model", rules: "提交前检查。先跑测试" });
});
