import { test, expect } from "bun:test";
import { bench } from "../exam/bench.ts";
import { mengHao, mengHaoAt } from "../exam/mengHao.ts";
import { recordFacts } from "./store.ts";
import { commitDecision, loadMatter, propose, receiveChat } from "./integration.ts";
import type { Judgment, MatterSnapshot } from "./contracts.ts";

const sample = mengHao();
const before = mengHaoAt(sample, sample.facts[4].occurredAt);
const [request, response, , release] = before.snapshot.events.map(e => e.evidence);
const matter = { id: "M1", goal: "部署 DEV" };
const judge = (s: MatterSnapshot): Judgment => ({
  choice: "attach", candidates: [s.matterId], evidence: s.events.map(e => e.evidence), operations: [],
  reason: "核对实际回执", changes: [
    { proposal: "respond", request, purpose: "发 DEV", evidence: [response] },
    { proposal: "deliver", request, purpose: "发 DEV", evidence: [release] },
  ], next: { kind: "reply", reason: "给原请求人回话" },
});
test("R01/R14 收信、回应、验收、一次拟稿、重启、主人跨会话通知后撤稿", async () => {
  const b = await bench();
  try {
    const db = b.core.store;
    receiveChat(db, before.chat, matter);
    receiveChat(db, before.chat, matter);
    recordFacts(db, before.facts.slice(2), { matter });
    const snap = loadMatter(db, matter.id);
    expect(snap.lastSeq).toBe(4);
    const input = propose(db, snap, before.facts, judge(snap), { ...before.conversation, watermarks: snap.watermarks }, "已经部署好");
    expect(input.proposed.reply?.status).toBe("draft");
    expect(input.proposed.decision.obligations[0].progress).toBe("delivered");
    const first = commitDecision(db, input);
    expect(first.status).toBe("applied");
    expect(commitDecision(db, input)).toMatchObject({ ...first, status: "duplicate" });
    expect(db.all("select * from grants")).toHaveLength(0);
    expect(db.all("select * from matter_outbox where state='pending'")).toHaveLength(1);
    await b.reboot();
    const reopened = b.core.store;
    const midway = loadMatter(reopened, snap.matterId);
    expect(midway.decidedSeq).toBe(4);
    expect(midway.obligations[0].progress).toBe("delivered");
    const all = mengHaoAt(sample, Infinity);
    recordFacts(reopened, all.facts.slice(4), { matter });
    const current = loadMatter(reopened, snap.matterId);
    const j = judge(current);
    const after = propose(reopened, current, all.facts, { ...j,
      changes: [...j.changes, { proposal: "notify", request, purpose: "发 DEV", evidence: [all.snapshot.events[5].evidence] }],
      next: { kind: "close", reason: "已核对" } });
    expect(commitDecision(reopened, after).status).toBe("applied");
    expect(loadMatter(reopened, "M1").state).toBe("closed");
    expect(reopened.all("select * from matter_outbox where state='pending'")).toHaveLength(0);
    expect(reopened.all("select * from grants")).toHaveLength(0);
  } finally { b.dispose(); }
});

test("R14/R15 两个决定抢同版，拒绝跨版和伪造发送，失败不留半批", async () => {
  const b = await bench();
  try {
    const db = b.core.store;
    recordFacts(db, before.facts, { matter });
    const s = loadMatter(db, matter.id);
    const input = propose(db, s, before.facts, judge(s));
    const forged = structuredClone(input);
    forged.proposed.actions = [{ businessKey: "fake", purpose: "send", targetRef: "p", authorizationVersion: "owner", commandSeq: 1 }];
    expect(commitDecision(db, forged).status).toBe("denied");
    const partial = structuredClone(input);
    partial.expected.seenSeqs = [4];
    expect(commitDecision(db, partial).status).toBe("denied");
    expect(loadMatter(db, matter.id).decidedSeq).toBe(0);
    recordFacts(db, [sample.facts[5]], { matter });
    expect(commitDecision(db, input).status).toBe("stale");
    expect(db.all("select * from matter_obligations")).toHaveLength(0);
  } finally { b.dispose(); }
});
