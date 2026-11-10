import { expect, test } from "bun:test";
import { autonomyFixture, SOURCE } from "./piInboxAutonomy.testFixture.ts";
import { upsertAutonomyRuleMode } from "../../db/repositories/pi/autonomyRules.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getPiAction, listPiActions } from "../../db/repositories/pi/actions.ts";
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { approveAndExecuteActionProposal } from "./piActionProposalExecution.ts";
const setup = autonomyFixture("proposal-retry-");

async function failedIssue() {
  const f = await setup();
  const proposal = f.inboxProposal({ type: "issue.create", payload: {
    title: "Repair", body: "Repair", project_id: "missing", status: "triage", inbox_chat_id: f.chats["chat-a"], source: SOURCE
  } });
  upsertAutonomyRuleMode(f.db, { action_type: "issue.create", source: SOURCE, scope_kind: "chat", scope_key: String(f.chats["chat-a"]) }, "auto", "user");
  expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("asked");
  const failed = listPiActions(f.db, {})[0]!;
  expect(failed.status).toBe("failed");
  expect(getActionProposal(f.db, proposal.id)?.status).toBe("proposed");
  return { ...f, proposal, failed };
}

test("automatic failure then manual approval retries once, preserves audit and replays completed retry", async () => {
  const f = await failedIssue();
  await runInboxProposalAutonomy(f.context, f.proposal.id);
  expect(listPiActions(f.db, {})).toHaveLength(1);
  const input = { proposalID: f.proposal.id, actor: "user", actionEdits: {
    [f.proposal.actions[0]!.id]: { payload: { project_id: "demo-project" } }
  } };
  const result = await approveAndExecuteActionProposal(f.context, input);
  expect(result.status).toBe("approved");
  expect(result.executions[0]!.execution_status).toBe("completed");
  expect(result.executions[0]!.pi_action_id).not.toBe(f.failed.id);
  expect(getPiAction(f.db, f.failed.id)?.status).toBe("failed");
  expect(f.db.sqlite.query("select id from issues").all()).toHaveLength(1);
  const audit = f.db.sqlite.query<{ payload_json: string }, [string]>(
    "select payload_json from pi_action_events where action_id=? and event_type='proposal_retry'"
  ).get(result.executions[0]!.pi_action_id);
  expect(JSON.parse(audit!.payload_json).retry_of).toBe(f.failed.id);
  expect(getPiAction(f.db, result.executions[0]!.pi_action_id)?.gate_decision).toBe("ask");
  const replay = await approveAndExecuteActionProposal(f.context, input);
  expect(replay.executions[0]!.pi_action_id).toBe(result.executions[0]!.pi_action_id);
  expect(listPiActions(f.db, {})).toHaveLength(2);
  expect(f.db.sqlite.query("select id from issues").all()).toHaveLength(1);
});

test("failed manual retry keeps the proposal actionable and auto never adds an attempt", async () => {
  const f = await failedIssue();
  const retry = await approveAndExecuteActionProposal(f.context, { proposalID: f.proposal.id, actor: "user" });
  expect(retry.executions[0]!.execution_status).toBe("failed");
  expect(retry.status).toBe("proposed");
  expect(listPiActions(f.db, {})).toHaveLength(2);
  await runInboxProposalAutonomy(f.context, f.proposal.id);
  expect(listPiActions(f.db, {})).toHaveLength(2);
  const done = await approveAndExecuteActionProposal(f.context, {
    proposalID: f.proposal.id, actor: "user",
    actionEdits: { [f.proposal.actions[0]!.id]: { payload: { project_id: "demo-project" } } }
  });
  expect(done.status).toBe("approved");
  expect(done.executions[0]!.execution_status).toBe("completed");
  expect(listPiActions(f.db, {})).toHaveLength(3);
  expect(f.db.sqlite.query("select id from issues").all()).toHaveLength(1);
});

