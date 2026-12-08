import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import type { BusinessSkill } from "../../skills/business/skillGrants.ts";
import { createActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { devDeploymentPlanMatches, isDevDeploymentSkill, listAwaitingDevDeployment } from "./devDeploymentFollowup.ts";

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
    [JSON.stringify({ proposal_id: proposal.id, plan: JSON.stringify(["demo/deploy", "r1", "digest", "demo", 51, 19, 7, [["environment", "dev"]]]) })]);
  expect(devDeploymentPlanMatches(db, proposal)).toBe(true);
  expect(devDeploymentPlanMatches(db, { ...proposal, actions: [{ ...proposal.actions[0]!, payload: { ...payload, params: { environment: "prod" } } }] })).toBe(false);
});
