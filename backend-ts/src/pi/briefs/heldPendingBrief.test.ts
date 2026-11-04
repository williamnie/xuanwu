import { describe, expect, test } from "bun:test";
import { createPiAction, getPiAction, updatePiAction } from "../../db/repositories/pi/actions.ts";
import { createPiNotificationIntent, getPiNotificationIntent, listPiNotificationIntents, type PiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";
import { configure, contactFixture, CHAT, fromOwner, OFF_DUTY, ON_DUTY, SH } from "../../http/pi/piContact.testFixture.ts";
import { handleContactCommand } from "../../http/pi/piContactCommands.ts";
import { routeNotification } from "../../notifications/unifiedNotificationPipeline.ts";
import { reconcileContactDeliveries } from "../contact/contactDelivery.ts";
import { runPendingDigestOnce } from "../contact/pendingDigest.ts";
import { collectBriefFacts } from "./briefFacts.ts";
import { createBrief } from "./briefs.ts";

const setup = contactFixture("held-pending-brief-");
type Fixture = Awaited<ReturnType<typeof setup>>;
const fallback = async () => { throw new Error("fixture has no model"); };
const MORNING = SH("2026-11-02T08:45:00");

function action(f: Fixture, id: string) {
  const item = createPiAction(f.db, {
    id, action_type: "reminder.create", status: "pending", gate_decision: "ask", project_id: "demo-project",
    rationale: `交周报 ${id}`, payload_json: JSON.stringify({ title: `交周报 ${id}`, due_at: "2030-11-03T09:00:00.000Z" })
  });
  f.db.sqlite.run("update pi_actions set created_at=? where id=?", [OFF_DUTY.toISOString(), item.id]);
  return item;
}

function heldCard(f: Fixture, id: string, kind = "pi_action_pending", target = CHAT): PiNotificationIntent {
  const result = routeNotification(f.db, {
    kind, content: "有一项操作需要确认", summary: `PI action ${id} pending approval`,
    idempotencyKey: `card:${kind}:${id}:${target}`, notificationType: "fixture_pending_card", projectID: "demo-project",
    payload: { action_id: id }, routes: [{ channel: "telegram", chatID: target }], now: OFF_DUTY
  })[0]!;
  expect(result.intent.state).toBe(target === CHAT ? "aggregated" : "agent_pending");
  return result.intent;
}

function briefIntent(f: Fixture, briefId: number): PiNotificationIntent {
  return listPiNotificationIntents(f.db, { kind: "brief" }).find(intent => JSON.parse(intent.payload_json).brief_id === briefId)!;
}

function receipt(f: Fixture, intent: PiNotificationIntent, status: string, ref = "") {
  f.db.sqlite.run("update sync_outbox set status=?,provider_request_ref=?,sent_at=? where id=?", [status, ref, MORNING.toISOString(), intent.sent_outbox_id]);
  reconcileContactDeliveries(f.db, MORNING);
}

describe("brief takeover of held decision cards", () => {
  test.each(["pi_action_pending", "pi_needs_user"])("%s is rendered as a numbered Chinese decision and only acknowledged after receipt", async kind => {
    const f = await setup(); configure(f);
    const item = action(f, "approval-1");
    const card = heldCard(f, item.id, kind);
    const brief = await createBrief(f.db, { kind: "morning", now: MORNING, write: fallback });
    expect(brief.body).toContain("#1 建提醒：交周报 approval-1");
    expect(brief.body).not.toContain(`PI action ${item.id} pending approval`);
    expect(brief.facts.engineering.held_project_summaries).toEqual([]);
    expect(brief.facts.pending[0]!.action_ref).toBe(`pi_action:${item.id}`);
    expect(brief.delivery_status).toBe("queued");
    const carrier = briefIntent(f, brief.id);
    expect(JSON.parse(carrier.payload_json).covered_intent_ids).toContain(card.id);
    expect(getPiNotificationIntent(f.db, card.id)).toMatchObject({ state: "aggregated", sent_outbox_id: 0 });
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY }).status).toBe("skipped");

    receipt(f, carrier, "sent", "provider-confirmed");
    expect(getPiNotificationIntent(f.db, card.id)).toMatchObject({ state: "sent", sent_outbox_id: carrier.sent_outbox_id });
    const result = await handleContactCommand({ ...f.context, now: () => MORNING }, fromOwner("批准 1"));
    expect(result.handled && result.reply).toContain("已批准 #1：建提醒：交周报 approval-1");
    expect(result.handled && result.reply).not.toContain("没成功");
    expect(getPiAction(f.db, item.id)).toMatchObject({ status: "completed", approved_by: "contact:telegram" });
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY }).status).toBe("skipped");
    expect(f.db.sqlite.query<{ n: number }, []>("select count(*) n from sync_outbox").get()!.n).toBe(1);
  });

  test("unknown retains responsibility without acknowledging cards; a definite failure restores the numbered decision", async () => {
    const f = await setup(); configure(f);
    const item = action(f, "delivery-failure");
    const card = heldCard(f, item.id);
    const brief = await createBrief(f.db, { kind: "manual", now: MORNING, write: fallback });
    const carrier = briefIntent(f, brief.id);
    receipt(f, carrier, "unknown");
    expect(getPiNotificationIntent(f.db, card.id)).toMatchObject({ state: "aggregated", sent_outbox_id: 0 });
    expect(collectBriefFacts(f.db, { kind: "manual", now: ON_DUTY }).pending).toEqual([]);
    expect(runPendingDigestOnce(f.db, { now: ON_DUTY }).status).toBe("skipped");

    receipt(f, carrier, "failed");
    const retry = await createBrief(f.db, { kind: "manual", now: ON_DUTY, write: fallback });
    expect(retry.body).toContain("#1 建提醒：交周报 delivery-failure");
    const retryCarrier = briefIntent(f, retry.id);
    expect(retryCarrier.sent_outbox_id).not.toBe(carrier.sent_outbox_id);
    expect(getPiNotificationIntent(f.db, card.id)).toMatchObject({ state: "aggregated", sent_outbox_id: 0 });
    receipt(f, retryCarrier, "sent", "retry-confirmed");
    expect(getPiNotificationIntent(f.db, card.id)).toMatchObject({ state: "sent", sent_outbox_id: retryCarrier.sent_outbox_id });
  });

  test("a project destination retains its own held card when the owner brief is delivered", async () => {
    const f = await setup(); configure(f);
    const item = action(f, "project-route");
    const card = createPiNotificationIntent(f.db, {
      idempotency_key: "project-card", kind: "pi_action_pending", state: "aggregated", decision: "aggregate",
      project_id: "demo-project", target_channel: "telegram", target_chat_id: "project-room",
      payload_json: { action_id: item.id }, summary: "项目群待决通知"
    });
    const brief = await createBrief(f.db, { kind: "manual", now: MORNING, write: fallback });
    const carrier = briefIntent(f, brief.id);
    expect(JSON.parse(carrier.payload_json).covered_intent_ids).not.toContain(card.id);
    receipt(f, carrier, "sent", "owner-confirmed");
    expect(getPiNotificationIntent(f.db, card.id)).toMatchObject({ state: "aggregated", sent_outbox_id: 0, target_chat_id: "project-room" });
  });

  test("unmapped needs-user notifications remain visible and are not silently discarded", async () => {
    const f = await setup(); configure(f);
    const card = createPiNotificationIntent(f.db, {
      idempotency_key: "unmapped-needs-user", kind: "pi_needs_user", state: "aggregated", decision: "aggregate",
      target_channel: "telegram", target_chat_id: CHAT, summary: "构建过程需要你确认下一步",
      payload_json: { issue_id: 12 }
    });
    const brief = await createBrief(f.db, { kind: "manual", now: MORNING, write: fallback });
    expect(brief.facts.pending).toEqual([]);
    expect(brief.body).toContain("构建过程需要你确认下一步");
    const carrier = briefIntent(f, brief.id);
    expect(JSON.parse(carrier.payload_json).covered_intent_ids).toContain(card.id);
    receipt(f, carrier, "sent", "unmapped-confirmed");
    expect(getPiNotificationIntent(f.db, card.id)!.state).toBe("sent");
  });

  test("pending items beyond the brief limit are neither exposed as internal summaries nor acknowledged", async () => {
    const f = await setup(); configure(f);
    const cards = Array.from({ length: 21 }, (_, n) => {
      const item = action(f, `item-${String(n).padStart(2, "0")}`);
      return heldCard(f, item.id);
    });
    const brief = await createBrief(f.db, { kind: "manual", now: MORNING, write: fallback });
    expect(brief.facts.pending).toHaveLength(20);
    expect(brief.facts.engineering.held_project_summaries).toEqual([]);
    expect(brief.body).not.toContain("PI action");
    const carrier = briefIntent(f, brief.id);
    const covered = JSON.parse(carrier.payload_json).covered_intent_ids as string[];
    expect(covered).toHaveLength(20);
    const unshown = cards.find(card => !covered.includes(card.id))!;
    receipt(f, carrier, "sent", "limited-brief-confirmed");
    expect(getPiNotificationIntent(f.db, unshown.id)).toMatchObject({ state: "aggregated", sent_outbox_id: 0 });
    const next = collectBriefFacts(f.db, { kind: "manual", now: ON_DUTY });
    expect(next.pending).toHaveLength(1);
    expect(next.pending[0]!.action_ref).toBe(`pi_action:${JSON.parse(unshown.payload_json).action_id}`);
  });

  test("a multi-subject card is not acknowledged until every still-pending member was shown", async () => {
    const f = await setup(); configure(f);
    const refs = Array.from({ length: 21 }, (_, n) => `pi_action:${action(f, `batch-${String(n).padStart(2, "0")}`).id}`);
    const card = createPiNotificationIntent(f.db, {
      idempotency_key: "multi-card", kind: "pi_needs_user", state: "aggregated", decision: "aggregate",
      target_channel: "telegram", target_chat_id: CHAT, summary: "PI action batch pending",
      payload_json: { notification_subjects: refs }
    });
    const brief = await createBrief(f.db, { kind: "manual", now: MORNING, write: fallback });
    expect(brief.facts.pending).toHaveLength(20);
    const carrier = briefIntent(f, brief.id);
    expect(JSON.parse(carrier.payload_json).covered_intent_ids).not.toContain(card.id);
    receipt(f, carrier, "sent", "partial-confirmed");
    expect(getPiNotificationIntent(f.db, card.id)).toMatchObject({ state: "aggregated", sent_outbox_id: 0 });
  });

  test("already resolved known card members can be settled without repeating an obsolete question", async () => {
    const f = await setup(); configure(f);
    const item = action(f, "resolved");
    const card = heldCard(f, item.id);
    updatePiAction(f.db, item.id, { status: "rejected" });
    const brief = await createBrief(f.db, { kind: "manual", now: MORNING, write: fallback });
    expect(brief.facts.pending).toEqual([]);
    expect(brief.body).not.toContain("PI action");
    const carrier = briefIntent(f, brief.id);
    expect(JSON.parse(carrier.payload_json).covered_intent_ids).toContain(card.id);
    receipt(f, carrier, "sent", "resolved-confirmed");
    expect(getPiNotificationIntent(f.db, card.id)!.state).toBe("sent");
  });
});
