import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { rememberInferredMemory } from "../memory/inferredMemory.ts";
import { collectBriefFacts, formatFacts } from "./briefFacts.ts";

// 早报里的"新记住的"（personal-agent-experience 5.2）。全部为构造数据。
const trackDatabase = useDatabaseCleanup();

test("the brief lists what Pi newly remembered in the window, with who it is about; confirmed ones drop out", async () => {
  const db = await openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-brief-memory-")), "state") }).then(trackDatabase);
  const now = new Date();
  const stored = ingestInboxEvent(db, {
    type: "event", id: "m1", occurred_at: now.toISOString(), chat: { key: "c1", type: "direct", label: "甲" }, thread_key: "",
    sender: { key: "u-jia", name: "甲" }, is_self: false, text: "我负责落地页", truncated: false, reply_target: { chat: "c1" }, hints: {}, url: ""
  }, { source: "demo-im", now });
  const { written } = rememberInferredMemory(db, { source: "demo-im", inboxChatID: stored.status === "stored" ? stored.inboxChatId : 0, senders: ["u-jia"] },
    [{ text: "甲负责落地页开发", kind: "person_fact", about: "u-jia", confidence: "medium" }]);
  const facts = collectBriefFacts(db, { kind: "manual", now: new Date(now.getTime() + 1000), windowStart: new Date(now.getTime() - 3600_000).toISOString() });
  expect(facts.memory.recent).toEqual([{ id: written[0]!.id, content: "甲负责落地页开发", about: "甲" }]);
  expect(formatFacts(facts)).toContain("- 记 1 · 甲：甲负责落地页开发");
  db.sqlite.run("update pi_memory_items set authorized_by='owner' where id=?", [written[0]!.id]);
  expect(collectBriefFacts(db, { kind: "manual", now: new Date(now.getTime() + 1000), windowStart: new Date(now.getTime() - 3600_000).toISOString() }).memory.recent).toEqual([]);
});
