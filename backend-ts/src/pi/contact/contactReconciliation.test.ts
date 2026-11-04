import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiNotificationIntent, getPiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";
import { CHAT, configure, contactFixture, OFF_DUTY, ON_DUTY, SH } from "../../http/pi/piContact.testFixture.ts";
import { coveredContactIntentIDs, deliverVerbatimIntent, flushHeldContactIntents, reconcileContactDeliveries, sendContactMessage } from "./contactDelivery.ts";

const setup = contactFixture("contact-reconciliation-");

function observe(db: RunnerDatabase) {
  const metrics = { rows: 0, writes: 0, transactions: 0 };
  const sqlite = new Proxy(db.sqlite, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === "query") return (...args: unknown[]) => {
        const statement = Reflect.apply(value, target, args) as object;
        return new Proxy(statement, {
          get(inner, method) {
            const fn = Reflect.get(inner, method, inner);
            if (method === "all" || method === "get") return (...bindings: unknown[]) => {
              const result = Reflect.apply(fn, inner, bindings);
              metrics.rows += Array.isArray(result) ? result.length : result ? 1 : 0;
              return result;
            };
            return typeof fn === "function" ? fn.bind(inner) : fn;
          }
        });
      };
      if (property === "run") return (...args: unknown[]) => {
        if (/^\s*(update|insert|delete)/i.test(String(args[0]))) metrics.writes++;
        return Reflect.apply(value, target, args);
      };
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  const tracked: RunnerDatabase = {
    ...db, sqlite,
    transaction: inside => { metrics.transactions++; return db.transaction(inside); }
  };
  return { tracked, metrics };
}

function markOutbox(db: RunnerDatabase, outboxID: number, status: string, providerRef = "") {
  db.sqlite.run("update sync_outbox set status=?,provider_request_ref=?,sent_at=? where id=?", [status, providerRef, ON_DUTY.toISOString(), outboxID]);
}

async function historyFixture() {
  const f = await setup(); configure(f);
  const sent = sendContactMessage(f.db, { kind: "contact_test", text: "历史消息", idempotencyKey: "historical", now: ON_DUTY });
  markOutbox(f.db, sent.outboxID, "sent", "history-receipt");
  reconcileContactDeliveries(f.db, ON_DUTY);
  f.db.transaction(() => {
    for (let i = 0; i < 1200; i++) createPiNotificationIntent(f.db, {
      idempotency_key: `settled-${i}`, kind: "brief", state: "sent", sent_outbox_id: sent.outboxID,
      target_channel: "telegram", target_chat_id: CHAT,
      payload_json: { delivery_mode: "verbatim", covered_intent_ids: [`old-member-${i}`] }
    });
  }).immediate();
  return f;
}

