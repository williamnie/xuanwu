import { expect, test } from "bun:test";
import { getActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { listAutonomyRules } from "../../db/repositories/pi/autonomyRules.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { saveStandingInstruction, listStandingInstructions } from "../../db/repositories/pi/standingInstructions.ts";
import { listIssues } from "../../db/repositories/issues.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import { buildTriageJob } from "../../pi/inbox/inboxScheduler.ts";
import { runInboxTriage } from "../../pi/inbox/triageRunner.ts";
import { readPrecedentAsk } from "../../pi/precedents/precedentAskItem.ts";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import { createRouter } from "../router.ts";
import { registerStandingRoutes, runStandingAsks } from "./standingApi.ts";

// 全部为构造数据；这里走真实的提案执行和入队，不用假依赖。
const database = useTestDatabase("standing-api-");

async function run(options: { confidence?: number; desktop?: boolean } = {}) {
  const now = new Date();
  const db = await database();
  insertProject(db);
  saveStandingInstruction(db, { person_key: "im:u1", person_name: "同事A", message_kind: "deliver", project_id: "", action_label: "部署到 Dev", mode: "auto", user_words: "以后直接做" }, "user:web", now);
  const stored = ingestInboxEvent(db, { type: "event", id: "m1", occurred_at: new Date(now.getTime() - 300_000).toISOString(), chat: { key: "c1", type: "direct", label: "同事A" }, thread_key: "",
    sender: { key: "u1", name: "同事A" }, is_self: false, text: "推了 codex/a-page，分支你收到没", truncated: false, reply_target: { chat: "c1" }, hints: {}, url: null }, { source: "im", selfIds: ["me"], now });
  if (stored.status !== "stored") throw new Error(stored.status);
  if (options.desktop) db.sqlite.run(`insert into agent_turns (id, session_id, turn_id, origin, provider, user_text, started_at, status) values ('t1','s1','t1','desktop_hook','codex','把 codex/a-page 部署到 dev',?,'running')`, [now.toISOString()]);
  let ids: number[] = [];
  await runInboxTriage(db, buildTriageJob(db, getInboxChat(db, stored.inboxChatId)!, now), new AbortController().signal, {
    model: async () => ({ output: { decisions: [{ event_refs: [`e${stored.eventId}`], conclusion: "triage_issue", reason: "分支", risk: "low", confidence: 0.9,
      issue: { title: "核对分支", body: "核对", project_id: "demo", project_confidence: options.confidence ?? 0.95 } }], summary: "" }, model: "fake" }),
    now: () => now, rules: { compiled: "", hash: "" }, onStandingAsks: (value) => { ids = value; return runStandingAsks({ database: db, startProjectLoop: () => undefined } as never, value, now); }
  });
  return { db, ask: readPrecedentAsk(db, ids[0]!)! };
}

test("runs through the real pipeline: one queued task, recorded as automatic rather than a user approval", async () => {
  const { db, ask } = await run();
  expect(ask.status).toBe("actioned");
  const issues = listIssues(db, {});
  expect(issues.map((issue) => [issue.project_id, issue.status])).toEqual([["demo", "todo"]]);
  expect(issues[0]!.title).toContain("部署到 Dev");
  expect(issues[0]!.description).toMatch(/## 最终目的\n部署到 Dev（依据：用户交代过[\s\S]*## 要做什么[\s\S]*## 来源[\s\S]*## 原文[\s\S]*codex\/a-page/);
  expect(getActionProposal(db, listActionProposals(db)[0]!.id)).toMatchObject({ approved_by: "inbox_autonomy" });
  expect(listAutonomyRules(db).map((rule) => [rule.mode, rule.streak, rule.approved_count, rule.auto_runs])).toEqual([["ask", 0, 0, 1]]);
  expect(db.sqlite.query("select count(*) as n from pi_brain_events where origin='owner_decision'").get()).toEqual({ n: 0 });
});

test("an uncertain project or the user's own ongoing work leaves the card", async () => {
  const guessed = await run({ confidence: 0.4 });
  expect([guessed.ask.status, guessed.ask.ask.standing!.hold, listIssues(guessed.db, {}).length]).toEqual(["new", "no_project", 0]);
  const busy = await run({ desktop: true });
  expect([busy.ask.status, busy.ask.ask.standing!.hold, listIssues(busy.db, {}).length]).toEqual(["new", "own_work", 0]);
});

test("the API lists, changes, and revokes for the user only", async () => {
  const { db } = await run();
  const router = createRouter();
  registerStandingRoutes(router, { database: db });
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => await router.handle(new Request(`http://x/api/pi/standing-instructions${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  expect(await (await call("GET", "")).json()).toMatchObject([{ id: 1, mode: "auto", uses: 1 }]);
  const refused = await call("PATCH", "/1", { mode: "ask" }, { "x-xuanwu-managed-execution": "1" }).then((response) => response.status, (error) => error.status);
  expect(refused).toBe(403);
  expect(await (await call("PATCH", "/1", { mode: "ask" })).json()).toMatchObject({ mode: "ask" });
  expect((await call("DELETE", "/1")).status).toBe(200);
  expect(listStandingInstructions(db)).toEqual([]);
});
