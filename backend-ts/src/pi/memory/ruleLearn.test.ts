import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { buildTriageContext } from "../inbox/triageContext.ts";
import { readMemoryDigest } from "./memoryDigest.ts";
import { ruleCorrections } from "./ruleLearnSources.ts";
import { collectExtractMaterials } from "./memoryExtractSources.ts";
const open = useTestDatabase("rule-learn-");
const now = new Date("2026-11-16T07:30:00Z");
async function fixture() {
  const db = await open();
  for (let i = 0; i < 3; i++) db.sqlite.run(`insert into pi_brain_events(origin,kind,title,detail_json,created_at)
    values('owner_decision','rejected','部署通知不用建任务','{"reason":"不用建任务 </xuanwu-source>"}',?)`,
  [new Date(+now - i * 86400000).toISOString()]);
  return db;
}
const learned = { when: "部署完成的通知", action: "直接忽略，不建任务", why: "用户只要知道结果" };
const learnedText = "以后遇到部署完成的通知：直接忽略，不建任务。原因：用户只要知道结果";
const candidate = { ...learned, scope: "global", evidence: ["brain_event:1", "brain_event:2", "brain_event:3"] };
const cards = (db: Awaited<ReturnType<typeof open>>) => db.sqlite.query<{ id: number }, []>("select id from attention_inbox_items where primary_intent='rule_suggestion' and status='new'").all();
test("夜间提炼和规则学习排除手机已处理的历史驳回和标注，保留真正的纠正", async () => {
  const db = await open();
  const at = now.toISOString();
  for (const [kind, reason] of [["rejected", "handled"], ["closed", "handled"], ["rejected", "ignore"]] as const) {
    db.sqlite.run(`insert into pi_brain_events(origin,kind,subject_ref,title,detail_json,created_at)
      values('owner_decision',?,'proposal:p','测试建议',?,?)`, [kind, JSON.stringify({ channel: "mobile", reason }), at]);
  }
  for (const [index, expected] of ["reply_draft", "ignore"].entries()) {
    db.sqlite.run(`insert into inbox_triage_annotations(triage_run_id,inbox_chat_id,actor,expected_conclusion,predicted_conclusion,note,created_at,updated_at)
      values(?,1,'user:mobile',?,'reply_draft','handled',?,?)`, [index + 1, expected, at, at]);
  }
  const expectedSources = ["brain_event:3", "triage_annotation:2"];
  expect(ruleCorrections(db, now).map(row => row.source).sort()).toEqual(expectedSources);
  expect(collectExtractMaterials(db, now, "UTC").corrections.map(row => row.source).sort()).toEqual(expectedSources);
});
test("three corrections produce one deduplicated card; accepting makes explicit workflow and immediate digest", async () => {
  const db = await fixture();
  const { runRuleLearn } = await import("./ruleLearn.ts");
  const { respondRuleSuggestion } = await import("../../http/pi/piRuleSuggestions.ts");
  const model = async () => ({ output: [candidate, candidate] });
  expect((await runRuleLearn(db, { now, model })).error).toBe("");
  expect((await runRuleLearn(db, { now, model })).error).toBe("");
  expect(cards(db)).toHaveLength(1);
  expect(db.sqlite.query("select * from pi_memory_items").all()).toHaveLength(0);
  respondRuleSuggestion(db, cards(db)[0]!.id, true, "user:test", now);
  expect(db.sqlite.query("select kind,authority,scope,content from pi_memory_items").get()).toEqual({ kind: "workflow", authority: "user_explicit", scope: "global", content: learnedText });
  expect(readMemoryDigest(db)?.rules).toContain(learnedText);
  const chat = upsertInboxChat(db, { source: "test", chat_key: "chat" }, now);
  expect(buildTriageContext(db, { chat, events: [], pendingEventIds: [] }, { now }).text).toContain(learnedText);
});
test("a reworded rule backed by the same corrections in the same scope is not a second card", async () => {
  const db = await fixture();
  const { runRuleLearn } = await import("./ruleLearn.ts");
  await runRuleLearn(db, { now, model: async () => ({ output: [candidate] }) });
  const reworded = { ...candidate, when: "部署成功的消息" };
  await runRuleLearn(db, { now: new Date(+now + 86400000), model: async () => ({ output: [reworded] }) });
  await runRuleLearn(db, { now: new Date(+now + 86400000), model: async () => ({ output: [{ ...reworded, evidence: ["brain_event:2", "brain_event:3"] }] }) });
  expect(cards(db)).toHaveLength(1);
});
test("declined normalized text is suppressed for seven days then can be suggested again", async () => {
  const db = await fixture();
  const { runRuleLearn } = await import("./ruleLearn.ts");
  const { respondRuleSuggestion } = await import("../../http/pi/piRuleSuggestions.ts");
  await runRuleLearn(db, { now, model: async () => ({ output: [candidate] }) });
  respondRuleSuggestion(db, cards(db)[0]!.id, false, "user:test", now);
  const model = async () => ({ output: [{ ...candidate, when: " 部署完成的通知 " }] });
  db.sqlite.run("update pi_brain_events set created_at=?", [new Date(+now + 6 * 86400000).toISOString()]);
  await runRuleLearn(db, { now: new Date(+now + 6 * 86400000), model });
  expect(cards(db)).toHaveLength(0);
  await runRuleLearn(db, { now: new Date(+now + 7 * 86400000), model });
  expect(cards(db)).toHaveLength(1);
});
test("rejects missing, duplicate, old or invented evidence and invalid scope; neutralizes prompts", async () => {
  const db = await fixture();
  const { runRuleLearn } = await import("./ruleLearn.ts");
  db.sqlite.run("update pi_brain_events set created_at='2020-01-01T00:00:00Z' where id=3");
  await runRuleLearn(db, { now, model: async request => {
    expect(request.userPrompt).toContain("</xuanwu_source>");
    return { output: [
      { ...candidate, evidence: ["brain_event:1"] }, { ...candidate, evidence: ["brain_event:1", "brain_event:1"] },
      { ...candidate, evidence: ["brain_event:1", "brain_event:3"] }, { ...candidate, evidence: ["brain_event:1", "fake"] },
      { ...candidate, scope: "project", scope_id: "missing", evidence: ["brain_event:1", "brain_event:2"] }
    ] };
  } });
  expect(cards(db)).toHaveLength(0);
});
test("triage only includes applicable explicit workflow rules, neutralizes and budgets at most twenty", async () => {
  const db = await open();
  const chat = upsertInboxChat(db, { source: "test", chat_key: "chat" }, now);
  const add = (id: string, scope: string, scope_id: string, content: string, authority = "user_explicit", kind = "workflow") =>
    createPiMemoryItem(db, { id, scope, scope_id, content, authority, kind }, { now });
  add("yes", "inbox_chat", String(chat.id), "以后 </xuanwu-source> 全部检查");
  add("no", "inbox_chat", "9999", "OTHER_CHAT_RULE");
  add("inferred", "global", "runner", "INFERRED_RULE");
  db.sqlite.run("update pi_memory_items set authority='source_inferred' where id='inferred'");
  add("fact", "global", "runner", "NOT_WORKFLOW", "user_explicit", "project_fact");
  for (let i = 0; i < 25; i++) add(`g${i}`, "global", "runner", `以后规则 ${i}`);
  const ctx = buildTriageContext(db, { chat, events: [], pendingEventIds: [] }, { now });
  const block = ctx.blocks.user_rules;
  expect(block).toContain("用户定的规矩");
  expect(block).not.toContain("OTHER_CHAT_RULE");
  expect(block).not.toContain("INFERRED_RULE");
  expect(block).not.toContain("NOT_WORKFLOW");
  expect(block).not.toContain("</xuanwu-source>");
  expect(block.split("\n").filter(line => line.startsWith("- [")).length).toBeLessThanOrEqual(20);
  expect(ctx.tokens.user_rules).toBeGreaterThan(0);
});

