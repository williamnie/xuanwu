import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../db/database.ts";
import { createProject } from "../db/repositories/projects.ts";
import { writeInboxAutonomySettings } from "../pi/actions/inboxAutonomySettings.ts";
import { getInboxChat } from "../db/repositories/inbox/inboxChats.ts";
import { buildTriageJob } from "../pi/inbox/inboxScheduler.ts";
import { runInboxTriage } from "../pi/inbox/triageRunner.ts";
import { EventBus } from "../events/bus.ts";
import { ingestInboxEvent } from "../pi/inbox/inboxIngest.ts";
import { setAutoTriageEnabled } from "../pi/inbox/triageSettings.ts";
import { upsertAutonomyRuleMode } from "../db/repositories/pi/autonomyRules.ts";
import { listActionProposals } from "../db/repositories/pi/actionProposals.ts";
import { startInboxTriageRuntime } from "./inboxTriage.startup.ts";

for (const mode of ["auto", "deny", "ask", "failure"] as const) test(`runtime triage applies ${mode}`, async () => {
  const root = await mkdtemp(join(tmpdir(), "triage-runtime-"));
  const db = await openDatabase({ stateDir: root });
  let stop: (() => Promise<void>) | undefined;
  try {
    createProject(db, { id: "demo", name: "Demo", cwd: root });
    writeInboxAutonomySettings(db, { default_auto_triage_issue: false });
    const old = new Date(Date.now() - 3600_000);
    const event = ingestInboxEvent(db, {
      type: "event", id: "runtime-message", occurred_at: old.toISOString(),
      chat: { key: "chat", type: "direct", label: "chat" }, thread_key: "",
      sender: { key: "alice", name: "Alice" }, is_self: false,
      text: "登录页白屏，请修复", truncated: false, reply_target: {}, hints: {}, url: ""
    }, { source: "test-im", selfIds: [], now: old });
    if (event.status !== "stored") throw new Error(event.status);
    setAutoTriageEnabled(db, true, old);
    if (mode !== "ask") upsertAutonomyRuleMode(db, {
      action_type: "issue.create", source: "test-im", scope_kind: "chat", scope_key: String(event.inboxChatId)
    }, mode === "failure" ? "auto" : mode, "user");
    const originalJob = buildTriageJob(db, getInboxChat(db, event.inboxChatId)!, new Date());
    const model = async () => ({ output: { summary: "白屏", decisions: [{
        event_refs: [`e${event.eventId}`], conclusion: "triage_issue", reason: "需要修复",
        issue: { title: "修复白屏", body: "登录页白屏", project_id: mode === "failure" ? "" : "demo", project_confidence: 1 },
        risk: "low", confidence: 0.9
      }] } });
    stop = startInboxTriageRuntime(db, new EventBus(), { intervalMs: 5, modelAvailable: () => true, model });
    for (let i = 0; i < 200 && !listActionProposals(db).length; i++) await Bun.sleep(10);
    await stop(); stop = undefined;
    const proposals = listActionProposals(db);
    expect(proposals).toHaveLength(1);

    expect(proposals[0]!.status).toBe(mode === "auto" ? "approved" : mode === "deny" ? "rejected" : "proposed");
    const replay = await runInboxTriage(db, originalJob, new AbortController().signal, { model });
    expect(replay.status).toBe("failed");
    let rerunCalls = 0;
    stop = startInboxTriageRuntime(db, new EventBus(), {
      intervalMs: 5, modelAvailable: () => true,
      model: async () => { rerunCalls++; throw new Error("covered messages must not run again"); }
    });
    await Bun.sleep(30);
    await stop(); stop = undefined;
    expect(rerunCalls).toBe(0);
    expect(listActionProposals(db)).toHaveLength(1);
    expect(db.sqlite.query("select id from pi_actions").all()).toHaveLength(mode === "auto" || mode === "failure" ? 1 : 0);
    const issues = db.sqlite.query("select status from issues").all();
    expect(issues).toEqual(mode === "auto" ? [{ status: "triage" }] : []);
  } finally {
    await stop?.(); db.close(); await rm(root, { recursive: true, force: true });
  }
});

test("autonomy leaves confirmation solely on the pending Gate action", async () => {
  const root = await mkdtemp(join(tmpdir(), "triage-gate-"));
  const db = await openDatabase({ stateDir: root });
  try {
    createProject(db, { id: "demo", name: "Demo", cwd: root });
    const { createActionProposal, getActionProposal } = await import("../db/repositories/pi/actionProposals.ts");
    const { createPendingPiAction } = await import("../pi/actions/actionEngine.ts");
    const { runInboxProposalAutonomy } = await import("../http/pi/piInboxAutonomyExecution.ts");
    const { getPiAction } = await import("../db/repositories/pi/actions.ts");
    const { resolvePiActionDecision } = await import("../http/pi/piActionDecision.ts");
    const seeded = ingestInboxEvent(db, {
      type: "event", id: "gate-message", occurred_at: new Date().toISOString(),
      chat: { key: "gate", type: "direct", label: "Gate" }, thread_key: "",
      sender: { key: "alice", name: "Alice" }, is_self: false, text: "修复问题",
      truncated: false, reply_target: {}, hints: {}, url: ""
    }, { source: "test-im", selfIds: [] });
    if (seeded.status !== "stored") throw new Error(seeded.status);
    const proposal = createActionProposal(db, {
      origin: "inbox", skill_run_id: "gate-test", source_item_ids: [`inbox_chat:${seeded.inboxChatId}`], summary: "Gate confirmation",
      actions: [{ id: "create", type: "issue.create", risk: "low", requires_approval: true,
        payload: { inbox_chat_id: seeded.inboxChatId, title: "Gate confirmation", project_id: "demo", status: "triage", source: "test-im" } }]
    });
    upsertAutonomyRuleMode(db, {
      action_type: "issue.create", source: "test-im", scope_kind: "source", scope_key: ""
    }, "auto", "user");
    // Model an existing Gate decision; autonomy must preserve its confirmation requirement.
    const created = createPendingPiAction(db, { source: "action_proposal" }, {
      actionType: "issue.create", idempotencyKey: `action-proposal:${proposal.id}:create`,
      payload: proposal.actions[0]!.payload, riskOverride: { requiresConfirmation: true, riskLevel: "low" }
    }) as { action_id: string };
    expect(getPiAction(db, created.action_id)?.status).toBe("pending");
    expect(await runInboxProposalAutonomy({ database: db }, proposal.id)).toMatchObject({
      status: "auto_pending_gate", pi_action_id: created.action_id
    });
    expect(getActionProposal(db, proposal.id)).toMatchObject({ status: "approved", approved_by: "inbox_autonomy" });
    expect(getPiAction(db, created.action_id)?.status).toBe("pending");
    expect(db.sqlite.query("select id from issues").all()).toHaveLength(0);
    await resolvePiActionDecision({ database: db }, { actionID: created.action_id, decision: "approve", actor: "user" });
    expect(getPiAction(db, created.action_id)?.status).toBe("completed");
    expect(getActionProposal(db, proposal.id)?.status).toBe("approved");
    expect((await runInboxProposalAutonomy({ database: db }, proposal.id)).status).toBe("skipped");
    expect(db.sqlite.query("select id from issues").all()).toHaveLength(1);
  } finally {
    db.close(); await rm(root, { recursive: true, force: true });
  }
});
