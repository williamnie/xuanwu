// TD-3 测试夹具。全部为构造数据，不含任何真实会话、联系人或私人导出。
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { EventBus } from "../../events/bus.ts";
import { createActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import { INBOX_SOURCE_POLICY } from "../../pi/inbox/triageApply.ts";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createDefaultRouter } from "../server.ts";

export const BASE_URL = "http://127.0.0.1:3008";
export const SOURCE = "demo-im";
export const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
export const MANAGED = { "x-xuanwu-managed-execution": "1" };
export const USER = { "x-runner-actor": "owner" };

export type AutonomyFixture = Awaited<ReturnType<ReturnType<typeof autonomyFixture>>>;

function line(id: string, sec: number, sender: string, text: string, chat: string, type: "direct" | "group"): SourceEventLine {
  return {
    type: "event", id, occurred_at: new Date(BASE + sec * 1000).toISOString(),
    chat: { key: chat, type, label: `${chat}-label` },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: sender === SELF, text,
    truncated: false, reply_target: { chat }, hints: {}, url: `https://im.example.test/msg/${id}`
  };
}

export function autonomyFixture(prefix = "xuanwu-autonomy-") {
  const openDatabase = useTestDatabase(prefix);
  return async () => {
    const db = await openDatabase();
    const bus = new EventBus();
    const ids: Record<string, number> = {};
    const chats: Record<string, number> = {};
    for (const event of [
      line("a1", 0, "u-alice", "明早九点提醒我交周报", "chat-a", "direct"),
      line("a2", 10, "u-alice", "顺便记个 bug：导出按钮没反应", "chat-a", "direct"),
      line("b1", 0, "u-alice", "下午三点开会", "chat-b", "direct"),
      line("g1", 5, "u-bob", "周会改到三点，记得提醒", "group-x", "group")
    ]) {
      const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: new Date(BASE + 3600_000) });
      if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
      ids[event.id] = result.eventId;
      chats[event.chat.key] = result.inboxChatId;
    }
    const repo = join(dirname(db.path), "demo-repo");
    mkdirSync(repo, { recursive: true });
    createProject(db, { id: "demo-project", name: "Demo", cwd: repo });
    const router = createDefaultRouter({ database: db, bus });
    let seq = 0;

    /** 按 triageApply 的形状构造一个 Inbox 提案（origin=inbox，payload 由测试自己决定） */
    function inboxProposal(input: {
      chat?: string; event?: string; type?: string; payload?: Record<string, unknown>; risk?: "low" | "high"; summary?: string;
    } = {}) {
      const chatKey = input.chat ?? "chat-a";
      const chatId = chats[chatKey]!;
      const eventId = ids[input.event ?? (chatKey === "chat-a" ? "a1" : chatKey === "chat-b" ? "b1" : "g1")]!;
      const type = input.type ?? "reminder.create";
      const evidence = [`external_event:${eventId}`];
      seq++;
      return createActionProposal(db, {
        id: `inbox-triage-test-${seq}`,
        origin: "inbox",
        skill_run_id: `inbox_triage_run:${seq}`,
        source_item_ids: [`inbox_chat:${chatId}`],
        summary: input.summary ?? "交周报提醒",
        evidence_refs: evidence,
        confidence: 0.9,
        status: "proposed",
        actions: [{
          id: `action-1-${type.replace(/[^a-z0-9]+/gi, "-")}`,
          type,
          risk: input.risk ?? "low",
          requires_approval: true,
          confidence: 0.9,
          payload: input.payload ?? defaultPayload(type, chatId),
          evidence_refs: evidence
        }]
      });
    }

    function defaultPayload(type: string, chatId: number): Record<string, unknown> {
      const base = {
        source: SOURCE, source_kind: "inbox", origin: "external", inbox_chat_id: chatId,
        action_mode: "draft_only", source_policy: structuredClone(INBOX_SOURCE_POLICY)
      };
      if (type === "reminder.create") return { ...base, title: "交周报", summary: "交周报", due_at: "2026-11-02T01:00:00.000Z", project_id: "demo-project" };
      if (type === "issue.create") {
        return { ...base, title: "导出按钮没反应", body: "用户反馈", status: "triage", project_id: "demo-project", project_confirmed: false };
      }
      return { ...base, draft: "好的，收到", purpose: "确认", content: "好的，收到" };
    }

    async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
      const response = await router.handle(new Request(`${BASE_URL}${path}`, {
        ...init,
        body: init.json === undefined ? init.body : JSON.stringify(init.json),
        headers: { "content-type": "application/json", ...USER, ...(init.headers ?? {}) }
      }));
      const text = await response.text();
      return { status: response.status, body: text === "" ? null : JSON.parse(text) };
    }

    return { db, bus, ids, chats, router, inboxProposal, call, context: { database: db, bus } };
  };
}

export function audits(db: RunnerDatabase, type: string) {
  return listPiActionEvents(db, { eventType: type });
}