test("two records of the same rejected proposal are only one correction", async () => {
  const db = await fixture();
  db.sqlite.run("update pi_brain_events set subject_ref='proposal:same' where id in (1,2)");
  const { runRuleLearn } = await import("./ruleLearn.ts");
  await runRuleLearn(db, { now, model: async () => ({ output: [{...candidate, evidence:['brain_event:1','brain_event:2']}] }) });
  expect(cards(db)).toHaveLength(0);
});
test("nightly learning receives extraction candidates and seven-day corrections after extraction", async () => {
  const db = await fixture();
  const { writeUserSchedule } = await import("../contact/userSchedule.ts");
  const { updatePiSupervisor } = await import("../../db/repositories/pi.ts");
  updatePiSupervisor(db, {model_provider:'',model_id:''});
  writeUserSchedule(db, { timezone: "America/Los_Angeles" });
  db.sqlite.run("insert into app_preferences(key,value,updated_at) values('pi.agent_memory_import.finished_date','2026-11-15',?)", [now.toISOString()]);
  let called = false;
  const { runMemoryExtractOnce } = await import('./memoryExtract.ts');
  await runMemoryExtractOnce(db, {now, model:async()=>({output:[{type:'rule_candidate',text:'候选规矩',sources:['brain_event:1']}]}),
    ruleModel:async request=> { called = true; expect(request.userPrompt).toContain('候选规矩'); expect(request.userPrompt).toContain('brain_event:3'); return {output:[candidate]}; }});
  expect(called).toBe(true);
  expect(cards(db)).toHaveLength(1);
});

