import { writeUserSchedule } from "../pi/contact/userSchedule.ts";
import { expect, test } from "bun:test";
import { useTestDatabase } from "../testing/harness.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { createContextBundle } from "../db/repositories/contextBundles.ts";
import { createAttentionInboxItem, createIntakeRun } from "../db/repositories/intakeRuns.ts";
import { projectAppFeed } from "./feedProjection.ts";
import { markAgentSessionSeen } from "./externalAgentSessions.ts";
import { flushAppPush } from "./appPush.ts";
import { saveSessionNotifyMode } from "./sessionNotifyMode.ts";
import { applyContinuationUpdate } from "./sessionContinuationStore.ts";
import { homeAgentSessionCards, LINKED_CONTINUATION_INTENT, linkedContinuationCards, OWN_SESSION_LINK_MESSAGE_PREFIX } from "./linkedSessionContinuations.ts";

// 全部为构造数据。
const database = useTestDatabase("linked-session-continuations-");
const KEY = "codex:01a207e1-0000-7000-8000-000000000001";
const T0 = new Date("2026-11-24T02:31:47.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

function seed(db: RunnerDatabase, resolution: Record<string, unknown> = { choice: "continue", proposal_id: "", fallback_reason: "" }) {
  db.sqlite.run(`insert into external_agent_sessions(id,agent,session_id,device_id,machine,cwd,branch,title,updated_at,last_turn_at,seen_at)
    values(?,?,?,?,?,?,?,?,?,?,?)`, [KEY, "codex", KEY.slice(6), "session-hook:local:test", "mini", "/repo/web", "app-dev", "Review MR 245",
    "2026-11-23T10:14:09.000Z", "2026-11-23T10:14:09.000Z", "2026-11-23T11:00:00.000Z"]);
  const bundle = createContextBundle(db, { source: "dingtalk", created_by: "system", reason: "test", trigger: "manual", event_refs: [1],
    window: { from: T0.toISOString(), to: T0.toISOString() }, source_query: {} }, T0);
  const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "test", status: "succeeded", input_summary: {} }, T0);
  const item = createAttentionInboxItem(db, { kind: "attention", source: "dingtalk", bundle_id: bundle.id, intake_run_id: run.id,
    title: "复查修复后的 MR", summary: "许威洋说修好了", primary_intent: "own_session_link", suggested_actions: ["continue"], confidence: 0.9,
    evidence_refs: ["external_event:1"], schema_item: { session_key: KEY, resolution } }, T0);
  db.sqlite.run("update attention_inbox_items set status='actioned' where id=?", [item.id]);
  const id = crypto.randomUUID();
  db.sqlite.run(`insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,status,created_at,updated_at)
    values(?,?,?,?,?,?,?,?,?)`, [id, KEY, `${OWN_SESSION_LINK_MESSAGE_PREFIX}${item.id}`, "session-hook:local:test", "/repo/web",
    "（玄武转来）请接着做：复查修复后的 MR", "sending", T0.toISOString(), T0.toISOString()]);
  return id;
}

const feedCard = (db: RunnerDatabase, now: Date) => projectAppFeed(db, now).page.items.find(item => item.type === "card" && item.id === `agent_session:${KEY}`);

test("玄武转进会话的续聊：在跑计入顶部，跑完立刻出跑完了，先不看之后收起", async () => {
  const db = await database();
  const message = seed(db);
  applyContinuationUpdate(db, { message_id: message, status: "running", turn_id: "t1" }, at(0));

  let page = projectAppFeed(db, at(1)).page;
  expect(page.status.running).toBe(1);
  expect(feedCard(db, at(1))).toMatchObject({ card: { kind: "running", tone: "run", label: "在跑", headline: "复查修复后的 MR", secondary: [] } });
  expect(homeAgentSessionCards(db, at(1)).map(card => card.subject_ref.id)).toEqual([KEY]);

  applyContinuationUpdate(db, { message_id: message, status: "completed", text: "复查了 MR !246，两个 P1 都修好了。", turn_id: "t1" }, at(4));
  page = projectAppFeed(db, at(4)).page;
  expect(page.status.running).toBe(0);
  const done = feedCard(db, at(4));
  expect(done).toMatchObject({ card: { kind: "delivered", tone: "done", label: "codex · 跑完了", secondary: [{ label: "先不看", decision: "approve" }] } });
  // 不等桌面未读延迟（默认在跑完一段时间后才出）。
  expect(linkedContinuationCards(db, at(4))).toHaveLength(1);

  markAgentSessionSeen(db, KEY, at(5));
  expect(feedCard(db, at(5))).toBeUndefined();
});

