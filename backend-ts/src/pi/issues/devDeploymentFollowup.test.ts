import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import type { BusinessSkill } from "../../skills/business/skillGrants.ts";
import { approveActionProposal, createActionProposal, getActionProposal, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { addMatterIntent, createMatter } from "../matters/matterStore.ts";
import { createDevDeploymentFollowup, devDeploymentPlanMatches, isDevDeploymentSkill, listAwaitingDevDeployment, recordDevDeploymentIssueSuccess } from "./devDeploymentFollowup.ts";

const open = useTestDatabase("dev-delivery-followup-");

test("only unambiguous project-scoped DEV command skills qualify", () => {
  const base = {
    skill: { project_id: "demo", id: "deploy-demo-dev" },
    actions: { trigger: { summary: "Deploy to DEV" }, commands: [{ id: "deploy" }], issues: [], replies: [] }
  } as unknown as BusinessSkill;
  expect(isDevDeploymentSkill(base, "demo")).toBe(true);
  expect(isDevDeploymentSkill(base, "other")).toBe(false);
  expect(isDevDeploymentSkill({ ...base, skill: { ...base.skill, id: "deploy-dev-production" } }, "demo")).toBe(false);
});

test("a shipped changeset leaves the waiting list and a later handoff returns it", async () => {
  const db = await open();
  db.sqlite.run("insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at) values('demo','Demo','/var/tmp/demo','codex',0,'','')");
  db.sqlite.run("insert into issues(id,project_id,title,status,created_at,updated_at) values(51,'demo','Homepage','done','','')");
  const recent = new Date().toISOString();
  db.sqlite.run("update issues set updated_at=?", [recent]);
  db.sqlite.run("insert into issues(id,project_id,title,status,created_at,updated_at) values(60,'demo','部署到 DEV','done',?,?)", [recent,recent]);

  const handoff = JSON.stringify({ handoff: { changed_files: ["home.ts"] } });
  db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(51,'handoff.prepared.v1',?,'')", [handoff]);
  expect(listAwaitingDevDeployment(db).map((issue) => issue.id)).toEqual([51]);
  db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(51,'issue.dev_delivery_followup_completed.v1','{}','')");
  expect(listAwaitingDevDeployment(db)).toEqual([]);
  db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(51,'handoff.prepared.v1',?,'')", [handoff]);
  expect(listAwaitingDevDeployment(db).map((issue) => issue.id)).toEqual([51]);
});

test("changing a DEV proposal's environment after it was recorded fails the approval guard", async () => {
  const db = await open();
  db.sqlite.run("insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at) values('demo','Demo','/var/tmp/demo','codex',0,'','')");
  db.sqlite.run("insert into issues(id,project_id,title,status,created_at,updated_at) values(51,'demo','Homepage','done','','')");
  const payload = { skill_key: "demo/deploy", revision: "r1", actions_digest: "digest", project_id: "demo",
    delivery_issue_id: 51, external_event_id: 19, inbox_chat_id: 7, params: { environment: "dev" }, dev_delivery_followup: true };
  const proposal = createActionProposal(db, { id: "handoff-dev-deploy:test", origin: "inbox", skill_run_id: "test",
    source_item_ids: ["inbox_chat:7"], summary: "DEV", actions: [{ type: "skill.run", payload }] });
  db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(51,'issue.dev_delivery_followup_proposed.v1',?,'')",
    [JSON.stringify({ proposal_id: proposal.id, plan: JSON.stringify(["skill.run", "demo/deploy", "r1", "digest", "demo", 51, 19, 7, [["environment", "dev"]]]) })]);
  expect(devDeploymentPlanMatches(db, proposal)).toBe(true);
  expect(devDeploymentPlanMatches(db, { ...proposal, actions: [{ ...proposal.actions[0]!, payload: { ...payload, params: { environment: "prod" } } }] })).toBe(false);
});

