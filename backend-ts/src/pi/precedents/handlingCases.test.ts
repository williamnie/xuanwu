import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { findPrecedents, messageFeatures, quickMessageKind } from "./handlingCases.ts";
import { settleHandlingCases } from "./handlingCaseSettle.ts";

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