test("没送进会话出失败卡；发送当场失败、已退回另开任务的不重复提示", async () => {
  const db = await database();
  const message = seed(db);
  applyContinuationUpdate(db, { message_id: message, status: "failed", reason: "本轮执行失败" }, at(1));
  expect(feedCard(db, at(2))).toMatchObject({ card: { kind: "decide", tone: "problem", label: "codex · 没送进会话", body: "本轮执行失败" } });
  markAgentSessionSeen(db, KEY, at(3));
  expect(feedCard(db, at(3))).toBeUndefined();

  const other = await database();
  const fellBack = seed(other, { choice: "continue", proposal_id: "p1", fallback_reason: "电脑离线" });
  applyContinuationUpdate(other, { message_id: fellBack, status: "failed", reason: "电脑离线" }, at(1));
  expect(linkedContinuationCards(other, at(2))).toEqual([]);
});

test("之后从手机或电脑接着聊，就回到桌面会话卡的规则", async () => {
  const db = await database();
  const message = seed(db);
  applyContinuationUpdate(db, { message_id: message, status: "completed", text: "好了", turn_id: "t1" }, at(2));
  db.sqlite.run(`insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,status,created_at,updated_at)
    values(?,?,?,?,?,?,?,?,?)`, [crypto.randomUUID(), KEY, "app-1", "session-hook:local:test", "/repo/web", "再看看", "running", at(3).toISOString(), at(3).toISOString()]);
  expect(linkedContinuationCards(db, at(4))).toEqual([]);
});

test("玄武转入的续聊跑完后即使关闭普通桌面会话推送，仍会推送提醒", async () => {
  const db = await database();
  saveSessionNotifyMode(db, "off");
  // T0 是上海时间周二上午，上班时间。
  writeUserSchedule(db, { timezone: "Asia/Shanghai" });
  db.sqlite.run("insert into app_devices(id,name,token_hash,scope,push_token,created_at) values('dev-1','phone','h','app','fcm-token',?)", [T0.toISOString()]);
  const message = seed(db);
  const pushed: Array<{ cardId: string; headline?: string; question?: boolean }> = [];
  const sender = {
    send: async (_token: string, cardId: string, _count: number, _group: string, _body?: string, notice?: { headline: string; question: boolean }) => {
      pushed.push({ cardId, headline: notice?.headline, question: notice?.question });
      return "OK" as const;
    }
  };
  applyContinuationUpdate(db, { message_id: message, status: "running", turn_id: "t1" }, at(0));
  await flushAppPush(db, sender, at(1));
  expect(pushed).toEqual([]);

  applyContinuationUpdate(db, { message_id: message, status: "completed", text: "复查了 MR !246，两个 P1 都修好了。", turn_id: "t1" }, at(4));
  expect(feedCard(db, at(4))).toMatchObject({ card: { kind: "delivered", intent: LINKED_CONTINUATION_INTENT } });
  await flushAppPush(db, sender, at(4));
  expect(pushed).toEqual([{ cardId: `agent_session:${KEY}`, headline: "复查修复后的 MR", question: false }]);
});

test("玄武转入的续聊跑完是普通进展：下班时间不打扰", async () => {
  const db = await database();
  // T0 是伦敦时间周二凌晨，下班时间。
  writeUserSchedule(db, { timezone: "Europe/London" });
  db.sqlite.run("insert into app_devices(id,name,token_hash,scope,push_token,created_at) values('dev-1','phone','h','app','fcm-token',?)", [T0.toISOString()]);
  const message = seed(db);
  const pushed: string[] = [];
  const sender = { send: async (_token: string, cardId: string) => { pushed.push(cardId); return "OK" as const; } };
  applyContinuationUpdate(db, { message_id: message, status: "completed", text: "复查了 MR !246，两个 P1 都修好了。", turn_id: "t1" }, at(4));
  await flushAppPush(db, sender, at(4));
  expect(pushed).toEqual([]);
});
