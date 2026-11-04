import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../../db/database.ts";
import { buildFeishuConnectorConfig, normalizeFeishuMessageEvent } from "./feishu.ts";
import { createFeishuAgentBridge } from "./feishuAgentBridge.ts";
import type { FeishuTextMessageInput } from "./feishuClient.ts";
import { ingestFeishuMessageEvent } from "./feishuIngest.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createContactCommandHandler } from "../../http/pi/piContactCommands.ts";
import { beginContactBinding } from "../../pi/contact/contactBinding.ts";
import { readContactSettings, writeContactSettings } from "../../pi/contact/contactSettings.ts";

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
  database: RunnerDatabase,
  chat: { chat_id?: string; chat_type?: string } = {}
) {
  const raw = messageEvent(text, messageId, chat);
  return {
    event: normalizeFeishuMessageEvent(raw),
    ingest: ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" })
  };
}

function messageEvent(text: string, messageId: string, chat: { chat_id?: string; chat_type?: string } = {}): Record<string, unknown> {
  return {
    message: {
      chat_id: "oc_group",
      chat_type: "group",
      ...chat,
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
    const seen: Array<{ chatID: string; chatType?: string; text: string }> = [];
    const config = configFixture();
    const bridge = createFeishuAgentBridge({
      clock: fixedClock(),
      config: () => config,
      contactCommand: async (input) => {
        seen.push({ chatID: input.chatID, chatType: input.chatType, text: input.text });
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

    expect(seen).toEqual([{ chatID: "oc_group", chatType: "group", text: "批准 3" }, { chatID: "oc_group", chatType: "group", text: "批准 3 吧" }]);
    expect(calls).toEqual(["批准 3 吧"]);
    expect(sent.map((item) => item.text)).toEqual(["已批准 #3：建提醒：交周报", "runner reply"]);
    database.close();
  });

  test("binding challenges use their own lane and never leak into the active Pi turn", async () => {
    const database = await openFixtureDatabase();
    const config = configFixture();
    const calls: string[] = [];
    const steered: string[] = [];
    let release!: () => void;
    const active = new Promise<void>((resolve) => { release = resolve; });
    const bridge = createFeishuAgentBridge({
      clock: fixedClock(), config: () => config, database,
      contactCommand: async (input) => {
        if (!input.text.startsWith("绑定玄武")) return { handled: false };
        expect(input.chatType).toBe("p2p");
        expect(input.senderIDs).toEqual(["ou_open_1", "ou_user_1"]);
        return { handled: true, reply: "binding handled" };
      },
      runConversation: async ({ conversationId, prompt }) => {
        calls.push(prompt);
        await active;
        return { conversationId, text: "turn reply" };
      },
      steerConversation: async (_id, text) => { steered.push(text); return true; },
      sender: { sendTextMessage: async () => ({ messageId: "om_binding_reply" }) }
    });
    const first = bridge.handle(normalizeEvent("普通对话", "om_running", config, database));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const binding = normalizeEvent("绑定玄武 0123456789abcdef0123456789abcdef", "om_bind", config, database);
    binding.event.chat_type = "p2p";
    expect(await bridge.handle(binding)).toMatchObject({ replied: true });
    expect(steered).toEqual([]);
    expect(calls).toEqual(["普通对话"]);
    release();
    await first;
    database.close();
  });

  test("misdirected binding commands stay silent and isolated while ordinary group chat keeps its reply and ack", async () => {
    const database = await openFixtureDatabase();
    const config = buildFeishuConnectorConfig({
      FEISHU_ALLOWED_CHAT_IDS: "oc_group,oc_owner,oc_other", FEISHU_APP_ID: "cli_app_id", FEISHU_APP_SECRET: "fixture"
    });
    writeContactSettings(database, { channel: "feishu", chat_id: "oc_owner" });
    const challenge = beginContactBinding(database);
    const calls: string[] = [];
    const steered: string[] = [];
    const sent: string[] = [];
    const reactions: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const active = new Promise<void>((resolve) => { release = resolve; });
    const running = new Promise<void>((resolve) => { started = resolve; });
    const bridge = createFeishuAgentBridge({
      clock: fixedClock(), config: () => config, database,
      contactCommand: createContactCommandHandler({ database }),
      runConversation: async ({ conversationId, prompt }) => {
        calls.push(prompt);
        started();
        await active;
        return { conversationId, text: "ordinary reply" };
      },
      steerConversation: async (_id, text) => { steered.push(text); return true; },
      sender: {
        addMessageReaction: async ({ messageId }) => { reactions.push(messageId); return { reactionId: `reaction-${reactions.length}` }; },
        sendTextMessage: async ({ text }) => { sent.push(text); return { messageId: `reply-${sent.length}` }; }
      }
    });
    // 没有活跃对话时错投群和别人的单聊都不创建任何 outbox。
    for (const [id, chat] of [
      ["om_binding_group", { chat_id: "oc_group", chat_type: "group" }],
      ["om_binding_other", { chat_id: "oc_other", chat_type: "p2p" }],
      ["om_binding_owner_group", { chat_id: "oc_owner", chat_type: "group" }]
    ] as const) {
      expect(await bridge.handle(normalizeEvent(challenge.command, id, config, database, chat)))
        .toEqual({ replied: false, reason: "empty_agent_reply" });
    }
    expect(database.sqlite.query<{ n: number }, []>("select count(*) n from sync_outbox").get()!.n).toBe(0);
    expect(calls).toEqual([]);
    expect(reactions).toEqual([]);
    expect(sent).toEqual([]);
    expect(readContactSettings(database).user_id).toBe("");

    const first = bridge.handle(normalizeEvent("绑定玄武 是什么", "om_ordinary_question", config, database));
    await running;
    const count = database.sqlite.query<{ n: number }, []>("select count(*) n from sync_outbox").get()!.n;
    expect(await bridge.handle(normalizeEvent(challenge.command, "om_binding_during_turn", config, database)))
      .toEqual({ replied: false, reason: "empty_agent_reply" });
    expect(steered).toEqual([]);
    expect(calls).toEqual(["绑定玄武 是什么"]);
    expect(database.sqlite.query<{ n: number }, []>("select count(*) n from sync_outbox").get()!.n).toBe(count);
    release();
    await first;
    expect(sent).toEqual(["ordinary reply"]);
    expect(reactions).toEqual(["om_ordinary_question"]);
    for (const [index, text] of ["绑定玄武 怎么弄", "如何绑定玄武"].entries()) {
      expect(await bridge.handle(normalizeEvent(text, `om_binding_question_${index}`, config, database,
        index === 0 ? { chat_id: "oc_owner", chat_type: "p2p" } : { chat_id: "oc_group", chat_type: "group" })))
        .toMatchObject({ replied: true });
    }
    expect(calls).toEqual(["绑定玄武 是什么", "绑定玄武 怎么弄", "如何绑定玄武"]);
    expect(sent).toEqual(["ordinary reply", "ordinary reply", "ordinary reply"]);
    expect(reactions).toEqual(["om_ordinary_question", "om_binding_question_0", "om_binding_question_1"]);
    expect(await bridge.handle(normalizeEvent(challenge.command, "om_binding_owner", config, database, { chat_id: "oc_owner", chat_type: "p2p" })))
      .toMatchObject({ replied: true });
    expect(readContactSettings(database).user_id).toBe("ou_open_1");
    expect(sent.at(-1)).toContain("身份绑定成功");
    database.close();
  });

});
