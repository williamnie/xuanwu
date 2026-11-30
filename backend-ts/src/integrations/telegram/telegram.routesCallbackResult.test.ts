import { expect, test, describe } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { createExternalEvent } from "../../db/repositories/externalEvents.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { createTelegramAgentBridge, type TelegramSupervisorConversation } from "./telegramAgentBridge.ts";
import { buildTelegramConnectorConfig } from "./telegramConfig.ts";
import { createTelegramChannelConnector } from "./telegramChannelConnector.ts";
import { normalizeTelegramMessageUpdate } from "./telegramEvents.ts";
import { createTestFixture } from "./telegram.testFixture.ts";
import { PI_CONVERSATION_BUSY_MESSAGE } from "../../pi/runtime/piConversationBusy.ts";
import type { ContactCommandHandler } from "../../pi/contact/contactCommand.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { THREAD_FOLLOWUP_EVENT } from "../../domain/work/threadFollowups.ts";
import { createContactCommandHandler } from "../../http/pi/piContactCommands.ts";
import { beginContactBinding } from "../../pi/contact/contactBinding.ts";
import { readContactSettings, writeContactSettings } from "../../pi/contact/contactSettings.ts";

const fixture = createTestFixture();
const { trackDatabase, roots, tableCount } = fixture;

