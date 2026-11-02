import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../../db/database.ts";
import { buildFeishuConnectorConfig, normalizeFeishuMessageEvent } from "./feishu.ts";
import { createFeishuAgentBridge } from "./feishuAgentBridge.ts";
import type { FeishuTextMessageInput } from "./feishuClient.ts";
import { ingestFeishuMessageEvent } from "./feishuIngest.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const openFixtureDatabase = useTestDatabase();

describe("Feishu agent bridge /new command", () => {
  test("starts a new Feishu PI conversation epoch and strips the command prompt", async () => {
    const database = await openFixtureDatabase();
    const sent: FeishuTextMessageInput[] = [];
    const calls: Array<{ conversationId?: string; prompt: string }> = [];
    const config = configFixture();
    const bridge = createFeishuAgentBridge({
      clock: fixedClock(),
      config: () => config,
      database,
      runConversation: async ({ conversationId, prompt }) => {
        calls.push({ conversationId, prompt });
        return { conversationId, text: "runner reply" };
      },
      sender: { sendTextMessage: async (input) => {
        sent.push(input);
        return { messageId: `om_reply_${sent.length}` };
      } }
    });
    const reset = normalizeEvent("/new 重新开始", "om_agent_new", config, database);
    const next = normalizeEvent("继续", "om_agent_next", config, database);

    await bridge.handle(reset);
    await bridge.handle(next);

    expect(calls).toEqual([
      { conversationId: "feishu-chat-oc_group-n1", prompt: "重新开始" },
      { conversationId: "feishu-chat-oc_group-n1", prompt: "继续" }
    ]);
    expect(sent).toHaveLength(2);
    database.close();
  });

  test("bumps the epoch without sending a fake prompt when /new has no content", async () => {
    const database = await openFixtureDatabase();
    const calls: Array<{ conversationId?: string; prompt: string }> = [];
    const config = configFixture();
    const bridge = createFeishuAgentBridge({
      clock: fixedClock(),
      config: () => config,
      database,
      runConversation: async ({ conversationId, prompt }) => {
        calls.push({ conversationId, prompt });
        return { conversationId, text: "should not run" };
      },
      sender: { sendTextMessage: async () => ({ messageId: "om_reply_new_empty" }) }
    });

    const result = await bridge.handle(normalizeEvent("/new", "om_agent_new_empty", config, database));

    expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
    expect(calls).toEqual([]);
    database.close();
  });

  test("uses /new task content as the first new prompt when project mapping is missing", async () => {
    const database = await openFixtureDatabase();
    const calls: Array<{ conversationId?: string; projectId: string; prompt: string }> = [];
    const config = configFixture();
    const bridge = createFeishuAgentBridge({
      clock: fixedClock(),
      config: () => config,
      database,
      runConversation: async ({ conversationId, projectId, prompt }) => {
        calls.push({ conversationId, projectId, prompt });
        return { conversationId, text: "我会先确认项目再继续。" };
      },
      sender: { sendTextMessage: async () => ({ messageId: "om_reply_new_task" }) }
    });

    await bridge.handle(normalizeEvent("/new 帮我修复登录 bug", "om_agent_new_task", config, database));

    expect(calls).toEqual([{
      conversationId: "feishu-chat-oc_group-n1",
      projectId: "",
      prompt: "帮我修复登录 bug"
    }]);
    database.close();
  });
});

function configFixture() {
  return buildFeishuConnectorConfig({
    FEISHU_ALLOWED_CHAT_IDS: "oc_group",
    FEISHU_APP_ID: "cli_app_id",
    FEISHU_APP_SECRET: "app-secret-value"
  });
}

function fixedClock() {
  return { now: () => new Date(2026, 5, 13, 1, 2, 3) };
}

function normalizeEvent(
  text: string,
  messageId: string,
  config: ReturnType<typeof configFixture>,
  database: RunnerDatabase
) {
  const raw = messageEvent(text, messageId);
  return {
    event: normalizeFeishuMessageEvent(raw),
    ingest: ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" })
  };
}

function messageEvent(text: string, messageId: string): Record<string, unknown> {
  return {
    message: {
      chat_id: "oc_group",
      chat_type: "group",
      content: JSON.stringify({ text }),
      create_time: "1781244167890",
      message_id: messageId
    },
    sender: {
      sender_id: { open_id: "ou_open_1", user_id: "ou_user_1" },
      sender_type: "user",
      tenant_key: "tenant_a"
    }
  };
}

describe("Feishu agent bridge contact commands (TD-6 3.4)", () => {
  test("a handled contact command replies directly and never reaches Pi; other text still goes to Pi", async () => {
    const database = await openFixtureDatabase();
    const sent: FeishuTextMessageInput[] = [];
    const calls: string[] = [];
    const seen: Array<{ chatID: string; text: string }> = [];
    const config = configFixture();
    const bridge = createFeishuAgentBridge({
      clock: fixedClock(),
      config: () => config,
      contactCommand: async (input) => {
        seen.push({ chatID: input.chatID, text: input.text });
        return input.text === "批准 3" ? { handled: true, reply: "已批准 #3：建提醒：交周报" } : { handled: false };
      },
      database,
      runConversation: async ({ conversationId, prompt }) => {
        calls.push(prompt);
        return { conversationId, text: "runner reply" };
      },
      sender: { sendTextMessage: async (input) => {
        sent.push(input);
        return { messageId: `om_contact_${sent.length}` };
      } }
    });

    await bridge.handle(normalizeEvent("批准 3", "om_contact_cmd", config, database));
    await bridge.handle(normalizeEvent("批准 3 吧", "om_contact_chat", config, database));

    expect(seen).toEqual([{ chatID: "oc_group", text: "批准 3" }, { chatID: "oc_group", text: "批准 3 吧" }]);
    expect(calls).toEqual(["批准 3 吧"]);
    expect(sent.map((item) => item.text)).toEqual(["已批准 #3：建提醒：交周报", "runner reply"]);
    database.close();
  });
});