test("authorized DEV history gives a high-risk fallback task and a draft only after it is done", async () => {
  const db = await open();
  const now = new Date().toISOString();
  db.sqlite.run("insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at) values('demo','Demo','/var/tmp/demo','codex',0,?,?)", [now, now]);
  for (const [id, title, status] of [[51, "Fix homepage", "done"], [52, "Deploy to DEV", "done"], [53, "Follow-up", "todo"]] as const) {
    db.sqlite.run("insert into issues(id,project_id,title,status,created_at,updated_at) values(?,'demo',?,?,?,?)", [id, title, status, now, now]);
  }
  db.sqlite.run("insert into inbox_chats(id,source,chat_key,label) values(7,'demo','chat','Alice')");
  db.sqlite.run(`insert into external_events (id,source,external_id,dedupe_key,event_type,content,inbox_chat_id,sender_key,is_self,occurred_at)
    values(19,'demo','e19','e19','message','修复首页',7,'alice',0,?)`, [now]);
  const matter = createMatter(db, { title: "首页问题", originKind: "issue" });
  addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "demo:alice", rawQuote: "修复首页",
    sourceText: "修复首页", sourceRef: "external_event:19" });
  // 本身就是部署到 Dev 的任务（12-14 #1282「部署到 Dev：codex/…」），做完不再提议部署到 Dev。
  expect(createDevDeploymentFollowup(db, getIssue(db, 52)!, matter.id, "fixture-handoff-deploy", "1234cafe")).toBe("");
  const id = createDevDeploymentFollowup(db, getIssue(db, 51)!, matter.id, "fixture-handoff", "1234cafe");
  const proposal = getActionProposal(db, id)!;
  expect(proposal).toMatchObject({ status: "proposed", actions: [
    { type: "issue.create", risk: "high", requires_approval: true,
      payload: { project_id: "demo", body: expect.stringContaining("1234cafe") } }
  ] });
  const original = getActionProposal(db, id)!;
  const action = original.actions[0]!;
  expect(devDeploymentPlanMatches(db, { ...original, actions: [
    { ...action, payload: { ...action.payload, description: "发布到正式环境" } }
  ] })).toBe(false);
  const approved = approveActionProposal(db, id, "operator");
  updateActionProposalActions(db, id, [{ ...approved.actions[0]!, execution_status: "completed", result: { id: 53 } }]);
  expect(recordDevDeploymentIssueSuccess(db, 53)).toBe(true);
  expect(getActionProposal(db, `handoff-dev-regression:${id}`)).toBeNull();
  db.sqlite.run("update issues set status='done' where id=53");
  expect(devDeploymentPlanMatches(db, getActionProposal(db, id)!)).toBe(true);
  expect(getIssue(db, 53)?.status).toBe("done");
  expect(recordDevDeploymentIssueSuccess(db, 53)).toBe(true);
  expect(getActionProposal(db, `handoff-dev-regression:${id}`)).toMatchObject({
    status: "proposed", actions: [{ type: "message.reply_draft", requires_approval: true }]
  });
});

test("deployment work is not itself counted as awaiting deployment", async () => {
  const db = await open();
  db.sqlite.run("insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at) values('demo','Demo','/var/tmp/demo','codex',0,'','')");
  for (const [id, title, body] of [
    [51, "修复首页", ""],
    [52, "部署到 DEV", ""],
    [53, "交付", "将上个变更发布到开发环境"],
    [54, "复核上线", ""]
  ] as const) {
    db.sqlite.run("insert into issues(id,project_id,title,description,status,created_at,updated_at) values(?,'demo',?,?,'done','','')", [id, title, body]);
    db.sqlite.run("insert into issue_events(issue_id,type,payload,created_at) values(?,'handoff.prepared.v1',?,'')",
      [id, JSON.stringify({ handoff: { changed_files: ["home.ts"] } })]);
  }
  const recent = new Date().toISOString();
  db.sqlite.run("update issues set updated_at=?", [recent]);
  db.sqlite.run("insert into issues(id,project_id,title,status,created_at,updated_at) values(60,'demo','部署到 DEV','done',?,?)", [recent,recent]);

  const proposal = createActionProposal(db, { id: "handoff-dev-deploy:test", origin: "inbox", skill_run_id: "test",
    source_item_ids: ["inbox_chat:7"], summary: "DEV", actions: [{ type: "issue.create", payload: { title: "Follow-up" } }] });
  const approved = approveActionProposal(db, proposal.id, "operator");
  updateActionProposalActions(db, proposal.id, [{ ...approved.actions[0]!, execution_status: "completed", result: { id: 54 } }]);
  expect(listAwaitingDevDeployment(db).map((issue) => issue.id)).toEqual([51]);
});