describe("bounded contact reconciliation", () => {
  test("a historical sent parent still settles its leftover snapshot once", async () => {
    const f = await setup(); configure(f);
    const member = sendContactMessage(f.db, { kind: "pi_user_notice", text: "旧快照成员", idempotencyKey: "legacy-member", now: OFF_DUTY });
    const parent = sendContactMessage(f.db, { kind: "brief", text: "旧快照成员", idempotencyKey: "legacy-parent", now: ON_DUTY,
      payload: { covered_intent_ids: [member.intent!.id] } });
    markOutbox(f.db, parent.outboxID, "sent", "legacy-receipt");
    f.db.sqlite.run("update pi_notification_intents set state='sent' where id=?", [parent.intent!.id]);
    expect(coveredContactIntentIDs(f.db).has(member.intent!.id)).toBe(true);
    expect(reconcileContactDeliveries(f.db, ON_DUTY)).toBe(1);
    expect(getPiNotificationIntent(f.db, member.intent!.id)?.state).toBe("sent");
    const stable = observe(f.db);
    expect(reconcileContactDeliveries(stable.tracked, ON_DUTY)).toBe(0);
    expect(stable.metrics).toEqual({ rows: 0, writes: 0, transactions: 0 });
  });

  test("settled history neither materializes rows nor starts a writer transaction", async () => {
    const f = await historyFixture();
    const { tracked, metrics } = observe(f.db);
    expect(reconcileContactDeliveries(tracked, ON_DUTY)).toBe(0);
    expect(coveredContactIntentIDs(tracked)).toEqual(new Set());
    expect(metrics).toEqual({ rows: 0, writes: 0, transactions: 0 });
  });

  test("one new receipt settles only its snapshot amid large history; a repeat does no work", async () => {
    const f = await historyFixture();
    const member = sendContactMessage(f.db, { kind: "pi_user_notice", text: "快照内", idempotencyKey: "member", now: OFF_DUTY });
    const other = sendContactMessage(f.db, { kind: "pi_user_notice", text: "快照外", idempotencyKey: "other", now: OFF_DUTY });
    const parent = sendContactMessage(f.db, {
      kind: "brief", text: "快照内", idempotencyKey: "snapshot", now: ON_DUTY,
      payload: { covered_intent_ids: [member.intent!.id] }
    });
    const before = observe(f.db);
    expect(coveredContactIntentIDs(before.tracked)).toEqual(new Set([member.intent!.id]));
    expect(before.metrics.rows).toBe(1);
    markOutbox(f.db, parent.outboxID, "sent", "snapshot-receipt");
    const { tracked, metrics } = observe(f.db);
    expect(reconcileContactDeliveries(tracked, ON_DUTY)).toBe(1);
    expect(metrics.transactions).toBe(1);
    expect(metrics.writes).toBe(2);
    expect(metrics.rows).toBeLessThan(12);
    expect(getPiNotificationIntent(f.db, member.intent!.id)?.state).toBe("sent");
    expect(getPiNotificationIntent(f.db, other.intent!.id)?.state).toBe("aggregated");
    metrics.rows = metrics.writes = metrics.transactions = 0;
    expect(reconcileContactDeliveries(tracked, ON_DUTY)).toBe(0);
    expect(coveredContactIntentIDs(tracked)).toEqual(new Set());
    expect(metrics).toEqual({ rows: 0, writes: 0, transactions: 0 });
  });

  test("legacy premature sent, unknown and explicit failure retain their receipt semantics", async () => {
    const f = await setup(); configure(f);
    const queued = sendContactMessage(f.db, { kind: "contact_test", text: "测试", idempotencyKey: "legacy", now: ON_DUTY });
    f.db.sqlite.run("update pi_notification_intents set state='sent' where id=?", [queued.intent!.id]);
    markOutbox(f.db, queued.outboxID, "unknown");
    reconcileContactDeliveries(f.db, ON_DUTY);
    expect(getPiNotificationIntent(f.db, queued.intent!.id)?.state).toBe("queued");
    markOutbox(f.db, queued.outboxID, "failed", "possible-receipt");
    const stable = observe(f.db);
    expect(reconcileContactDeliveries(stable.tracked, ON_DUTY)).toBe(0);
    expect(stable.metrics.transactions).toBe(0);
    expect(getPiNotificationIntent(f.db, queued.intent!.id)?.state).toBe("queued");
    markOutbox(f.db, queued.outboxID, "failed");
    reconcileContactDeliveries(f.db, ON_DUTY);
    expect(getPiNotificationIntent(f.db, queued.intent!.id)?.state).toBe("failed");
  });

  test("nested reconciliation rolls back receipt settlement with its enclosing transaction", async () => {
    const f = await setup(); configure(f);
    const member = sendContactMessage(f.db, { kind: "pi_user_notice", text: "待发", idempotencyKey: "nested-member", now: OFF_DUTY });
    const parent = sendContactMessage(f.db, { kind: "brief", text: "待发", idempotencyKey: "nested-parent", now: ON_DUTY, payload: { covered_intent_ids: [member.intent!.id] } });
    markOutbox(f.db, parent.outboxID, "sent", "nested-receipt");
    expect(() => f.db.transaction(() => {
      expect(reconcileContactDeliveries(f.db, ON_DUTY)).toBe(1);
      expect(getPiNotificationIntent(f.db, member.intent!.id)?.state).toBe("sent");
      throw new Error("rollback parent");
    }).immediate()).toThrow("rollback parent");
    expect(getPiNotificationIntent(f.db, parent.intent!.id)?.state).toBe("queued");
    expect(getPiNotificationIntent(f.db, member.intent!.id)?.state).toBe("aggregated");
    expect(f.db.transaction(() => reconcileContactDeliveries(f.db, ON_DUTY)).immediate()).toBe(1);
  });

  test("verbatim replay looks up its own intent without loading settled history", async () => {
    const f = await historyFixture();
    const pending = createPiNotificationIntent(f.db, {
      idempotency_key: "single-lookup", kind: "contact_test", state: "agent_pending",
      target_channel: "telegram", target_chat_id: CHAT,
      payload_json: { delivery_mode: "verbatim", content: "单条" }
    });
    const { tracked, metrics } = observe(f.db);
    expect(deliverVerbatimIntent(tracked, pending, ON_DUTY).status).toBe("queued");
    expect(metrics.rows).toBeLessThan(25);
  });

  test("legacy capped entries with a flush time still wait for a brief", async () => {
    const f = await setup(); configure(f);
    const held = sendContactMessage(f.db, { kind: "pi_user_notice", text: "超过上限", idempotencyKey: "cap-legacy", now: OFF_DUTY });
    expect(held.intent?.error).toBe("off_duty");
    f.db.sqlite.run("update pi_notification_intents set error='daily_cap_reached' where id=?", [held.intent!.id]);
    expect(flushHeldContactIntents(f.db, { now: SH("2026-11-02T10:00:00") })).toMatchObject({ held: 0, informed: 0 });
    expect(f.db.sqlite.query("select id from sync_outbox").all()).toEqual([]);
  });
});
