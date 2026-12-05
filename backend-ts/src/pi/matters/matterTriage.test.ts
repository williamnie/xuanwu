import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import type { SourceEventLine } from "../inbox/sourceEvent.ts";
import { runInboxTriage, type TriageModel, type TriageModelRequest } from "../inbox/triageRunner.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { addMatterIntent, createMatter, findLink, linkEntity, matterForEntity, pendingMatterEvents } from "./matterStore.ts";

// 构造数据，不含真实会话或联系人。
const trackDatabase = useDatabaseCleanup();
const BASE = Date.parse("2026-12-05T09:00:00.000Z");
const NOW = new Date(BASE + 3_600_000);
const WORDS = "三个分支合到 app-dev 部署 dev";

function line(id: string, sec: number, sender: string, text: string): SourceEventLine {
  return {
    type: "event", id, occurred_at: new Date(BASE + sec * 1000).toISOString(), chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: false, text,
    truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: null
  };
}

function ingest(db: RunnerDatabase, event: SourceEventLine) {
  const result = ingestInboxEvent(db, event, { source: "demo-im", selfIds: ["u-self"], now: NOW });
  if (result.status !== "stored") throw new Error(result.status);
  return result;
}

describe("triage attaches follow-up messages to an ongoing matter", () => {
  test("the model sees open matters as m refs; a verified ref links the message, stales drafts and pulls the new proposal in", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-matter-triage-"));
    const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
    try {
      const first = ingest(db, line("p1", 0, "u-mh", WORDS));
      db.sqlite.run("update external_events set inbox_status='covered' where id=?", [first.eventId]);
      const matter = createMatter(db, { title: "孟浩三个分支", originKind: "inbox_proposal", status: "in_progress" });
      addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "demo-im:u-mh", rawQuote: WORDS, sourceText: WORDS });
      linkEntity(db, { matterId: matter.id, entityType: "external_event", entityId: first.eventId, role: "context" });
      linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: "old-draft", role: "draft" });
      const done = createMatter(db, { title: "已结的事", originKind: "inbox_proposal", status: "done" });
      linkEntity(db, { matterId: done.id, entityType: "external_event", entityId: first.eventId + 1000, role: "context" });

      const follow = ingest(db, line("p2", 600, "u-mh", "部署好了吗？顺便把 #1232 也合进去"));
      const other = ingest(db, line("p3", 610, "u-mh", "周末一起吃饭"));
      const calls: TriageModelRequest[] = [];
      const model = (async (request: TriageModelRequest) => {
        calls.push(request);
        return { model: "fake/triage", inputTokens: 1, outputTokens: 1, output: { summary: "追问部署", decisions: [
          { event_refs: [`e${follow.eventId}`], conclusion: "reply_draft", reason: "孟浩问部署进度", purpose: "回复部署进度",
            draft: "在部署了，#1232 一起合。", risk: "low", confidence: 0.8, matter: { ref: "m1" } },
          { event_refs: [`e${other.eventId}`], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 0.9, matter: { ref: "m9" } }
        ] } };
      }) as TriageModel;
      const job = buildTriageJob(db, getInboxChat(db, follow.inboxChatId)!, NOW);
      const result = await runInboxTriage(db, job, new AbortController().signal, { model, now: () => NOW, rules: { compiled: "", hash: "" } });

      expect(result.status).toBe("applied");
      const prompt = calls[0]!.userPrompt;
      expect(prompt).toContain("还没办完的事");
      expect(prompt).toContain(`m1（在做）孟浩三个分支｜原话：${WORDS}`);
      expect(prompt).not.toContain("已结的事");
      expect(calls[0]!.systemPrompt).toContain('"matter"');

      expect(matterForEntity(db, "external_event", follow.eventId)).toBe(matter.id);
      expect(matterForEntity(db, "external_event", other.eventId)).toBeNull();
      expect(pendingMatterEvents(db).filter((event) => event.matter_id === matter.id).map((event) => event.kind)).toEqual(["new_message"]);
      expect(findLink(db, "pi_action_proposal", "old-draft")!.stale_at).not.toBe("");

      syncMatterLinks(db, { now: NOW });
      const reply = listInboxDecisions(db, follow.inboxChatId).find((decision) => decision.conclusion === "reply_draft")!;
      expect(matterForEntity(db, "pi_action_proposal", reply.proposal_id)).toBe(matter.id);
    } finally { db.close(); await rm(root, { recursive: true, force: true }); }
  });
});
