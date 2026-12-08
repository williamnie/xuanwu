import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../../db/database.ts";
import { createExternalEvent } from "../../db/repositories/externalEvents.ts";
import { markImContextProjectionPresented, reserveImContextProjection } from "../../db/repositories/imContextLifecycle.ts";
import type { FeishuNormalizedMessageEvent } from "./feishu.ts";
import { buildFeishuConversationPromptProjection } from "./feishuConversationContext.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const openFixtureDatabase = useTestDatabase();

describe("Feishu bounded conversation projection", () => {

  test("binds a projected event to agent start and excludes it after the committed cursor", async () => {
    const db = await openFixtureDatabase();
    saveInbound(db, "om_previous", "只应投影一次", "2026-07-21T03:59:00.000Z");
    const current = eventFixture({ text: "继续" });
    const first = buildFeishuConversationPromptProjection(db, {
      conversationId: "feishu-chat-oc_group",
      event: current
    });
    expect(first.prompt).toContain("只应投影一次");
    const reservation = reserveImContextProjection(db, {
      connectorID: first.connectorID,
      conversationID: first.piConversationID,
      events: first.events.map((event) => ({
        direction: event.direction,
        included: event.included,
        messageRef: event.messageRef,
        projectionHash: event.projectionHash,
        sourceRowID: event.sourceRowID
      })),
      scopeKey: first.scopeKey,
      turnID: "turn-presented"
    });
    markImContextProjectionPresented(db, reservation);

    const second = buildFeishuConversationPromptProjection(db, {
      conversationId: "feishu-chat-oc_group",
      event: current
    });
    expect(second.prompt).not.toContain("只应投影一次");
    expect(second.events).toEqual([]);
  });
});

function saveInbound(db: RunnerDatabase, messageID: string, content: string, timestamp: string): void {
  createExternalEvent(db, {
    content,
    dedupe_key: `feishu:message:${messageID}`,
    external_id: messageID,
    normalized_message: { chat_id: "oc_group", message_id: messageID, root_id: "", thread_id: "" },
    occurred_at: timestamp,
    source: "feishu"
  }, new Date(timestamp));
}

function eventFixture(overrides: Partial<FeishuNormalizedMessageEvent> = {}): FeishuNormalizedMessageEvent {
  return {
    attachments: [],
    chat_id: "oc_group",
    chat_type: "group",
    dedupe_key: "feishu:message:om_current",
    mentions: [],
    message_id: "om_current",
    raw_event_ref: "",
    root_id: "",
    sender: { id: "ou_user", open_id: "ou_open", tenant_key: "tenant", type: "user" },
    source_id: "feishu:message:om_current",
    text: "验收",
    thread_id: "",
    timestamp: "2026-07-21T04:00:00.000Z",
    ...overrides
  };
}
