import { expect, test } from "bun:test";
import { autonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createProject, getProject } from "../../db/repositories/projects.ts";
import { createInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { buildTriageJob } from "./inboxScheduler.ts";
import { buildTriageContext } from "./triageContext.ts";
import { applyTriageDecisions, planTriageDecisions } from "./triageApply.ts";
import { collectProfileEvidence } from "../projectProfile/profileEvidence.ts";
import { createPiBrainReadTools } from "../brain/brainReadTools.ts";
import { migrations } from "../../db/schema/index.ts";
import type { TriageOutput } from "./triageSchema.ts";

const setup = autonomyFixture("xuanwu-project-independence-");
async function legacy() {
  const f = await setup();
  const id = f.chats["chat-a"]!;
  f.db.sqlite.run("update inbox_chats set project_binding='user_bound', project_id='demo-project' where id=?", [id]);
  return { ...f, id };
}

for (const confidence of [0.9, 0.6]) {
  test(`legacy bound chat selects another project at confidence ${confidence}`, async () => {
    const f = await legacy();
    createProject(f.db, { id: "other", name: "Other", cwd: "/tmp" });
    const job = buildTriageJob(f.db, getInboxChat(f.db, f.id)!, new Date());
    const context = buildTriageContext(f.db, job);
    const output: TriageOutput = { summary: "", decisions: [{
      event_refs: context.triage_refs, conclusion: "triage_issue", reason: "r", confidence: 0.9, risk: "low",
      issue: { title: "修复", body: "b", project_id: "other", project_confidence: confidence }
    }] };
    const run = createInboxTriageRun(f.db, { inbox_chat_id: f.id, first_event_id: 0, last_event_id: 0, trigger: "manual", prompt_version: "test" });
    const result = applyTriageDecisions(f.db, { job, context, runId: run.id, bundleId: 0, plan: planTriageDecisions(output, context) });
    expect(getActionProposal(f.db, result.decisions[0]!.proposal_id)!.actions[0]!.payload)
      .toMatchObject({ project_id: "other", project_confirmation_required: confidence < 0.7 });
  });
}

test("legacy binding cannot supply reminder ownership or project memory scope", async () => {
  const f = await legacy();
  const job = buildTriageJob(f.db, getInboxChat(f.db, f.id)!, new Date());
  const context = buildTriageContext(f.db, job);
  const output: TriageOutput = { summary: "", decisions: [{
    event_refs: context.triage_refs, conclusion: "reminder", reason: "r", confidence: 0.95, risk: "low",
    reminder: { text: "交周报", due_at: "2026-12-01T10:00:00Z" },
    memories: [{ text: "项目使用 Bun 运行测试", kind: "project_fact", about: "project" }]
  }] };
  const run = createInboxTriageRun(f.db, { inbox_chat_id: f.id, first_event_id: 0, last_event_id: 0, trigger: "manual", prompt_version: "test" });
  const result = applyTriageDecisions(f.db, { job, context, runId: run.id, bundleId: 0, plan: planTriageDecisions(output, context) });
  expect(getActionProposal(f.db, result.decisions[0]!.proposal_id)!.actions[0]!.payload).not.toHaveProperty("project_id");
  expect(f.db.sqlite.query("select id from pi_memory_items where scope='project' and scope_id='demo-project'").all()).toEqual([]);
});

test("chat HTTP view and brain tool do not expose project_binding", async () => {
  const f = await legacy();
  const view = await f.call(`/api/pi/inbox/chats/${f.id}`);
  expect(view.status).toBe(200);
  expect(view.body.chat).not.toHaveProperty("project_binding");
  const tool = createPiBrainReadTools(f.db).find((tool) => tool.name === "inbox_chat_read")!;
  const result = await tool.execute("test", { chat_id: f.id } as never, undefined, undefined, {} as never);
  expect(JSON.stringify(result)).not.toContain("project_binding");
});

test("bound contacts are not project profile evidence", async () => {
  const f = await legacy();
  const evidence = collectProfileEvidence(f.db, getProject(f.db, "demo-project")!);
  expect(evidence.evidence.filter((item) => item.kind === "inbox")).toEqual([]);
});

test("registered migration clears all legacy bindings and preserves chats", async () => {
  const f = await legacy();
  f.db.sqlite.run("update inbox_chats set project_binding='user_bound', project_id='missing' where id=?", [f.chats["chat-b"]!]);
  const migration = migrations.find((item) => item.id === "123_clear_inbox_chat_project_bindings");
  expect(migration).toBeDefined();
  f.db.sqlite.exec(migration!.sql);
  expect(f.db.sqlite.query("select id from inbox_chats where project_binding!='none' or project_id!=''").all()).toEqual([]);
  expect(getInboxChat(f.db, f.id)?.label).toBe("chat-a-label");
  f.db.sqlite.exec(migration!.sql);
  expect(getInboxChat(f.db, f.id)?.project_binding).toBe("none");
});
