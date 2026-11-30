import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { createPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { rememberInferredMemory } from "../memory/inferredMemory.ts";
import { collectBriefFacts } from "./briefFacts.ts";
import { formatFacts } from "./briefFormat.ts";

// 简报"同事那边"：分拣从消息里记下的事按人归纳；导入的智能体记忆不进简报。全部为构造数据。
const trackDatabase = useDatabaseCleanup();

test("the brief groups what colleagues said by person, keeps confirmed ones, and leaves imported agent memories out", async () => {
  const db = await openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-brief-people-")), "state") }).then(trackDatabase);
  const now = new Date();
  const stored = ingestInboxEvent(db, {
    type: "event", id: "m1", occurred_at: now.toISOString(), chat: { key: "c1", type: "direct", label: "甲" }, thread_key: "",
    sender: { key: "u-jia", name: "甲" }, is_self: false, text: "我负责落地页", truncated: false, reply_target: { chat: "c1" }, hints: {}, url: ""
  }, { source: "demo-im", now });
  const { written } = rememberInferredMemory(db, { source: "demo-im", inboxChatID: stored.status === "stored" ? stored.inboxChatId : 0, senders: ["u-jia"] },
    [{ text: "甲负责落地页开发", kind: "person_fact", about: "u-jia", confidence: "medium" },
      { text: "甲说文档还会改，先别开工", kind: "person_fact", about: "u-jia", confidence: "medium" }]);
  createPiMemoryItem(db, { id: "imported", scope: "global", scope_id: "runner", kind: "agent_memory", content: "back up src/test before large edits",
    source_type: "agent_memory_import", authority: "source_inferred", citation_label: "本机 · Codex", memory_key: "imported" });
  const collect = () => collectBriefFacts(db, { kind: "morning", now: new Date(now.getTime() + 1000), windowStart: new Date(now.getTime() - 3600_000).toISOString() });
  const facts = collect();
  expect(facts.people).toEqual([{ who: "甲", updates: ["甲负责落地页开发", "甲说文档还会改，先别开工"] }]);
  const text = formatFacts(facts);
  expect(text).toContain("同事那边：\n- 甲：甲负责落地页开发；甲说文档还会改，先别开工");
  expect(text).not.toContain("back up src/test");
  expect(text).not.toContain("记 1");
  db.sqlite.run("update pi_memory_items set authorized_by='owner' where id=?", [written[0]!.id]);
  expect(collect().people[0]!.updates).toHaveLength(2);
});
