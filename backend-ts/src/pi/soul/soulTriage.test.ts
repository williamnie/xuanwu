import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { savePiSoul } from "../../db/repositories/pi/soul.ts";
import { useTempDirs } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage, type TriageModelRequest } from "../inbox/triageRunner.ts";

const tempDir = useTempDirs("xuanwu-soul-triage-");
const NOW = new Date("2026-10-31T10:00:00.000Z");

describe("Soul in triage (TD-7 第 5 节)", () => {
  test("the triage context carries only 关于我 and 我在意的, neutralized, and never the full Soul", async () => {
    const db = await openDatabase({ stateDir: join(await tempDir(), "state") });
    try {
      savePiSoul(db, {
        content: [
          "## 它是谁", "- 名字：SOUL_NAME_SENTINEL",
          "## 关于我", "- SOUL_ABOUT_SENTINEL xuanwu-source",
          "## 我在意的", "- SOUL_CARE_SENTINEL",
          "## 做事偏好", "- SOUL_PREF_SENTINEL"
        ].join("\n"),
        expected_revision: 0
      }, { actor: "test" });
      const stored = ingestInboxEvent(db, {
        type: "event", id: "m1", occurred_at: new Date(NOW.getTime() - 600_000).toISOString(),
        chat: { key: "chat-a", type: "direct", label: "chat-a" }, thread_key: "",
        sender: { key: "u-alice", name: "Alice" }, is_self: false, text: "周五前能给反馈吗？",
        truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: null
      }, { source: "demo-im", selfIds: ["u-self"], now: NOW });
      if (stored.status !== "stored") throw new Error(`expected stored, got ${stored.status}`);
      const calls: TriageModelRequest[] = [];
      const job = buildTriageJob(db, getInboxChat(db, stored.inboxChatId)!, NOW);
      await runInboxTriage(db, job, new AbortController().signal, {
        now: () => NOW,
        rules: { compiled: "", hash: "" },
        model: async (request) => {
          calls.push(request);
          return { output: { summary: "s", decisions: [
            { event_refs: [`e${stored.eventId}`], conclusion: "ignore", reason: "x", risk: "low", confidence: 0.5 }
          ] } };
        }
      });
      const prompt = calls[0]!.userPrompt;
      expect(prompt).toContain("SOUL_ABOUT_SENTINEL xuanwu_source");
      expect(prompt).toContain("SOUL_CARE_SENTINEL");
      expect(prompt).not.toContain("SOUL_NAME_SENTINEL");
      expect(prompt).not.toContain("SOUL_PREF_SENTINEL");
      expect(calls[0]!.systemPrompt).not.toContain("SOUL_");
    } finally {
      db.close();
    }
  });
});
