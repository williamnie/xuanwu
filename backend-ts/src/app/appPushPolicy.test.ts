import { expect, test } from "bun:test";
import { useTestDatabase } from "../testing/harness.ts";
import { flushAppPush } from "./appPush.ts";
import { writeUserSchedule } from "../pi/contact/userSchedule.ts";
import type { AppCard, AppFeedPage } from "./appContract.ts";
import { appCardPushPriority, auditPushSuppression, reserveOrdinaryPush } from "./appPushPolicy.ts";

const open = useTestDatabase("app-push-policy-");
const base: AppCard = {
  schema: "app.card.v1", id: "proposal:1", kind: "decide", tone: "wait", label: "Decision",
  subject_ref: { type: "action_proposal", id: "1" }, headline: "Proposal", updated_at: "",
  secondary: [], risk: "low"
};

test("drafts, to-dos and session links stay silent while blocked work bypasses the budget", () => {
  for (const intent of ["reply", "todo", "own_session_link"]) expect(appCardPushPriority({ ...base, intent })).toBe("silent");
  expect(appCardPushPriority({ ...base, id: "proposal:inbox-completion-reply:issue:8" })).toBe("silent");
  expect(appCardPushPriority({ ...base, intent: "reply" }, true)).toBe("ordinary");
  expect(appCardPushPriority({ ...base, intent: "todo" }, true)).toBe("ordinary");
  expect(appCardPushPriority({ ...base, intent: "task" })).toBe("ordinary");
  expect(appCardPushPriority({ ...base, intent: "action", risk: "high" })).toBe("interrupt");
  expect(appCardPushPriority({ ...base, subject_ref: { type: "work", id: "8" }, tone: "problem" })).toBe("interrupt");
});

test("ordinary group reservation is durable, limited to six in the user's day, and auditable", async () => {
  const db = await open();
  const before = new Date("2026-12-08T15:59:59Z");
  const after = new Date("2026-12-08T16:00:00Z");
  for (let index = 0; index < 6; index++) expect(reserveOrdinaryPush(db, `g${index}`, before, "Asia/Shanghai")).toBe(true);
  expect(reserveOrdinaryPush(db, "g0", before, "Asia/Shanghai")).toBe(true);
  expect(reserveOrdinaryPush(db, "g6", before, "Asia/Shanghai")).toBe(false);
  expect(reserveOrdinaryPush(db, "g6", after, "Asia/Shanghai")).toBe(true);
  for (let index = 0; index < 2; index++) auditPushSuppression(db, "card", "DAILY_BUDGET", before, "2026-12-07T16:00:00Z");
  expect(db.sqlite.query("select result from app_push_audit where card_id='card'").all()).toEqual([{ result: "SUPPRESSED_DAILY_BUDGET" }]);
});

test("push worker keeps silently suppressed cards in feed and delivers critical work beyond the cap", async () => {
  const db = await open();
  const time = new Date("2026-12-08T10:00:00Z");
  writeUserSchedule(db, { timezone: "Asia/Shanghai", off_duty: { hold_notices: false } });
  db.sqlite.run("insert into app_devices(id,name,token_hash,scope,push_token,created_at) values('phone','phone','hash','app','fake',?)", [time.toISOString()]);
  const normal = Array.from({ length: 7 }, (_, index) => ({ ...base, id: `ordinary-${index}`, intent: "task" }));
  const reply = { ...base, id: "reply", intent: "reply" };
  const blocked: AppCard = { ...base, id: "blocked", subject_ref: { type: "work", id: "blocked" }, tone: "problem" };
  const page: AppFeedPage = { contract: "app.v1", status: { waiting: 9, running: 0 },
    items: [...normal, reply, blocked].map((card) => ({ type: "card", id: card.id, at: time.toISOString(), card })) };
  const delivered: string[] = [];
  await flushAppPush(db, { send: async (_token, id) => { delivered.push(id); return "OK"; } }, time, page);
  expect(delivered).toEqual([...normal.slice(0, 6).map((card) => card.id), "blocked"]);
  expect(db.sqlite.query("select card_id,result from app_push_audit where result like 'SUPPRESSED_%' order by card_id").all()).toEqual([
    { card_id: "ordinary-6", result: "SUPPRESSED_DAILY_BUDGET" }, { card_id: "reply", result: "SUPPRESSED_SILENT" }
  ]);
});
