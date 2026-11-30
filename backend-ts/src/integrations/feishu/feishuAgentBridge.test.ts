import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { expect, test, describe } from "bun:test";
import { buildFeishuConnectorConfig, normalizeFeishuMessageEvent } from "./feishu.ts";
import { createFeishuAgentBridge } from "./feishuAgentBridge.ts";
import { ingestFeishuMessageEvent } from "./feishuIngest.ts";
import type { FeishuReactionInput, FeishuTextMessageInput } from "./feishuClient.ts";
import { createPiMemoryItem } from "../../db/repositories/pi.ts";

function createTestFixture() {
  const openFixtureDatabase = useTestDatabase();

  function messageEvent(text: string, messageId = "om_agent_1"): Record<string, unknown> {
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

  function insertProject(db: RunnerDatabase, id: string, name: string): void {
    db.sqlite.run(
      `insert into projects (id, name, cwd, created_at, updated_at) values (?, ?, ?, ?, ?)`,
      [id, name, `/tmp/${id}`, "2026-06-13T00:00:00Z", "2026-06-13T00:00:00Z"]
    );
  }
  return { openFixtureDatabase, messageEvent, insertProject };
}

const fixture = createTestFixture();
const { openFixtureDatabase, messageEvent, insertProject } = fixture;

describe("Feishu agent bridge", () => {
  test("adds a quick Feishu reaction before running the PI conversation", async () => {
      const database = await openFixtureDatabase();
      const actions: string[] = [];
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("hi", "om_agent_ack_reaction");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async () => {
          actions.push("run");
          return { text: "我收到了。" };
        },
        sender: {
          addMessageReaction: async (input: FeishuReactionInput) => {
            actions.push(`reaction:${input.messageId}:${input.emojiType}`);
            return { reactionId: "mr_ack_1" };
          },
          sendTextMessage: async () => {
            actions.push("reply");
            return { messageId: "om_reply_ack_reaction" };
          }
        }
      });

      const result = await bridge.handle({ event, ingest });
      const replay = await bridge.handle({ event, ingest });

      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(replay).toEqual({ reason: "duplicate_reply", replied: false });
      expect(actions).toEqual(["reaction:om_agent_ack_reaction:OK", "run", "reply"]);
      database.close();
    });

  test("continues replying when the quick Feishu reaction fails", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      const warnings: string[] = [];
      const originalWarn = console.warn;
      console.warn = (value?: unknown) => { warnings.push(String(value)); };
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("hi", "om_agent_ack_reaction_error");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async () => ({ text: "reaction 挂了也继续回复" }),
        sender: {
          addMessageReaction: async () => {
            throw new Error("reaction permission denied FEISHU_APP_SECRET=app-secret-value");
          },
          sendTextMessage: async (input) => {
            sent.push(input);
            return { messageId: "om_reply_ack_reaction_error" };
          }
        }
      });

      try {
        const result = await bridge.handle({ event, ingest });
        expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
        expect(sent).toHaveLength(1);
        expect(warnings[0]).toContain("feishu_ack_reaction");
        expect(warnings[0]).not.toContain("app-secret-value");
      } finally {
        console.warn = originalWarn;
      }
    });

  test("passes a Feishu project mapping as an explainable one-shot target", async () => {
      const database = await openFixtureDatabase();
      insertProject(database, "demo", "Demo");
      const sent: FeishuTextMessageInput[] = [];
      const calls: Array<{ projectId: string; prompt: string; targetProjectId?: string; targetProjectSource?: string }> = [];
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_PROJECT_MAPPINGS: "chat:oc_group=demo",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("@PI 帮我修复这个 bug");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async ({ projectId, prompt, targetProjectId, targetProjectSource }) => {
          calls.push({ projectId, prompt, targetProjectId, targetProjectSource });
          return { text: "hello from runner" };
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_1" };
        } }
      });

      const result = await bridge.handle({ event, ingest });

      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(calls).toEqual([{
        projectId: "",
        prompt: "@PI 帮我修复这个 bug",
        targetProjectId: "demo",
        targetProjectSource: "mapping_default"
      }]);
      expect(sent).toEqual([{
        receiveId: "oc_group",
        receiveIdType: "chat_id",
        text: "hello from runner"
      }]);
      database.close();
    });

  test("passes ambiguous multi-project wording to PI without a pre-LLM project card", async () => {
      const database = await openFixtureDatabase();
      insertProject(database, "xuanwu", "Xuanwu");
      insertProject(database, "movo-mobile", "movo-mobile");
      const sent: FeishuTextMessageInput[] = [];
      const calls: Array<{ projectId: string; prompt: string }> = [];
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("开始所有issue", "om_agent_all_issues_no_current_project");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async ({ projectId, prompt }) => {
          calls.push({ projectId, prompt });
          return { text: "PI will resolve the target or ask one question" };
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_all_issues_project_target" };
        } }
      });

      const result = await bridge.handle({ event, ingest });

      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(calls).toEqual([{ projectId: "", prompt: "开始所有issue" }]);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toBe("PI will resolve the target or ask one question");
      database.close();
    });

  test("routes trusted chat-only messages to PI conversation for natural replies", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      const prompts: string[] = [];
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("hi", "om_agent_chat_only");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async ({ prompt }) => {
          prompts.push(prompt);
          return { text: "我在，这件事我可以继续帮你跟进。" };
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_chat_only" };
        } }
      });

      const result = await bridge.handle({ event, ingest });

      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(prompts).toEqual(["hi"]);
      expect(sent).toEqual([{
        receiveId: "oc_group",
        receiveIdType: "chat_id",
        text: "我在，这件事我可以继续帮你跟进。"
      }]);
      database.close();
    });
  test("routes trusted capability questions to PI conversation even when no project is mapped", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      const calls: Array<{ prompt: string; projectId: string }> = [];
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("你能帮我做什么", "om_agent_capability_question");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async ({ prompt, projectId }) => {
          calls.push({ prompt, projectId });
          return { text: "我可以直接聊天，也可以帮你把明确任务建成 issue 并跟进执行。" };
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_capability_question" };
        } }
      });

      const result = await bridge.handle({ event, ingest });

      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(calls).toEqual([{ prompt: "你能帮我做什么", projectId: "" }]);
      expect(sent).toEqual([{
        receiveId: "oc_group",
        receiveIdType: "chat_id",
        text: "我可以直接聊天，也可以帮你把明确任务建成 issue 并跟进执行。"
      }]);
      database.close();
    });

  test("passes /memory to PI instead of executing a bridge command parser", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      const prompts: string[] = [];
      createPiMemoryItem(database, {
        id: "12345678-1111-4111-8111-123456789abc",
        scope: "global",
        scope_id: "",
        kind: "preference",
        content: "Prefer compact memory review",
        source_type: "pi.conversation",
        source_id: "conv-1",
        confidence: "high",
        disabled: 1
      });
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_PROJECT_MAPPINGS: "chat:oc_group=demo",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("/memory", "om_agent_memory_command");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async ({ prompt }) => {
          prompts.push(prompt);
          return { text: "PI memory reply" };
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_memory_command" };
        } }
      });
      const result = await bridge.handle({ event, ingest });
      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(prompts).toEqual(["/memory"]);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toBe("PI memory reply");
      database.close();
    });

  test("passes task wording without a project to PI for autonomous clarification", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      const prompts: string[] = [];
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("@PI 帮我修复登录 bug", "om_agent_needs_project");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async ({ prompt }) => {
          prompts.push(prompt);
          return { text: "PI asks only if its tools cannot resolve the target" };
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_needs_project" };
        } }
      });

      const result = await bridge.handle({ event, ingest });

      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(prompts).toEqual(["@PI 帮我修复登录 bug"]);
      expect(sent).toEqual([{
        receiveId: "oc_group",
        receiveIdType: "chat_id",
        text: "PI asks only if its tools cannot resolve the target"
      }]);
      database.close();
    });

  test("does not reply twice for the same Feishu message id", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("hi again");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async () => ({ text: "runner once" }),
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_1" };
        } }
      });

      await bridge.handle({ event, ingest });
      await bridge.handle({ event, ingest });

      expect(sent).toHaveLength(1);
      database.close();
    });

  test("suppresses concurrent replays for the same Feishu message while the first reply is still running", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      const calls: string[] = [];
      let releaseRunner: () => void = () => {};
      let runnerStarted: Promise<void>;
      let markRunnerStarted: () => void = () => {};
      runnerStarted = new Promise<void>((resolve) => {
        markRunnerStarted = resolve;
      });
      const runnerGate = new Promise<void>((resolve) => {
        releaseRunner = resolve;
      });
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("hi concurrently", "om_agent_concurrent_replay");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async ({ prompt }) => {
          calls.push(prompt);
          markRunnerStarted();
          await runnerGate;
          return { text: "runner once" };
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: `om_reply_${sent.length}` };
        } }
      });

      const first = bridge.handle({ event, ingest });
      await runnerStarted;
      const second = bridge.handle({ event, ingest });
      releaseRunner();
      const results = await Promise.all([first, second]);

      expect(results.map((item) => item.reason).sort()).toEqual(["agent_reply_sent", "duplicate_reply_in_flight"]);
      expect(calls).toEqual(["hi concurrently"]);
      expect(sent).toEqual([{
        receiveId: "oc_group",
        receiveIdType: "chat_id",
        text: "runner once"
      }]);
      database.close();
    });
  test("reports Runner errors as a natural Feishu reply", async () => {
      const database = await openFixtureDatabase();
      const sent: FeishuTextMessageInput[] = [];
      insertProject(database, "demo", "Demo");
      const config = buildFeishuConnectorConfig({
        FEISHU_ALLOWED_CHAT_IDS: "oc_group",
        FEISHU_PROJECT_MAPPINGS: "chat:oc_group=demo",
        FEISHU_APP_ID: "cli_app_id",
        FEISHU_APP_SECRET: "app-secret-value"
      });
      const raw = messageEvent("@PI 帮我修复 demo 登录 bug", "om_agent_runner_error");
      const event = normalizeFeishuMessageEvent(raw);
      const ingest = ingestFeishuMessageEvent(raw, { config, database }, { transport: "websocket" });
      const bridge = createFeishuAgentBridge({
        config: () => config,
        database,
        runConversation: async () => {
          throw new Error("provider failed CODEX_API_KEY=secret /Users/xiaobei/private");
        },
        sender: { sendTextMessage: async (input) => {
          sent.push(input);
          return { messageId: "om_reply_runner_error" };
        } }
      });

      const result = await bridge.handle({ event, ingest });
      const text = sent[0]?.text ?? "";

      expect(result).toEqual({ reason: "agent_reply_sent", replied: true });
      expect(text).toContain("暂时没接住这条请求");
      expect(text).not.toContain("Runner agent failed");
      expect(text).not.toContain("secret");
      expect(text).not.toContain("/Users/xiaobei/private");
      database.close();
    });
});