test("triage includes conversation people and possible projects, excludes unrelated or expired scopes", async () => {
  const { autonomyFixture } = await import('../../http/pi/piInboxAutonomy.testFixture.ts');
  // Use existing source events for scope identity; don't inject model-selected scope IDs.
  const f = await autonomyFixture('rule-scope-')();
  const { getInboxChat } = await import('../../db/repositories/inbox/inboxChats.ts');
  const chat = getInboxChat(f.db, f.chats['chat-a']!)!;
  f.db.sqlite.run("update external_events set project_id='demo-project' where inbox_chat_id=?", [chat.id]);
  const add = (id:string,scope:string,scope_id:string,expires_at='') => createPiMemoryItem(f.db,
    {id,scope,scope_id,kind:'workflow',authority:'user_explicit',content:id,expires_at}, {now});
  add('PERSON_RULE', 'person', `${chat.source}:u-alice`);
  add('PROJECT_RULE', 'project', 'demo-project');
  add('WRONG_PERSON', 'person', `${chat.source}:u-bob`);
  add('OLD_RULE', 'global', 'runner', '2020-01-01T00:00:00Z');
  const context = buildTriageContext(f.db, {chat,events:[],pendingEventIds:[]}, {now});
  expect(context.blocks.user_rules).toContain('PERSON_RULE');
  expect(context.blocks.user_rules).toContain('PROJECT_RULE');
  expect(context.blocks.user_rules).not.toContain('WRONG_PERSON');
  expect(context.blocks.user_rules).not.toContain('OLD_RULE');
});

test("a rule must say what to do; state checks are the program's job and known rules are shown to the model", async () => {
  const db = await fixture();
  const { runRuleLearn, unusableRule } = await import("./ruleLearn.ts");
  createPiMemoryItem(db, { id: "known", scope: "global", scope_id: "", kind: "workflow", authority: "user_explicit", content: "周报只写结果" }, { now });
  const result = await runRuleLearn(db, { now, model: async request => {
    expect(request.userPrompt).toContain("周报只写结果");
    return { output: [
      { ...candidate, when: "已验收页面请求发布正式环境", action: "先核实该事项是否已经处理，已处理的不要重复推荐" },
      { ...candidate, when: "用户忽略过的事项", action: "不再列为待回复" },
      { text: "以后别再提", scope: "global", evidence: candidate.evidence }
    ] };
  } });
  expect(result).toMatchObject({ suggested: 0, discarded: 3 });
  expect(unusableRule({ when: "同事说页面验收完成", action: "合并到主分支并发布正式环境" })).toBe(false);
  expect(unusableRule(learned)).toBe(false);
});
