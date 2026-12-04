import { expect, test } from "bun:test";
import { autonomyFixture, MANAGED } from "./piInboxAutonomy.testFixture.ts";
import { runRuleLearn } from "../../pi/memory/ruleLearn.ts";
import { readInboxPersonalItems } from "../work/commandCenterInboxItems.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { checkAppContract } from "../../app/appContract.ts";
const setup = autonomyFixture("rule-http-");
async function fixture() {
  const f = await setup();
  const now = new Date();
  for (let i = 0; i < 3; i++) f.db.sqlite.run("insert into pi_brain_events(origin,kind,title,created_at) values('owner_decision','rejected','不用建任务',?)", [now.toISOString()]);
  const evidence = f.db.sqlite.query<{id:number},[]>("select id from pi_brain_events where origin='owner_decision'").all().map(row => `brain_event:${row.id}`);
  await runRuleLearn(f.db, { now, model: async () => ({ output: [{when:"部署完成的通知",action:"直接忽略，不建任务",why:"只要知道结果",scope:"global",evidence}] }) });
  const id = f.db.sqlite.query<{id:number},[]>("select id from attention_inbox_items where primary_intent='rule_suggestion'").get()!.id;
  return { ...f, id };
}
test("rule card is visible on desktop and mobile with text, evidence and exact decisions", async () => {
  const f = await fixture();
  expect(readInboxPersonalItems(f.db).find(row => row.inbox?.kind === "rule_suggestion")?.inbox).toMatchObject({ title: "以后遇到部署完成的通知：直接忽略，不建任务。原因：只要知道结果", summary: expect.stringContaining("不用建任务") });
  const card = projectAppFeed(f.db).page.items.find(row => row.type === "card" && row.card.subject_ref.type === "rule_suggestion");
  expect(card?.type).toBe("card");
  if (card?.type !== "card") return;
  expect(card.card.primary).toEqual({ label: "记下这条规矩", decision: "approve" });
  expect(card.card.secondary).toEqual([{ label: "不对", decision: "reject" }]);
  expect(card.card.evidence).toHaveLength(3);
  expect(checkAppContract("app.card.v1", card.card)).toEqual([]);
});
test("desktop response requires user and boolean, rejects repeat and stale decisions", async () => {
  const f = await fixture();
  const path = `/api/pi/inbox/rules/${f.id}/respond`;
  expect((await f.call(path, {method:"POST",json:{accept:true},headers:MANAGED})).status).toBe(403);
  expect((await f.call(path, {method:"POST",json:{accept:"yes"}})).status).toBe(400);
  expect((await f.call(path, {method:"POST",json:{accept:true}})).status).toBe(200);
  expect((await f.call(path, {method:"POST",json:{accept:false}})).status).toBe(409);
  expect(f.db.sqlite.query("select * from pi_memory_items where kind='workflow'").all()).toHaveLength(1);
});
test("mobile can reject without unrelated inbox reason; accept saves explicit workflow", async () => {
  for (const decision of ["reject", "approve"]) {
    const f = await fixture();
    const card = projectAppFeed(f.db).page.items.find(row => row.type === "card" && row.card.subject_ref.type === "rule_suggestion");
    expect(card?.type).toBe("card");
    if (card?.type !== "card") continue;
    const response = await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`, {method:"POST",json:{decision,expected_updated_at:card.card.updated_at}});
    expect(response.status).toBe(200);
    expect(f.db.sqlite.query("select * from pi_memory_items where kind='workflow'").all()).toHaveLength(decision === "approve" ? 1 : 0);
    expect(projectAppFeed(f.db).targets.has(card.id)).toBe(false);
  }
});
