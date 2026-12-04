import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { findPrecedents, messageFeatures, messageKindIn, quickMessageKind } from "./handlingCases.ts";
import { requeueNewKinds, settleHandlingCases } from "./handlingCaseSettle.ts";

const open = useTestDatabase("handling-cases-");
const NOW = new Date("2026-12-03T12:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

function chat(db: RunnerDatabase): void {
  db.sqlite.run("insert into inbox_chats (id, source, chat_key, label, created_at, updated_at) values (1, 'im', 'c1', '同事A', ?, ?)", [ago(999), ago(999)]);
}
function event(db: RunnerDatabase, id: number, hours: number, content: string, self = false): void {
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, is_self, inbox_status, occurred_at)
    values (?, 'im', ?, ?, 'message', ?, 1, ?, ?, 'covered', ?)`, [id, `x${id}`, `x${id}`, content, self ? "me" : "u1", self ? 1 : 0, ago(hours)]);
}
function decision(db: RunnerDatabase, id: number, hours: number, conclusion: string, eventIds: number[]): void {
  db.sqlite.run("insert into inbox_decisions (id, triage_run_id, inbox_chat_id, conclusion, event_ids_json, created_at) values (?, ?, 1, ?, ?, ?)",
    [id, id, conclusion, JSON.stringify(eventIds), ago(hours)]);
}
function settled(db: RunnerDatabase, id: number, hours: number, label: string, extra: { person?: string; project?: string; certainty?: string } = {}): void {
  db.sqlite.run(`insert into handling_cases (decision_id, inbox_chat_id, person_key, project_id, message_kind, action_label, certainty, state, occurred_at, settled_at)
    values (?, 1, ?, ?, 'deliver', ?, ?, 'settled', ?, ?)`, [id, extra.person ?? "im:u1", extra.project ?? "site", label, extra.certainty ?? "observed", ago(hours), ago(hours)]);
}
const answer = (value: unknown, seen: string[] = []): TriageModel => async (request) => { seen.push(request.userPrompt); return { output: JSON.stringify(value) }; };

describe("message features", () => {
  test("recognises branches and commits, not order ids or session links", () => {
    expect(messageFeatures("已推送到 codex/tools-cta，提交 937945b")).toMatchObject({ branches: ["codex/tools-cta"], commits: ["937945b"] });
    expect(quickMessageKind("看看收到没 提交号：cc96157")).toBe("deliver");
    expect(quickMessageKind("订单 680ad320-5c6f-4e52-9e9c-72a24c3b24a3 没到账")).toBeNull();
    expect(quickMessageKind("交易 2000001269721873 提交失败")).toBeNull();
    expect(quickMessageKind("语音一下？")).toBeNull();
    const report = `接口说明：${"字段含义与取值范围。".repeat(20)}已合入 release/20261109-demo，提交 5bf758f`;
    expect(quickMessageKind(report)).toBeNull();
    expect(quickMessageKind(`${report}，已推送`)).toBe("deliver");
  });
});

describe("precedents", () => {
  const find = (db: RunnerDatabase, projectId = "site") => findPrecedents(db, { chatId: 1, personKey: "im:u1", kind: "deliver", projectId, now: NOW });
  test("counts what the user did and calls it stable only with enough agreement", async () => {
    const db = await open();
    expect(find(db)).toBeNull();
    settled(db, 1, 30, "部署到 Dev"); settled(db, 2, 20, "部署到 Dev");
    expect(find(db)).toMatchObject({ total: 2, stable_action: "" });
    settled(db, 3, 10, "部署到 Dev");
    expect(find(db)).toMatchObject({ scope: "person_project", total: 3, stable_action: "部署到 Dev" });
    settled(db, 4, 5, "回复说明");
    expect(find(db)?.stable_action).toBe("");
  });
  test("never borrows from another person, ignores excluded and old cases, widens across projects", async () => {
    const db = await open();
    settled(db, 1, 10, "部署到 Dev", { person: "im:someone-else" });
    settled(db, 2, 24 * 70, "部署到 Dev");
    expect(find(db)).toBeNull();
    settled(db, 3, 9, "部署到 Dev", { project: "other" }); settled(db, 4, 8, "部署到 Dev", { project: "other" }); settled(db, 5, 7, "部署到 Dev");
    expect(find(db)).toMatchObject({ scope: "person", total: 3 });
    db.sqlite.run("update handling_cases set excluded=1 where decision_id=5");
    expect(find(db)?.total).toBe(2);
  });
  test("the same practice under different names is one habit; production is not Dev", async () => {
    const db = await open();
    ["部署到 Dev", "合并并部署到 Dev", "部署到 Dev", "合并并部署到 Dev", "部署到 Dev"].forEach((label, i) => settled(db, i + 1, 10 + i, label));
    expect(find(db)).toMatchObject({ total: 5, stable_action: "部署到 Dev", actions: [{ label: "部署到 Dev", count: 5 }] });
    settled(db, 8, 2, "部署到正式环境"); settled(db, 9, 1, "上线到正式环境");
    expect(find(db)?.stable_action).toBe("");
    expect(find(db)?.actions).toHaveLength(2);
  });
  test("a recent change of habit is not stable", async () => {
    const db = await open();
    for (let i = 0; i < 8; i++) settled(db, i + 1, 100 + i, "部署到 Dev");
    settled(db, 20, 2, "回复说明"); settled(db, 21, 1, "回复说明");
    expect(find(db)?.stable_action).toBe("");
  });
});

describe("settling", () => {
  test("uses what the user did afterwards as evidence and cites it", async () => {
    const db = await open();
    chat(db);
    event(db, 10, 20, "三个分支你收到没 codex/a 937945b"); decision(db, 1, 19.9, "triage_issue", [10]);
    event(db, 11, 18, "已经部署到 Dev 了", true);
    db.sqlite.run("insert into projects (id, name, cwd, created_at, updated_at) values ('site', 'site', '/tmp/site', ?, ?)", [ago(999), ago(999)]);
    db.sqlite.run("insert into issues (id, project_id, title, description, status, created_at, updated_at) values (5, 'site', '核对分支', 'external_event:10', 'done', ?, ?)", [ago(19.8), ago(19)]);
    db.sqlite.run("insert into issues (id, project_id, title, description, status, created_at, updated_at) values (6, 'site', '合并并部署 Dev', '分支 codex/a', 'done', ?, ?)", [ago(18.5), ago(18.1)]);
    const seen: string[] = [];
    expect(await settleHandlingCases(db, answer({ kind: "deliver", action: "合并并部署到 Dev", evidence: ["n2", "n3"] }, seen), { now: NOW })).toMatchObject({ settled: 1 });
    expect(seen[0]).toContain("n1 "); expect(seen[0]).toContain("核对分支"); expect(seen[0]).toContain("合并并部署 Dev"); expect(seen[0]).toContain("已经部署到 Dev 了");
    expect(findPrecedents(db, { chatId: 1, personKey: "im:u1", kind: "deliver", now: NOW })).toMatchObject({ total: 1, actions: [{ label: "合并并部署到 Dev", weight: 1 }] });
    expect(await settleHandlingCases(db, answer({}), { now: NOW })).toEqual({ settled: 0, unknown: 0, waiting: 0, failed: 0 });
  });
  test("waits for evidence, then gives up as unknown; an uncited guess is not a precedent", async () => {
    const db = await open();
    chat(db);
    event(db, 10, 20, "codex/a 937945b 推好了"); decision(db, 1, 20, "triage_issue", [10]);
    const never: TriageModel = async () => { throw new Error("must not be called"); };
    expect(await settleHandlingCases(db, never, { now: NOW })).toMatchObject({ waiting: 1 });
    expect(await settleHandlingCases(db, never, { now: new Date(NOW.getTime() + 60 * 3_600_000) })).toMatchObject({ unknown: 1 });
    event(db, 12, 30, "codex/b 1a2b3c4 推好了"); decision(db, 2, 30, "reply_draft", [12]); event(db, 13, 29, "好", true);
    expect(await settleHandlingCases(db, answer({ kind: "deliver", action: "部署到 Dev", evidence: ["n9"] }), { now: NOW })).toMatchObject({ settled: 0, unknown: 1 });
  });
  test("chitchat costs no model call, and a model failure is retried later", async () => {
    const db = await open();
    chat(db);
    event(db, 10, 20, "哈哈"); decision(db, 1, 20, "ignore", [10]);
    event(db, 12, 20, "这个按钮坏了"); decision(db, 2, 20, "triage_issue", [12]); event(db, 13, 19, "修好了", true);
    const failing: TriageModel = async () => { throw new Error("offline"); };
    expect(await settleHandlingCases(db, failing, { now: NOW })).toMatchObject({ unknown: 1, failed: 1 });
    expect(await settleHandlingCases(db, answer({ kind: "problem", action: "修复问题", evidence: ["n1"] }), { now: NOW })).toMatchObject({ settled: 1 });
  });
});

describe("backfill", () => {
  test("handles delivered branches first, leaves other messages for the normal pass, and records the kind triage looks up", async () => {
    const db = await open();
    chat(db);
    event(db, 10, 200, "推了 codex/a，麻烦上 dev"); decision(db, 1, 199, "triage_issue", [10]);
    event(db, 11, 198, "已经上了", true);
    for (let i = 0; i < 6; i++) { event(db, 20 + i, 100 - i, "周会改到几点？"); decision(db, 10 + i, 99 - i, "reply_draft", [20 + i]); }
    const result = await settleHandlingCases(db, answer({ kind: "request", action: "部署到 Dev", evidence: ["n1"] }), { now: NOW, onlyQuickKinds: true, max: 60 });
    expect(result).toEqual({ settled: 1, unknown: 0, waiting: 0, failed: 0 });
    expect(db.sqlite.query("select decision_id, message_kind from handling_cases").all()).toEqual([{ decision_id: 1, message_kind: "deliver" }]);
    expect(findPrecedents(db, { chatId: 1, personKey: "im:u1", kind: "deliver", now: NOW })?.total).toBe(1);
  });
  test("stops after three model failures in a row", async () => {
    const db = await open();
    chat(db);
    for (let i = 0; i < 6; i++) { event(db, 10 + i * 2, 50 - i, `推了 codex/b${i}`); event(db, 11 + i * 2, 49.5 - i, "好", true); decision(db, i + 1, 49.8 - i, "triage_issue", [10 + i * 2]); }
    const result = await settleHandlingCases(db, async () => { throw new Error("down"); }, { now: NOW, onlyQuickKinds: true, max: 60 });
    expect(result.failed).toBe(3);
  });
});

describe("the other side accepted what the user delivered", () => {
  const kind = (db: RunnerDatabase, id: number, text: string) => messageKindIn(db, 1, { event_id: id, text });
  test("counts only after something was handed over, and not when it is a question or has a reservation", async () => {
    const db = await open();
    chat(db);
    event(db, 9, 30, "页面看了没问题，可以上正式");
    expect(kind(db, 9, "页面看了没问题，可以上正式")).toBeNull();
    event(db, 10, 20, "8 个页面已部署到 Dev，请验证", true);
    event(db, 11, 18, "x");
    for (const said of ["页面看了没问题，可以上正式", "OK了", "测过了，可以上线"]) expect(kind(db, 11, said)).toBe("confirm");
    for (const said of ["没问题吧～", "是不是没问题了？", "没问题，不过图标还要改", "没问题的话我就提", "好的", "没问题了 > 引用"]) expect([said, kind(db, 11, said)]).toEqual([said, said.startsWith("没问题了") ? "confirm" : null]);
    expect(kind(db, 11, "收到\n> 引用 同事A：没问题，可以上线")).toBeNull();
    event(db, 12, -40, "x");
    expect(kind(db, 12, "没问题了")).toBeNull();
  });
  test("settles with what the user said at review, and old unknown cases are looked at again once", async () => {
    const db = await open();
    chat(db);
    event(db, 10, 60, "已部署到 Dev，请验证", true);
    event(db, 11, 59, "看了没问题，可以上正式"); decision(db, 1, 58.9, "ignore", [11]);
    event(db, 12, 50, "哈哈"); decision(db, 2, 49, "ignore", [12]);
    event(db, 13, 58, "上线了", true);
    db.sqlite.run("insert into projects (id, name, cwd, created_at, updated_at) values ('site', 'site', '/tmp/site', ?, ?)", [ago(999), ago(999)]);
    db.sqlite.run("insert into issues (id, project_id, title, description, status, created_at, updated_at) values (5, 'site', '上线页面', 'external_event:11', 'done', ?, ?)", [ago(58.8), ago(58)]);
    db.sqlite.run("insert into issue_events (issue_id, type, payload, created_at) values (5, 'issue.human_revision_requested.v1', ?, ?)", [JSON.stringify({ feedback: "要发到正式环境才算完" }), ago(58.2)]);
    for (const id of [1, 2]) db.sqlite.run("insert into handling_cases (decision_id, inbox_chat_id, event_ids_json, state, occurred_at, settled_at) values (?, 1, ?, 'unknown', ?, ?)", [id, JSON.stringify([id === 1 ? 11 : 12]), ago(59), ago(50)]);
    expect(requeueNewKinds(db, NOW)).toBe(1);
    expect(requeueNewKinds(db, NOW)).toBe(0);
    const seen: string[] = [];
    expect(await settleHandlingCases(db, answer({ kind: "other", action: "上线到正式环境", evidence: ["n1"] }, seen), { now: NOW })).toMatchObject({ settled: 1 });
    expect(seen[0]).toContain("用户验收时说：要发到正式环境才算完");
    expect(findPrecedents(db, { chatId: 1, personKey: "im:u1", kind: "confirm", now: NOW })).toMatchObject({ total: 1, actions: [{ label: "上线到正式环境" }] });
  });
});