describe("Telegram channel adapter", () => {
  test("routes callback result presentation through the durable IM outbox", async () => {
      const root = await mkdtemp(join(tmpdir(), "xuanwu-telegram-interaction-result-"));
      roots.push(root);
      const database = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
      const sent: Array<{ chatId: string; messageThreadId?: string; text: string }> = [];
      const config = buildTelegramConnectorConfig({
        TELEGRAM_ALLOWED_CHAT_IDS: "-1001", TELEGRAM_ALLOWED_USER_IDS: "42", TELEGRAM_BOT_TOKEN: "fixture"
      });
      const connector = createTelegramChannelConnector({
        config,
        database,
        sender: {
          answerCallbackQuery: async () => true,
          editMessageReplyMarkup: async () => true,
          getMe: async () => ({ id: 9, is_bot: true }), getUpdates: async () => [],
          getWebhookInfo: async () => ({ pending_update_count: 0, url: "" }),
          sendMessage: async (input) => {
            sent.push({ chatId: input.chatId, messageThreadId: input.messageThreadId, text: input.text });
            return { chat: { id: -1001, type: "group" }, date: 1, message_id: 77 };
          },
          setMessageReaction: async () => true
        }
      });
      const bridge = createTelegramAgentBridge({ config: () => config, connector, database });

      await bridge.presentInteractionResult({
        callbackId: "callback-result-1",
        chatId: "-1001",
        text: "操作已处理：approved",
        threadId: "4"
      });

      expect(sent).toEqual([{ chatId: "-1001", messageThreadId: "4", text: "操作已处理：approved" }]);
      expect(database.sqlite.query<{ feishu_message_id: string; provider_request_ref: string; status: string }, []>(
        "select feishu_message_id, provider_request_ref, status from sync_outbox where source='telegram' limit 1"
      ).get()).toEqual({ feishu_message_id: "", provider_request_ref: "77", status: "sent" });
    });

  test("reuses one project selection and interaction binding after an outbound retry", async () => {
      const root = await mkdtemp(join(tmpdir(), "xuanwu-telegram-selection-retry-"));
      roots.push(root);
      const database = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
      const firstProject = join(root, "first");
      const secondProject = join(root, "second");
      await Promise.all([mkdir(firstProject), mkdir(secondProject)]);
      createProject(database, { cwd: firstProject, id: "first", name: "First", provider: "codex" });
      createProject(database, { cwd: secondProject, id: "second", name: "Second", provider: "codex" });
      const config = buildTelegramConnectorConfig({
        telegramAllowedChatIds: "1",
        telegramAllowedUserIds: "42",
        telegramBotToken: "fixture",
        telegramProjectMappings: "chat:1=first,chat:1=second"
      });
      let sendAttempts = 0;
      let sentThread = "";
      const connector = createTelegramChannelConnector({
        config,
        database,
        sender: {
          answerCallbackQuery: async () => true,
          editMessageReplyMarkup: async () => true,
          getMe: async () => ({ id: 9, is_bot: true, username: "runner_bot" }),
          getUpdates: async () => [],
          getWebhookInfo: async () => ({ pending_update_count: 0, url: "" }),
          sendMessage: async (input) => {
            sendAttempts += 1;
            if (sendAttempts === 1) throw new Error("temporary send failure");
            sentThread = input.messageThreadId ?? "";
            return { chat: { id: 1, type: "private" }, date: 1, message_id: 20 };
          },
          setMessageReaction: async () => true
        }
      });
      const update = {
        message: {
          chat: { id: 1, type: "supergroup" as const },
          date: 1_700_000_000,
          from: { id: 42, is_bot: false },
          message_id: 17,
          message_thread_id: 6,
          text: "please continue"
        },
        update_id: 31
      };
      const normalized = normalizeTelegramMessageUpdate({ bot: { id: 9, is_bot: true, username: "runner_bot" }, config, update });
      const event = createExternalEvent(database, {
        content: normalized.prompt,
        dedupe_key: normalized.envelope.audit.idempotency_key,
        external_id: normalized.message.message_id,
        source: "telegram"
      });
      const bridge = createTelegramAgentBridge({ config: () => config, connector, database });
      await expect(bridge.handle({ externalEventId: event.id, normalized, update })).rejects.toThrow("temporary send failure");
      expect(tableCount(database, "im_project_selections")).toBe(1);
      expect(tableCount(database, "im_interaction_bindings")).toBe(1);

      database.sqlite.run("update sync_outbox set cooldown_until='' where source='telegram'");
      await expect(bridge.handle({ externalEventId: event.id, normalized, update })).resolves.toMatchObject({
        reason: "project_selection_prompted",
        replied: true
      });
      expect(sendAttempts).toBe(2);
      expect(sentThread).toBe("6");
      expect(tableCount(database, "im_project_selections")).toBe(1);
      expect(tableCount(database, "im_interaction_bindings")).toBe(1);
      expect(database.sqlite.query<{ scope_key: string }, []>(
        "select scope_key from im_interaction_bindings limit 1"
      ).get()?.scope_key).toBe("telegram-thread-6");
    });

  async function harness(
    run: TelegramSupervisorConversation,
    steer?: (conversationId: string, text: string) => Promise<boolean>,
    contactCommand?: ContactCommandHandler
  ) {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-telegram-burst-"));
    roots.push(root);
    const database = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
    const config = buildTelegramConnectorConfig({
      telegramAllowedChatIds: "1,42,43", telegramAllowedUserIds: "42,43", telegramBotToken: "fixture"
    });
    const sent: Array<{ replyTo?: string; text: string }> = [];
    const reactions: string[] = [];
    const connector = createTelegramChannelConnector({
      config,
      database,
      sender: {
        answerCallbackQuery: async () => true,
        editMessageReplyMarkup: async () => true,
        getMe: async () => ({ id: 9, is_bot: true, username: "runner_bot" }),
        getUpdates: async () => [],
        getWebhookInfo: async () => ({ pending_update_count: 0, url: "" }),
        sendMessage: async (input) => {
          sent.push({ replyTo: input.replyToMessageId, text: input.text });
          return { chat: { id: 1, type: "private" }, date: 1, message_id: 900 + sent.length };
        },
        setMessageReaction: async (input) => { reactions.push(String(input.messageId)); return true; }
      }
    });
    const bridge = createTelegramAgentBridge({
      config: () => config, connector, contactCommand, database, runSupervisorConversation: run, steerSupervisorConversation: steer
    });
    let messageId = 0;
    const message = (text: string, replyTo?: number, chat = { id: 1, type: "private" as "private" | "group", senderID: 42 }) => {
      messageId += 1;
      const update = {
        message: {
          chat: { id: chat.id, type: chat.type }, date: 1_700_000_000, from: { id: chat.senderID, is_bot: false }, message_id: messageId, text,
          ...(replyTo ? { reply_to_message: { chat: { id: chat.id, type: chat.type }, date: 1_700_000_000, message_id: replyTo } } : {})
        },
        update_id: 100 + messageId
      };
      const normalized = normalizeTelegramMessageUpdate({ bot: { id: 9, is_bot: true, username: "runner_bot" }, config, update });
      const event = createExternalEvent(database, {
        content: normalized.prompt,
        dedupe_key: normalized.envelope.audit.idempotency_key,
        external_id: normalized.message.message_id,
        normalized_message: { conversation: { id: String(chat.id) }, chat_id: String(chat.id) },
        source: "telegram"
      });
      return bridge.handle({ externalEventId: event.id, normalized, update });
    };
    return { database, message, sent, reactions };
  }

  test("folds messages sent during a Supervisor turn into one follow-up turn with one reply", async () => {
    const prompts: Array<{ context: string; prompt: string }> = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const { database, message, sent } = await harness(async (input) => {
      prompts.push({ context: input.channelContext, prompt: input.prompt });
      if (prompts.length === 1) await firstTurn;
      return { text: `reply ${prompts.length}` };
    });
    const first = message("deploy the api");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = message("actually only staging");
    const third = message("and run the smoke test first");
    await new Promise((resolve) => setTimeout(resolve, 5));
    releaseFirst();
    expect((await Promise.all([first, second, third])).map((item) => item.reason))
      .toEqual(["agent_reply_sent", "merged_into_turn", "agent_reply_sent"]);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]!.prompt).toBe("deploy the api");
    expect(prompts[1]!.prompt).toContain("2 messages in a row");
    expect(prompts[1]!.prompt).toContain("actually only staging");
    expect(prompts[1]!.prompt).toContain("and run the smoke test first");
    expect(prompts[1]!.context).not.toContain("actually only staging");
    expect(sent.map((item) => item.text)).toEqual(["reply 1", "reply 2"]);
    expect(database.sqlite.query<{ count: number }, []>(
      "select count(*) as count from external_links where external_type='telegram_agent_reply' and relationship='agent_reply'"
    ).get()?.count).toBe(3);
  });

  test("steers a mid-turn message into the live Supervisor turn", async () => {
    const prompts: string[] = [];
    const steered: string[] = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const { message, sent } = await harness(async (input) => {
      prompts.push(input.prompt);
      await firstTurn;
      return { text: "one reply" };
    }, async (_conversationId, text) => { steered.push(text); return true; });
    const first = message("summarize the open issues");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = message("skip the closed ones");
    await new Promise((resolve) => setTimeout(resolve, 5));
    releaseFirst();
    expect((await Promise.all([first, second])).map((item) => item.reason)).toEqual(["agent_reply_sent", "merged_into_turn"]);
    expect(prompts).toEqual(["summarize the open issues"]);
    expect(steered).toHaveLength(1);
    expect(steered[0]).toContain("skip the closed ones");
    expect(sent.map((item) => item.text)).toEqual(["one reply"]);
  });

  test("a busy conversation is not reported as a Supervisor outage", async () => {
    const { database, message, sent } = await harness(async () => { throw new Error(PI_CONVERSATION_BUSY_MESSAGE); });
    expect(await message("hello")).toMatchObject({ replied: true });
    expect(sent[0]!.text).toContain("下一轮");
    expect(tableCount(database, "pi_guardian_event_inbox")).toBe(0);
  });

  test("a reply to a Work notification is delivered to that Work and focuses the Supervisor on it", async () => {
    const calls: Array<{ targetIssueId?: number }> = [];
    const { database, message } = await harness(async (input) => {
      calls.push({ targetIssueId: input.targetIssueId });
      return { text: "noted" };
    });
    database.sqlite.run("insert into projects (id, name, cwd, auto_run, created_at, updated_at) values ('demo', 'demo', ?, 0, '2026-11-03', '2026-11-03')", [tmpdir()]);
    const issue = createIssue(database, { project_id: "demo", status: "done", title: "Shipped" });
    database.sqlite.run(
      `insert into sync_outbox (source, issue_id, content, status, provider_request_ref, created_at, updated_at)
       values ('telegram', ?, 'Done: shipped', 'sent', '555', '2026-11-03', '2026-11-03')`,
      [issue.id]
    );
    await message("the button color is still wrong", 555);
    expect(calls).toEqual([{ targetIssueId: issue.id }]);
    const followups = listIssueEvents(database, issue.id, { types: [THREAD_FOLLOWUP_EVENT] });
    expect(followups).toHaveLength(1);
    expect(JSON.parse(followups[0]!.payload)).toMatchObject({ kind: "im_reply", reason: "the button color is still wrong" });
  });

  test("a contact command is handled as itself while a Supervisor turn is running", async () => {
    const steered: string[] = [];
    const commands: string[] = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const { message, sent } = await harness(async () => {
      await firstTurn;
      return { text: "turn reply" };
    }, async (_conversationId, text) => { steered.push(text); return true; }, async (input) => {
      if (input.text.trim() !== "批准 12") return { handled: false };
      commands.push(input.text);
      return { handled: true, reply: "已批准 #12" };
    });
    const first = message("summarize the open issues");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await message("批准 12")).toMatchObject({ replied: true, reason: "agent_reply_sent" });
    expect(commands).toEqual(["批准 12"]);
    expect(steered).toEqual([]);
    releaseFirst();
    await first;
    expect(sent.map((item) => item.text)).toEqual(["已批准 #12", "turn reply"]);
  });

  test("binding challenges stay out of active Supervisor turns and carry trusted chat type", async () => {
    const steered: string[] = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const command = "绑定玄武 0123456789abcdef0123456789abcdef";
    const { message, sent } = await harness(async () => {
      await firstTurn;
      return { text: "turn reply" };
    }, async (_conversationId, text) => { steered.push(text); return true; }, async (input) => {
      if (!input.text.startsWith("绑定玄武")) return { handled: false };
      expect(input.chatType).toBe("private");
      expect(input.senderIDs).toEqual(["42"]);
      return { handled: true, reply: "binding handled" };
    });
    const first = message("summarize the open issues");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await message(command)).toMatchObject({ replied: true, reason: "agent_reply_sent" });
    expect(steered).toEqual([]);
    releaseFirst();
    await first;
    expect(sent.map((item) => item.text)).toEqual(["binding handled", "turn reply"]);
  });

  test("binding commands in non-owner chats are silent even during a turn; ordinary questions keep their reply and ack", async () => {
    const calls: string[] = [];
    const steered: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const active = new Promise<void>((resolve) => { release = resolve; });
    const running = new Promise<void>((resolve) => { started = resolve; });
    let commandHandler: ContactCommandHandler = async () => ({ handled: false });
    const { database, message, sent, reactions } = await harness(async ({ prompt }) => {
      calls.push(prompt);
      started();
      await active;
      return { text: "ordinary reply" };
    }, async (_id, text) => { steered.push(text); return true; }, input => commandHandler(input));
    commandHandler = createContactCommandHandler({ database });
    writeContactSettings(database, { channel: "telegram", chat_id: "42" });
    const challenge = beginContactBinding(database);
    const group = { id: 1, type: "group" as const, senderID: 42 };
    for (const chat of [group, { id: 43, type: "private" as const, senderID: 43 }, { id: 42, type: "group" as const, senderID: 42 }]) {
      expect(await message(challenge.command, undefined, chat)).toEqual({ replied: false, reason: "empty_agent_reply" });
    }
    expect(tableCount(database, "sync_outbox")).toBe(0);
    expect(calls).toEqual([]);
    expect(reactions).toEqual([]);
    expect(sent).toEqual([]);
    expect(readContactSettings(database).user_id).toBe("");

    const first = message("绑定玄武 怎么弄", undefined, group);
    await running;
    const outboxCount = tableCount(database, "sync_outbox");
    expect(await message(challenge.command, undefined, group)).toEqual({ replied: false, reason: "empty_agent_reply" });
    expect(calls).toEqual(["绑定玄武 怎么弄"]);
    expect(steered).toEqual([]);
    expect(tableCount(database, "sync_outbox")).toBe(outboxCount);
    release();
    await first;
    expect(sent.map(item => item.text)).toEqual(["ordinary reply"]);
    expect(reactions).toHaveLength(1);
    for (const [index, text] of ["绑定玄武 是什么", "如何绑定玄武"].entries()) {
      expect(await message(text, undefined, index === 0 ? { id: 42, type: "private", senderID: 42 } : group))
        .toMatchObject({ replied: true });
    }
    expect(calls).toEqual(["绑定玄武 怎么弄", "绑定玄武 是什么", "如何绑定玄武"]);
    expect(sent.map(item => item.text)).toEqual(["ordinary reply", "ordinary reply", "ordinary reply"]);
    expect(reactions).toHaveLength(3);
    expect(await message(challenge.command, undefined, { id: 42, type: "private", senderID: 42 })).toMatchObject({ replied: true });
    expect(readContactSettings(database).user_id).toBe("42");
    expect(sent.at(-1)!.text).toContain("身份绑定成功");
  });
});
