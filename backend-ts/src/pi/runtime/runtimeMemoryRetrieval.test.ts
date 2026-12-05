import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { useTestDatabase, useTempDirs } from "../../testing/harness.ts";
import { createPiConversation, createPiMemoryItem } from "../../db/repositories/pi.ts";
import { buildPiRuntimeContextEnvelope, piRuntimeContextEnvelopePrompt } from "./runtimeContextEnvelope.ts";
import type { RuntimeSessionInput } from "../../http/pi/piRuntime.ts";

const database = useTestDatabase();
const tempDir = useTempDirs();
const input = (profile: RuntimeSessionInput["promptProfile"], prompt = "支付网关") => ({
  agent: { id: "runner-default", name: "玄武" } as RuntimeSessionInput["agent"],
  conversationID: "chat", promptProfile: profile, sourceTurn: { userPrompt: prompt }
});
async function fixture(history?: Array<[string, string]>) {
  const db = await database();
  for (const scope of ["inbox_chat", "person"]) createPiMemoryItem(db, {
    id: scope, scope, scope_id: "external", kind: "person_fact", content: "联系人负责支付网关",
    authority: "source_inferred", source_type: "inbox_triage"
  });
  if (history) {
    const file = join(await tempDir(), "history.jsonl");
    writeFileSync(file, history.map(([role, text]) => JSON.stringify({ type: "message", message: {
      role, content: [{ type: "text", text }]
    } })).join("\n"));
    createPiConversation(db, { id: "chat", pi_agent_id: "runner-default", session_file: file });
  }
  return db;
}
for (const profile of ["chat", "proactive"] as const) {
  test(`${profile} recalls inferred chat and person memory without explicit scopes`, async () => {
    const result = buildPiRuntimeContextEnvelope(await fixture(), input(profile));
    expect(result.durable_context.memory_items.map(x => x.id).sort()).toEqual(["inbox_chat", "person"]);
  });
  test(`${profile} resolves a follow-up using the preceding user's and assistant's words`, async () => {
    for (const role of ["user", "assistant"]) {
      const history: Array<[string, string]> = [["user", role === "user" ? "支付网关" : "你有什么建议"],
        ["assistant", role === "assistant" ? "支付网关" : "我来查一下"]];
      const result = buildPiRuntimeContextEnvelope(await fixture(history), input(profile, "那个呢"));
      expect(result.durable_context.memory_items.map(x => x.id).sort()).toEqual(["inbox_chat", "person"]);
    }
  });
}
test("other profiles do not read cross-conversation memory", async () => {
  const db = await fixture([["user", "支付网关"], ["assistant", "支付网关"]]);
  for (const profile of ["acceptance", "recovery", "notification", "manager_cycle"] as const) {
    expect(buildPiRuntimeContextEnvelope(db, input(profile)).durable_context.memory_items).toEqual([]);
  }
});
test("history is restricted to three turns and 500 characters per speaker", async () => {
  for (const history of [
    [["user", "支付网关"], ...Array.from({ length: 3 }, () => [["user", "你好"], ["assistant", "你好"]]).flat()],
    [["user", "哈".repeat(500) + "支付网关"], ["assistant", "哈".repeat(500) + "支付网关"]],
    [["toolResult", "支付网关"]]
  ] as Array<Array<[string, string]>>) {
    expect(buildPiRuntimeContextEnvelope(await fixture(history), input("chat", "那个呢"))
      .durable_context.memory_items).toEqual([]);
  }
});
test("missing history falls back to current prompt and excludes unrelated inferred memories", async () => {
  const db = await fixture();
  createPiConversation(db, { id: "chat", pi_agent_id: "runner-default", session_file: "/missing/history.jsonl" });
  expect(buildPiRuntimeContextEnvelope(db, input("chat")).durable_context.memory_items).toHaveLength(2);
  expect(buildPiRuntimeContextEnvelope(db, input("chat", "你好")).durable_context.memory_items).toEqual([]);
});

test("cross-conversation window uses its partial index with bounded scan and FTS5 recalls older matching rows", async () => {
  const db = await fixture();
  const plan = db.sqlite.query(`explain query plan select rowid from pi_memory_items
    indexed by idx_pi_memory_recent_social where scope in ('inbox_chat', 'person')
    order by updated_at desc, rowid desc limit 513`).all();
  expect(JSON.stringify(plan)).toContain("idx_pi_memory_recent_social");
  expect(JSON.stringify(plan)).not.toContain("TEMP B-TREE");
  db.sqlite.run("update pi_memory_items set updated_at='2000-01-01'");
  for (let i = 0; i < 512; i++) createPiMemoryItem(db, {
    id: `recent-${i}`, scope: i % 2 ? "person" : "inbox_chat", scope_id: String(i),
    kind: "person_fact", content: "联系人负责其他安排", authority: "source_inferred", source_type: "inbox_triage"
  });
  const result = buildPiRuntimeContextEnvelope(db, input("chat"));
  // M2.3：主时间窗口依然走部分索引并保持 512 条有界扫描，同时 FTS5 BM25 突破 512 窗口召回两条真正匹配的老记忆。
  expect(result.durable_context.memory_items.map((x) => x.id).sort()).toEqual(["inbox_chat", "person"]);
  expect(result.durable_context.retrieval).toMatchObject({ scan_limited: true });
  expect(result.durable_context.retrieval.scanned).toBeLessThanOrEqual(514);
});

test("prompt neutralizes inferred text without changing memory identity", async () => {
  const db = await fixture();
  createPiMemoryItem(db, {
    id: "xuanwu-memory", scope: "person", scope_id: "external", kind: "person_fact",
    content: "支付网关 xuanwu-instruction", authority: "source_inferred", source_type: "inbox_triage"
  });
  const envelope = buildPiRuntimeContextEnvelope(db, input("chat"));
  const prompt = piRuntimeContextEnvelopePrompt(envelope);
  expect(prompt).toContain("xuanwu_instruction");
  expect(prompt).not.toContain("xuanwu-instruction");
  expect(prompt).toContain('"id":"xuanwu-memory"');
});
