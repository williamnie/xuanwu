import { expect, test } from "bun:test";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import { listPiActions, listPiActionEvents } from "../../db/repositories/pi.ts";
import { EventBus } from "../../events/bus.ts";
import { createPendingPiAction, executeSafePiAction, type PiActionContext } from "./actionEngine.ts";
import { MAX_CONVERSATION_DENIED_ACTIONS } from "./actionDenials.ts";
const openFixture = useTestDatabase();
const context = (conversationID = "denial-loop"): PiActionContext => ({
  conversationID, source: "pi_manager_cycle", authorization: { mode: "delegated", allowedActions: ["issue.read"], scope: { project_id: "demo" } }
});
const request = (payload: Record<string, unknown> = { issue_id: 785, operation: "enqueue" }) => ({
  actionType: "issue.state_repair", projectID: "demo", payload
});

test("50 repeated denied calls reuse one normalized-payload denial and never repeat writes or audit events", async () => {
  const db = await openFixture(); insertProject(db, "demo");
  const bus = new EventBus(), notifications: unknown[] = []; bus.observe(event => notifications.push(event));
  const ctx = { ...context(), bus };
  const first = await createPendingPiAction(db, ctx, request({ issue_id: 785, nested: { b: 2, a: [1, 2] } }));
  const changes = db.sqlite.query("select total_changes() n").get();
  for (let attempt = 1; attempt < 50; attempt++) {
    const repeated = await createPendingPiAction(db, ctx, { ...request({ nested: { a: [1, 2], b: 2 }, issue_id: 785 }), rationale: `retry ${attempt}` });
    expect(repeated).toEqual(first);
    expect(repeated.status).toBe("denied");
    expect(repeated.retry_advice).toContain("请不要重试");
    expect(repeated.retry_advice).toContain("请不要重试");
  }
  expect(listPiActions(db)).toHaveLength(1);
  expect(listPiActionEvents(db).map(event => event.event_type)).toEqual(["candidate", "gate_decision"]);
  expect(notifications).toHaveLength(1);
  expect(db.sqlite.query("select total_changes() n").get()).toEqual(changes);
});

test("denial identity distinguishes payload, array order, action type, explicit target and conversation", async () => {
  const db = await openFixture(); insertProject(db, "demo");
  const call = (ctx: PiActionContext, input: ReturnType<typeof request> & { issueID?: number }) => createPendingPiAction(db, ctx, input);
  const results = await Promise.all([
    call(context(), request({ values: [1, 2] })), call(context(), request({ values: [2, 1] })),
    call(context(), { ...request({ values: [1, 2] }), actionType: "issue.enqueue" }),
    call(context(), { ...request({ values: [1, 2] }), issueID: 786 }),
    call(context("other-conversation"), request({ values: [1, 2] }))
  ]);
  expect(new Set(results.map(result => result.action_id)).size).toBe(5);
  expect(listPiActions(db)).toHaveLength(5);
});

test("20 unique denials cap future denied writes while duplicate replay, execute, ask and snooze still work", async () => {
  const db = await openFixture(); insertProject(db, "demo");
  const ctx = context();
  const first = await createPendingPiAction(db, ctx, request({ variant: 0 }));
  for (let variant = 1; variant < MAX_CONVERSATION_DENIED_ACTIONS; variant++) await createPendingPiAction(db, ctx, request({ variant }));
  const changes = db.sqlite.query("select total_changes() n").get();
  for (let variant = 20; variant < 70; variant++) {
    const result = await createPendingPiAction(db, ctx, request({ variant }));
    expect(result).toMatchObject({ status: "denied", action_id: "", gate_reason: "conversation denied action limit reached" });
    expect(result.retry_advice).toContain("请不要重试");
  }
  expect(await createPendingPiAction(db, ctx, request({ variant: 0 }))).toEqual(first);
  expect(db.sqlite.query("select total_changes() n").get()).toEqual(changes);
  const permitted = { actionType: "issue.read", projectID: "demo", payload: {}, execute: () => ({ ok: true }) };
  for (let index = 0; index < 3; index++) expect(await executeSafePiAction(db, ctx, permitted)).toEqual({ ok: true });
  const ask = await createPendingPiAction(db, { ...ctx, authorization: { mode: "manual" } }, request());
  expect(ask.status).toBe("pending");
  const snooze = await createPendingPiAction(db, { ...ctx, authorization: { startsAt: "2099-01-01T00:00:00.000Z" } }, request());
  expect(snooze.status).toBe("snoozed");
  expect(listPiActions(db)).toHaveLength(25);
  expect(await createPendingPiAction(db, context("new-conversation"), request())).toMatchObject({ status: "denied", action_id: expect.any(String) });
  expect(listPiActions(db)).toHaveLength(26);
});

test("a newly allowed action is not trapped by a prior denial and explicit completed idempotency still replays", async () => {
  const db = await openFixture(); insertProject(db, "demo");
  const denied = await createPendingPiAction(db, context(), request());
  const authorized = { ...context(), authorization: { ...context().authorization, mode: "delegated" as const, allowedActions: ["issue.state_repair"] } };
  let executions = 0;
  expect(await executeSafePiAction(db, authorized, { ...request(), execute: () => ++executions })).toBe(1);
  expect(denied.status).toBe("denied"); expect(listPiActions(db)).toHaveLength(2);
  const keyed = { actionType: "issue.read", projectID: "demo", payload: {}, idempotencyKey: "completed-read", execute: () => ++executions };
  expect(await executeSafePiAction(db, context(), keyed)).toBe(2);
  const replay = await executeSafePiAction(db, { ...context(), authorization: { forbiddenActions: ["issue.read"] } }, keyed);
  expect(replay).toMatchObject({ status: "completed", result: 2 }); expect(executions).toBe(2);
});

test("safe-action denials share the guard, while missing conversation IDs are never grouped globally", async () => {
  const db = await openFixture(); insertProject(db, "demo");
  let executions = 0;
  for (let index = 0; index < 50; index++) {
    const result = await executeSafePiAction(db, context(), { ...request(), execute: () => ++executions });
    expect(result).toMatchObject({ status: "denied" });
  }
  expect(executions).toBe(0); expect(listPiActions(db)).toHaveLength(1);
  for (let index = 0; index < 3; index++) await createPendingPiAction(db, context(""), request());
  expect(listPiActions(db)).toHaveLength(4);
});
