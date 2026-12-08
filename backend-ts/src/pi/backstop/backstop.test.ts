import { expect, test } from "bun:test";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { upsertAutonomyRuleMode } from "../../db/repositories/pi/autonomyRules.ts";
import { inboxAutonomyActionType } from "../actions/inboxAutonomySkill.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { readInboxPersonalItems } from "../../http/work/commandCenterInboxItems.ts";
import { runInboxProposalAutonomy } from "../../http/pi/piInboxAutonomyExecution.ts";
import { collectBriefFacts } from "../briefs/briefFacts.ts";
import { formatFacts } from "../briefs/briefFormat.ts";
import { writeContactSettings } from "../contact/contactSettings.ts";
import { writeUserSchedule } from "../contact/userSchedule.ts";
import { remindUntouchedMatters, untouchedMatters } from "./remind.ts";

// 全部为构造数据。2026-12-03 是周四。
const open = useTestDatabase("backstop-");
const NOW = new Date("2026-12-03T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

async function setup(): Promise<RunnerDatabase> {
  const db = await open();
  insertProject(db);
  writeUserSchedule(db, { timezone: "UTC", workdays: [1, 2, 3, 4, 5], work_start: "09:00", work_end: "19:00" } as never);
  writeContactSettings(db, { enabled: true, channel: "feishu", chat_id: "owner" } as never);
  db.sqlite.run("insert into inbox_chats (id, source, chat_key, label, created_at, updated_at) values (1, 'im', 'c1', '同事A', ?, ?)", [ago(999), ago(999)]);
  message(db, 1, 170, "推了 codex/a-page，你收到没");
  return db;
}
function message(db: RunnerDatabase, id: number, minutes: number, content: string, self = false): void {
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, is_self, inbox_status, occurred_at)
    values (?, 'im', ?, ?, 'message', ?, 1, ?, ?, 'covered', ?)`, [id, `x${id}`, `x${id}`, content, self ? "me" : "u1", self ? 1 : 0, ago(minutes)]);
}
function proposal(db: RunnerDatabase, minutes: number, type = "issue.create"): void {
  createActionProposal(db, { id: "p1", origin: "inbox", skill_run_id: "inbox_triage_run:1", source_item_ids: ["inbox_chat:1"], summary: "把 a-page 部署到 Dev", evidence_refs: ["external_event:1"], status: "proposed", confidence: 0.9,
    actions: [{ id: "a1", type, payload: { title: "把 a-page 部署到 Dev", body: "部署", status: "triage", project_id: "demo", inbox_chat_id: 1, source: "im", skill_key: "site-dev", skill_id: "site-dev" }, risk: "low", requires_approval: true }] } as never, new Date(ago(minutes)));
}
function triageIssue(db: RunnerDatabase, minutes: number): void {
  db.sqlite.run(`insert into issues (id, project_id, title, status, source_turn_id, source_excerpt, created_at, updated_at)
    values (7, 'demo', '把 a-page 部署到 Dev', 'triage', 'inbox_chat:1', 'external_event:1', ?, ?)`, [ago(minutes), ago(minutes)]);
}
function turn(db: RunnerDatabase, minutes: number, text: string): void {
  db.sqlite.run("insert into external_agent_sessions(id,agent,session_id,device_id,machine,cwd,branch,title,updated_at) values('claude:s1','claude','s1','d1','mini','/repo','','上 Dev',?)", [ago(minutes)]);
  db.sqlite.run("insert into external_agent_turns(session_key,seq,user_text,prompted_at) values('claude:s1',1,?,?)", [text, ago(minutes)]);
}
const notices = (db: RunnerDatabase) => db.sqlite.query<{ text: string }, []>("select json_extract(payload_json,'$.content') as text from pi_notification_intents where kind='pi_user_notice'").all().map((row) => row.text);

test("reminds once after two hours without any action, not before", async () => {
  const early = await setup();
  proposal(early, 90);
  expect(remindUntouchedMatters(early, NOW)).toBe(0);
  const db = await setup();
  proposal(db, 125);
  expect(remindUntouchedMatters(db, NOW)).toBe(1);
  expect(notices(db)[0]).toContain("同事A：把 a-page 部署到 Dev");
  expect(remindUntouchedMatters(db, new Date(NOW.getTime() + 600_000))).toBe(0);
  expect(notices(db)).toHaveLength(1);
});

test("stays quiet when the user replied, is working on it, is off duty, or it is old", async () => {
  const replied = await setup(); proposal(replied, 125); message(replied, 2, 60, "好，我来弄", true);
  expect(remindUntouchedMatters(replied, NOW)).toBe(0);
  const working = await setup(); proposal(working, 125); turn(working, 130, "把 codex/a-page 合到 dev 上部署");
  expect(remindUntouchedMatters(working, NOW)).toBe(0);
  const night = await setup(); proposal(night, 125);
  expect(remindUntouchedMatters(night, new Date("2026-12-03T22:00:00.000Z"))).toBe(0);
  const old = await setup(); proposal(old, 60 * 30);
  expect(remindUntouchedMatters(old, NOW)).toBe(0);
});

test("reminds right away when they ask again after cooldown, not within 15 minutes", async () => {
  const tooEarly = await setup();
  proposal(tooEarly, 4);
  tooEarly.sqlite.run("insert into inbox_decisions (triage_run_id, inbox_chat_id, conclusion, reason, event_ids_json, created_at) values (2, 1, 'ignore', 'self_handled', '[]', ?)", [ago(1)]);
  expect(remindUntouchedMatters(tooEarly, NOW)).toBe(0);

  const db = await setup();
  proposal(db, 20);
  db.sqlite.run("insert into inbox_decisions (triage_run_id, inbox_chat_id, conclusion, reason, event_ids_json, created_at) values (2, 1, 'ignore', 'self_handled', '[]', ?)", [ago(5)]);
  expect(remindUntouchedMatters(db, NOW)).toBe(1);
  expect(notices(db)[0]).toContain("又来问了");
});

test("the card still shows, with a note that the user seems to be on it, and nothing runs by itself", async () => {
  const db = await setup();
  proposal(db, 5, "skill.run");
  turn(db, 12, "部署 codex/a-page");
  const [card] = readInboxPersonalItems(db, NOW);
  expect(String(card!.inbox!.working)).toContain("上 Dev");
  const run = async (target: RunnerDatabase) => {
    upsertAutonomyRuleMode(target, { action_type: inboxAutonomyActionType(getActionProposal(target, "p1")!.actions[0]!), source: "im", scope_kind: "chat", scope_key: "1" }, "auto", "user");
    return runInboxProposalAutonomy({ database: target } as never, "p1", { now: NOW }).then((result) => ({ rule: result.decision?.result, status: result.status }), () => ({ rule: "auto", status: "tried" }));
  };
  expect(await run(db)).toEqual({ rule: "auto", status: "asked" });
  expect(getActionProposal(db, "p1")!.status).toBe("proposed");
  const unrelated = await setup();
  proposal(unrelated, 5, "skill.run");
  turn(unrelated, 12, "部署 codex/other-page");
  expect(readInboxPersonalItems(unrelated, NOW)[0]!.inbox!.working).toBeUndefined();
  // 没在做同一件事的照常往下执行：会产生动作记录（这里没有执行器，动作本身做不成）。
  await run(unrelated);
  const actions = (target: RunnerDatabase) => target.sqlite.query("select id from pi_actions").all().length;
  expect([actions(db), actions(unrelated)]).toEqual([0, 1]);
});

test("the evening brief lists what was left untouched; the morning one does not", async () => {
  const db = await setup();
  triageIssue(db, 200);
  expect(untouchedMatters(db, NOW).map((item) => item.ref)).toEqual(["issue:7"]);
  const evening = collectBriefFacts(db, { kind: "evening", now: NOW });
  expect(evening.forgotten).toEqual([{ title: "把 a-page 部署到 Dev", who: "同事A", at: ago(200) }]);
  expect(formatFacts(evening)).toContain("可能忘了");
  expect(collectBriefFacts(db, { kind: "morning", now: NOW }).forgotten).toEqual([]);
});