test("reminder insert failure rolls back automation; manual approval creates one reminder", async () => {
  const f = await setup();
  const proposal = f.inboxProposal();
  upsertAutonomyRuleMode(f.db, { action_type: "reminder.create", source: SOURCE, scope_kind: "chat", scope_key: String(f.chats["chat-a"]) }, "auto", "user");
  f.db.sqlite.run("create temp trigger reject_reminder before insert on pi_reminders begin select raise(abort, 'fixture failure'); end");
  expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("asked");
  expect(listPiActions(f.db, {})[0]!.status).toBe("failed");
  expect(f.db.sqlite.query("select id from automation_definitions").all()).toHaveLength(0);
  expect(f.db.sqlite.query("select id from pi_reminders").all()).toHaveLength(0);
  f.db.sqlite.run("drop trigger reject_reminder");
  const result = await approveAndExecuteActionProposal(f.context, { proposalID: proposal.id, actor: "user" });
  expect(result.status).toBe("approved");
  expect(result.executions[0]!.execution_status).toBe("completed");
  await approveAndExecuteActionProposal(f.context, { proposalID: proposal.id, actor: "user" });
  expect(f.db.sqlite.query("select id from automation_definitions").all()).toHaveLength(1);
  expect(f.db.sqlite.query("select id from pi_reminders").all()).toHaveLength(1);
});

test("failed after a committed issue is not safe to retry", async () => {
  const f = await setup();
  const proposal = f.inboxProposal({ type: "issue.create" });
  upsertAutonomyRuleMode(f.db, { action_type: "issue.create", source: SOURCE, scope_kind: "chat", scope_key: String(f.chats["chat-a"]) }, "auto", "user");
  f.bus.observe(event => { if (event.type === "pi.action_completed") throw new Error("fixture post-commit observer error"); });
  expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("asked");
  expect(listPiActions(f.db, {})[0]!.status).toBe("failed");
  expect(f.db.sqlite.query("select id from issues").all()).toHaveLength(1);
  const result = await approveAndExecuteActionProposal(f.context, { proposalID: proposal.id, actor: "user" });
  expect(result.status).toBe("proposed");
  expect(result.executions[0]!.execution_status).toBe("failed");
  expect(listPiActions(f.db, {})).toHaveLength(1);
  expect(f.db.sqlite.query("select id from issues").all()).toHaveLength(1);
});

for (const status of ["pending", "approved", "executing", "completed"]) test(`existing ${status} action keeps its idempotency key`, async () => {
  const f = await failedIssue();
  const { updatePiAction } = await import("../../db/repositories/pi/actions.ts");
  updatePiAction(f.db, f.failed.id, { status });
  const result = await approveAndExecuteActionProposal(f.context, { proposalID: f.proposal.id, actor: "user" });
  expect(result.executions[0]!.pi_action_id).toBe(f.failed.id);
  expect(listPiActions(f.db, {})).toHaveLength(1);
});

test("failed action on an already approved proposal cannot start a retry", async () => {
  const f = await failedIssue();
  const { approveActionProposal } = await import("../../db/repositories/pi/actionProposals.ts");
  approveActionProposal(f.db, f.proposal.id, "user");
  const result = await approveAndExecuteActionProposal(f.context, { proposalID: f.proposal.id, actor: "user" });
  expect(result.executions[0]!.pi_action_id).toBe(f.failed.id);
  expect(listPiActions(f.db, {})).toHaveLength(1);
});

test("concurrent manual approvals share the retry generation", async () => {
  const f = await failedIssue();
  const input = { proposalID: f.proposal.id, actor: "user", actionEdits: {
    [f.proposal.actions[0]!.id]: { payload: { project_id: "demo-project" } }
  } };
  const results = await Promise.all([approveAndExecuteActionProposal(f.context, input), approveAndExecuteActionProposal(f.context, input)]);
  expect(results[0]!.executions[0]!.pi_action_id).toBe(results[1]!.executions[0]!.pi_action_id);
  expect(listPiActions(f.db, {})).toHaveLength(2);
  expect(f.db.sqlite.query("select id from issues").all()).toHaveLength(1);
});
