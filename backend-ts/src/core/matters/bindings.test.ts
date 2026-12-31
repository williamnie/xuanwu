import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../db.ts";
import { mengHao, mengHaoAt } from "../exam/mengHao.ts";
import { reduceMatter } from "./decisions/index.ts";
import { planReply } from "../communication/replies/planReply.ts";
import { matterKey, recordFacts } from "./store.ts";
import type { Judgment, MatterSnapshot, ReplyBinding } from "./contracts.ts";

const m = mengHao();
const { facts: all, snapshot, conversation } = mengHaoAt(m, m.facts[4].receivedAt);
// 两份责任尚无主人答复，排除夹具中另一会话的“收到”，只改变草稿绑定。
const facts = all.filter(f => f.nativeId !== "e2");
const events = snapshot.events.filter(e => e.evidence.nativeId !== "e2");
const req = snapshot.events[0].evidence;
const delivery = snapshot.events[3].evidence;
const target = conversation.original;
const judge: Judgment = { choice: "attach", candidates: [snapshot.matterId],
  changes: [{ request: req, obligationId: "A", proposal: "deliver", purpose: "发布", evidence: [delivery] }],
  evidence: snapshot.events.map(e => e.evidence), reason: "核对部署", operations: [], next: { kind: "reply", reason: "告知结果" } };
const state: MatterSnapshot = { ...snapshot, lastSeq: events.length, decidedSeq: events.length, events: events.map((e, i) => ({ ...e, seq: i + 1, status: "processed" })), obligations: ["A","B"].map(id => ({
  id, request: req, deliverableKey: id, deliverable: "发布", responsibleKey: "owner", dueAt: null, beneficiary: target,
  progress: "pending", evidence: [], target: { environment: id === "A" ? "DEV" : "TEST" },
})) };

test("R53 错误环境不算交付，重放也不能继承另一责任的结果", () => {
  const result = reduceMatter(state, facts.map(f => f.kind === "delivery" ? { ...f, environment: "STAGING" } : f), judge);
  if (result.status !== "ok") throw Error(result.reason);
  expect(result.decision.obligations.map(o => o.progress)).toEqual(["pending", "pending"]);
  expect(result.decision.canClose).toBe(false);
});

test("R53 同一请求的两项交付只给明确绑定到已验收版本的 A 拟稿", () => {
  const result = reduceMatter(state, facts, judge);
  if (result.status !== "ok") throw Error(result.reason);
  const decision = result.decision;
  const binding: ReplyBinding = { obligationId: "A", request: req, purpose: "notify", rev: 1,
    delivery, attemptRef: "fixture:attempt:1" };
  const plan = (bindings?: ReplyBinding[]) => planReply(state, decision, { ...conversation, facts,
    draft: { text: "A 已经发到 DEV", target, basis: decision.basis, bindings } });
  expect(plan()).toMatchObject({ status: "clarify" });
  expect(plan([binding])).toMatchObject({ status: "draft", bindings: [binding] });
  for (const bad of [{ obligationId: "B" }, { rev: 2 }, { attemptRef: "old" }, { request: { ...req, segmentId: "z" } }]) {
    expect(plan([{ ...binding, ...bad }]).status).not.toBe("draft");
  }
});

test("R53 v5 迁移保留原 rowid 和责任，分句各自幂等，整条不能重复插入", () => {
  const dir = mkdtempSync(join(tmpdir(), "segments-")), path = join(dir, "db");
  let db = new Store(path);
  try {
    const [sid] = recordFacts(db, [facts[0]], { matter: { id: "M1", goal: "发布" } });
    db.sqlite.run(`drop table matter_obligations;
      create table matter_obligations (matter_id blob, id text, request_id integer, segment_id text, beneficiary_key text,
        deliverable_key text, deliverable text, due_at integer, due_words text, responsible_key text, progress text,
        conclusion text, evidence_refs text, primary key(matter_id,id),unique(matter_id,request_id,beneficiary_key,deliverable_key));
      update matter_schema set version=5`);
    const add = (id: string, seg: string | null) => db.insert("matter_obligations", {
      id, matter_id: matterKey("M1"), request_id: sid, segment_id: seg, beneficiary_key: "P1", deliverable_key: "dev",
      deliverable: "部署", responsible_key: "owner", progress: "pending", evidence_refs: "[]",
    });
    const old = add("A", "a");
    db.close(); db = new Store(path);
    expect(db.get("select rowid as rid from matter_obligations where id='A'")?.rid).toBe(old);
    add("B", "b"); add("C", null);
    expect(() => add("D", null)).toThrow();
    expect(() => add("E", "b")).toThrow();
    db.close(); db = new Store(path);
    expect(db.all("pragma foreign_key_check")).toEqual([]);
    expect(db.all("select id from matter_obligations")).toHaveLength(3);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
