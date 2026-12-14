import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { insertIssue, insertProject, useTestDatabase } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { upsertInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { changeStandingInstruction, listStandingInstructions, saveStandingInstruction, type StandingMode } from "../../db/repositories/pi/standingInstructions.ts";
import { getActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage } from "../inbox/triageRunner.ts";
import { respondPrecedentAsk, runStandingAsk } from "./precedentAsk.ts";
import { readPrecedentAsk } from "./precedentAskItem.ts";
import { createStandingTools } from "./standingTool.ts";

// 全部为构造数据。
const database = useTestDatabase("standing-");
const NOW = new Date("2026-12-04T10:00:00.000Z");
const ISSUE = { conclusion: "triage_issue", issue: { title: "核对分支", body: "核对", project_id: "demo", project_confidence: 0.9 } };

async function setup(options: { mode?: StandingMode; texts?: string[]; split?: boolean; project?: boolean; hold?: "" | "own_work"; fail?: boolean } = {}) {
  const db = await database();
  insertProject(db);
  if (options.mode !== undefined || !("mode" in options)) saveStandingInstruction(db, {
    person_key: "im:u1", person_name: "同事A", message_kind: "deliver", project_id: "", action_label: "部署到 Dev", mode: options.mode ?? "auto", user_words: "以后直接做"
  }, "user:web", NOW);
  const events = (options.texts ?? ["推了 codex/a-page，分支你收到没"]).map((text, index) => {
    const stored = ingestInboxEvent(db, { type: "event", id: `m${index}`, occurred_at: `2026-12-04T09:5${index}:00.000Z`, chat: { key: "c1", type: "direct", label: "同事A" }, thread_key: "",
      sender: { key: "u1", name: "同事A" }, is_self: false, text, truncated: false, reply_target: { chat: "c1" }, hints: {}, url: null }, { source: "im", selfIds: ["me"], now: NOW });
    if (stored.status !== "stored") throw new Error(stored.status);
    return stored;
  });
  const refs = events.map((event) => `e${event.eventId}`);
  const base = { reason: "分支", risk: "low", confidence: 0.9, ...(options.project === false ? { conclusion: "ignore" } : ISSUE) };
  const decisions = options.split ? refs.map((ref) => ({ ...base, event_refs: [ref] })) : [{ ...base, event_refs: refs }];
  const approved: Array<{ id: string; actor: string; start: boolean }> = [];
  const deps = { approveProposal: async (id: string, actor: string, start: boolean) => { if (options.fail) throw new Error("offline"); approved.push({ id, actor, start }); return 77; } };
  let askIds: number[] = [];
  await runInboxTriage(db, buildTriageJob(db, getInboxChat(db, events[0]!.inboxChatId)!, NOW), new AbortController().signal, {
    model: async () => ({ output: { decisions, summary: "分支" }, model: "fake" }), now: () => NOW, rules: { compiled: "", hash: "" },
    onStandingAsks: async (ids) => { askIds = ids; for (const id of ids) await runStandingAsk(db, deps, id, () => options.hold ?? "", NOW); }
  });
  return { db, askIds, approved, deps };
}
const hold = (db: RunnerDatabase, id: number) => readPrecedentAsk(db, id)!.ask.standing!.hold;

test("a standing instruction starts the named action without asking, and is not counted as a precedent", async () => {
  const { db, askIds, approved } = await setup();
  expect(approved).toHaveLength(1);
  expect(approved[0]).toMatchObject({ start: true, actor: "standing:1" });
  expect((getActionProposal(db, approved[0]!.id)!.actions[0]!.payload as { title: string }).title).toContain("部署到 Dev");
  expect(readPrecedentAsk(db, askIds[0]!)!.status).toBe("actioned");
  expect(listStandingInstructions(db)[0]).toMatchObject({ uses: 1 });
  expect(db.sqlite.query("select state, action_label from handling_cases").all()).toEqual([{ state: "unknown", action_label: "" }]);
});

test("one delivery split into several decisions runs once", async () => {
  const { db, approved } = await setup({ texts: ["推了 codex/a-page", "还推了 codex/b-page"], split: true });
  expect(approved).toHaveLength(1);
  expect(listActionProposals(db)).toHaveLength(1);
  expect((getActionProposal(db, approved[0]!.id)!.actions[0]!.payload as { source_links: unknown[] }).source_links).toHaveLength(2);
});

test("what the sender says this time wins; unrelated messages are untouched", async () => {
  expect((await setup({ texts: ["推了 codex/a-page，先别部署"] })).askIds).toEqual([]);
  expect((await setup({ texts: ["首页标题能改一下吗"] })).askIds).toEqual([]);
});

test("keeps the card instead of acting when unsure", async () => {
  const own = await setup({ hold: "own_work" });
  expect([own.approved.length, hold(own.db, own.askIds[0]!), readPrecedentAsk(own.db, own.askIds[0]!)!.status]).toEqual([0, "own_work", "new"]);
  const noProject = await setup({ project: false });
  expect([noProject.approved.length, hold(noProject.db, noProject.askIds[0]!)]).toEqual([0, "no_project"]);
  const failed = await setup({ fail: true });
  expect([hold(failed.db, failed.askIds[0]!), readPrecedentAsk(failed.db, failed.askIds[0]!)!.status]).toEqual(["failed", "new"]);
  const secret = await setup({ texts: ["推了 codex/a-page，数据库密码也改了"] });
  expect([secret.approved.length, hold(secret.db, secret.askIds[0]!)]).toEqual([0, "sensitive"]);
});

test("ask always asks, ignore shows nothing", async () => {
  const ask = await setup({ mode: "ask" });
  expect([ask.approved.length, hold(ask.db, ask.askIds[0]!)]).toEqual([0, "ask_first"]);
  const ignored = await setup({ mode: "ignore" });
  expect(ignored.askIds).toEqual([]);
  expect(listActionProposals(ignored.db)).toEqual([]);
});

test("choosing always on a card does it now and saves the instruction; only the user can write one", async () => {
  const { db, deps, approved, askIds } = await setup({ mode: "ask" });
  changeStandingInstruction(db, 1, { revoke: true }, "user:web", NOW);
  const item = readPrecedentAsk(db, askIds[0]!)!;
  const { standing: _standing, ...ask } = item.ask;
  db.sqlite.run("update attention_inbox_items set schema_item_json=? where id=?", [JSON.stringify(ask), askIds[0]!]);
  expect(await respondPrecedentAsk(db, deps, askIds[0]!, "always", "user:web", NOW)).toMatchObject({ choice: "always", issue_id: 77 });
  expect(approved).toHaveLength(1);
  expect(listStandingInstructions(db)).toMatchObject([{ mode: "auto", action_label: "部署到 Dev", person_key: "im:u1", project_id: "demo" }]);
  for (const actor of ["", "pi", "triage", "standing:1"]) expect(() => changeStandingInstruction(db, 2, { mode: "ask" }, actor)).toThrow();
});

test("the chat tool only accepts the user's own lasting request", async () => {
  const db = await database();
  insertProject(db);
  upsertInboxPerson(db, { source: "im", person_key: "u1", display_name: "同事A" });
  const call = async (userPrompt: string, params: Record<string, unknown>, source = "runner_chat") =>
    (await createStandingTools(db, { source, sourceTurn: { id: "t1", userPrompt } })[0]!.execute("x", params as never, undefined, undefined, {} as never)).details as Record<string, unknown>;
  const set = { operation: "set", person: "同事A", action: "部署到 Dev" };
  expect(await call("这次直接部署吧", set)).toMatchObject({ saved: false });
  expect(await call("以后他发分支你直接部署 Dev，不用问我", set, "pi_heartbeat")).toMatchObject({ saved: false });
  expect(await call("以后他发分支你直接上，不用问我", { ...set, action: "部署到正式环境" })).toMatchObject({ saved: false });
  expect(await call("以后都不用问", { ...set, action: "回复收到" })).toMatchObject({ saved: false });
  expect(await call("以后都不用问", { ...set, person: "没有这人" })).toMatchObject({ saved: false });
  expect(listStandingInstructions(db)).toEqual([]);
  const saved = await call("以后他发分支你直接部署 Dev，不用问我", set);
  expect(saved).toMatchObject({ saved: true });
  expect(String(saved.tell_user)).toContain("同事A");
  expect(await call("做错了，这种还是先问我", { operation: "set", id: 1, mode: "ask" })).toMatchObject({ saved: true, instruction: { mode: "ask" } });
  expect(await call("撤销吧", { operation: "revoke", id: 1 })).toMatchObject({ saved: true, instruction: { active: false } });
});

test("only the card answer, the chat tool, and the user API write instructions", () => {
  const root = join(import.meta.dir, "../../..");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
  const writers = files(join(root, "src")).filter((file) => /\b(?:save|change)StandingInstruction\b/.test(readFileSync(file, "utf8"))).map((file) => relative(root, file)).sort();
  expect(writers).toEqual(["src/db/repositories/pi/standingInstructions.ts", "src/http/pi/piAutonomyApi.ts", "src/http/pi/standingApi.ts", "src/pi/precedents/precedentAsk.ts", "src/pi/precedents/standingTool.ts"]);
});

// 2026-12-14 孟浩：同一个人隔半分钟又交付一次，不能再并行开第二个同类任务。
async function deliverTwice(firstStatus: "todo" | "in_progress") {
  const db = await database();
  insertProject(db);
  saveStandingInstruction(db, {
    person_key: "im:u1", person_name: "同事A", message_kind: "deliver", project_id: "", action_label: "部署到 Dev", mode: "auto", user_words: "以后直接做"
  }, "user:web", NOW);
  const approved: Array<{ id: string; dependsOn?: number[]; issueId: number }> = [];
  const deps = { approveProposal: async (id: string, _actor: string, _start: boolean, options?: { dependsOn?: number[] }) => {
    const issueId = insertIssue(db, { title: "部署", description: "## 要做什么\n部署", status: approved.length === 0 ? firstStatus : "todo" });
    approved.push({ id, issueId, ...(options?.dependsOn ? { dependsOn: options.dependsOn } : {}) });
    return issueId;
  } };
  const deliver = async (key: string, at: string, text: string, issue: { title: string; body: string }) => {
    const stored = ingestInboxEvent(db, { type: "event", id: key, occurred_at: at, chat: { key: "c1", type: "direct", label: "同事A" }, thread_key: "",
      sender: { key: "u1", name: "同事A" }, is_self: false, text, truncated: false, reply_target: { chat: "c1" }, hints: {}, url: null }, { source: "im", selfIds: ["me"], now: NOW });
    if (stored.status !== "stored") throw new Error(stored.status);
    const decision = { conclusion: "triage_issue", reason: "部署", risk: "low", confidence: 0.9, event_refs: [`e${stored.eventId}`],
      issue: { ...issue, project_id: "demo", project_confidence: 0.9 } };
    await runInboxTriage(db, buildTriageJob(db, getInboxChat(db, stored.inboxChatId)!, new Date(at)), new AbortController().signal, {
      model: async () => ({ output: { decisions: [decision], summary: "部署" }, model: "fake" }), now: () => new Date(at), rules: { compiled: "", hash: "" },
      onStandingAsks: async (ids) => { for (const id of ids) await runStandingAsk(db, deps, id, () => "", new Date(at)); }
    });
  };
  await deliver("m1", "2026-12-04T09:50:00.000Z", "修复推到 codex/a-page 了，麻烦上下 dev", { title: "部署 a-page", body: "部署 codex/a-page 到 Dev" });
  await deliver("m2", "2026-12-04T09:50:34.000Z", "还有主页推到 codex/b-page，这两个麻烦上下 dev",
    { title: "合并 a-page 和 b-page 并部署 Dev", body: "把 codex/a-page 的修复和 codex/b-page 的主页调整一起部署到 Dev" });
  return { db, approved };
}

test("a second delivery joins the first task when it has not started", async () => {
  const { db, approved } = await deliverTwice("todo");
  expect(approved).toHaveLength(1);
  const issue = db.sqlite.query<{ description: string }, [number]>("select description from issues where id=?").get(approved[0]!.issueId)!;
  expect(issue.description).toContain("codex/b-page，这两个麻烦上下 dev");
  expect(issue.description).toContain("把 codex/a-page 的修复和 codex/b-page 的主页调整一起部署到 Dev");
  expect(db.sqlite.query("select count(*) as n from issue_events where issue_id=? and type='issue.inbox_followup.v1'").get(approved[0]!.issueId)).toEqual({ n: 1 });
});

test("a second delivery waits for the running task and keeps the model's merged reading", async () => {
  const { db, approved } = await deliverTwice("in_progress");
  expect(approved).toHaveLength(2);
  expect(approved[1]!.dependsOn).toEqual([approved[0]!.issueId]);
  const payload = getActionProposal(db, approved[1]!.id)!.actions[0]!.payload as { title: string; body: string };
  expect(payload.title).toContain("codex/a-page");
  expect(payload.title).toContain("codex/b-page");
  expect(payload.body).toContain("把 codex/a-page 的修复和 codex/b-page 的主页调整一起部署到 Dev");
});
