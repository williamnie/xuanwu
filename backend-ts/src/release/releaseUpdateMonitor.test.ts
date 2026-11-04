import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import type { ChannelConnector, OutboundEnvelope } from "../integrations/channelConnectorContracts.ts";
import { feishuChannelConnectorManifest } from "../integrations/feishu/feishuChannelConnector.ts";
import { buildFeishuConnectorConfig } from "../integrations/feishu/feishuConfig.ts";
import { telegramChannelConnectorManifest } from "../integrations/telegram/telegramChannelConnector.ts";
import { buildTelegramConnectorConfig } from "../integrations/telegram/telegramConfig.ts";
import { createReleaseUpdateMonitor } from "./releaseUpdateMonitor.ts";
import { writeContactSettings } from "../pi/contact/contactSettings.ts";
import { writeUserSchedule } from "../pi/contact/userSchedule.ts";
import { runAgentCommunicationGatewayOnce } from "../notifications/agentCommunicationGateway.ts";
import { dispatchImOutbox } from "../pi/notifications/imReplyOutboxDispatcher.ts";

const roots: string[] = [];
const databases: RunnerDatabase[] = [];

afterEach(async () => {
  databases.splice(0).forEach((database) => database.close());
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("release update monitor", () => {
  test("notifies every configured IM channel once per release version", async () => {
    const database = await testDatabase();
    const delivered: Array<{ channel: string; text: string }> = [];
    const connectors = new Map<string, ChannelConnector>([
      ["feishu", fakeConnector("feishu", delivered)],
      ["telegram", fakeConnector("telegram", delivered)]
    ]);
    const monitor = createReleaseUpdateMonitor({
      checkUpdate: async () => ({ current: "v1.0.0", latest: "v1.1.0", update_available: true }),
      database,
      feishuConfig: () => buildFeishuConnectorConfig({
        allowedChatIds: ["oc_release"],
        appId: "app",
        appSecret: "secret",
        defaultChatId: "oc_release"
      }),
      imChannels: { get: (id) => ({ connector: connectors.get(id)! }) },
      now: () => new Date("2026-09-01T00:00:00.000Z"),
      telegramConfig: () => buildTelegramConnectorConfig({
        allowedChatIds: ["-10001"],
        allowedUserIds: ["10001"],
        botToken: "token",
        defaultChatId: "-10001",
        enabled: true
      })
    });

    await monitor.checkNow();
    await monitor.checkNow();

    expect(delivered).toHaveLength(2);
    expect(delivered.map((item) => item.channel).sort()).toEqual(["feishu", "telegram"]);
    expect(delivered.every((item) => item.text.includes("v1.1.0") && item.text.includes("安全升级"))).toBe(true);
    expect(database.sqlite.query<{ count: number }, []>(
      "select count(*) as count from external_links where external_type='release_update_available'"
    ).get()?.count).toBe(2);
    expect(database.sqlite.query<{ count: number }, []>(
      "select count(*) as count from sync_outbox where operation_kind='im_reply' and status='sent'"
    ).get()?.count).toBe(2);
  });

  test("does not send when no newer release exists", async () => {
    const database = await testDatabase();
    const delivered: Array<{ channel: string; text: string }> = [];
    const monitor = createReleaseUpdateMonitor({
      checkUpdate: async () => ({ current: "v1.1.0", latest: "v1.1.0", update_available: false }),
      database,
      feishuConfig: () => buildFeishuConnectorConfig(),
      imChannels: { get: () => ({ connector: fakeConnector("feishu", delivered) }) },
      telegramConfig: () => buildTelegramConnectorConfig()
    });
    await monitor.checkNow();
    expect(delivered).toEqual([]);
  });

  test("an explicit contact routes one verbatim notification instead of notifying both connector defaults", async () => {
    const database = await testDatabase();
    writeContactSettings(database, { channel: "telegram", chat_id: "10001", user_id: "" });
    writeUserSchedule(database, { workdays: [0, 1, 2, 3, 4, 5, 6], work_start: "00:00", work_end: "23:59" });
    const { monitor, delivered, connectors, now } = personalMonitor(database);

    await monitor.checkNow();
    await monitor.checkNow();
    const intents = database.sqlite.query<{ target_channel: string; target_chat_id: string; payload_json: string }, []>(
      "select target_channel,target_chat_id,payload_json from pi_notification_intents where kind='release_update_available'"
    ).all();
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ target_channel: "telegram", target_chat_id: "10001" });
    expect(JSON.parse(intents[0]!.payload_json).delivery_mode).toBe("verbatim");
    let modelCalls = 0;
    await runAgentCommunicationGatewayOnce(database, {
      now,
      decide: async () => { modelCalls++; throw new Error("release notice must not use the model"); }
    });
    await dispatchImOutbox({ database, now, resolveConnector: source => connectors.get(source)! });
    expect(modelCalls).toBe(0);
    expect(delivered.map(item => item.channel)).toEqual(["telegram"]);
    expect(delivered[0]!.text).toContain("v1.1.0");
    await monitor.checkNow();
    await runAgentCommunicationGatewayOnce(database, { now });
    await dispatchImOutbox({ database, now, resolveConnector: source => connectors.get(source)! });
    expect(delivered).toHaveLength(1);
  });

  test("an unavailable chosen channel does not fall back to the other connected platform", async () => {
    const database = await testDatabase();
    writeContactSettings(database, { channel: "telegram", chat_id: "10001", user_id: "" });
    const { monitor, delivered } = personalMonitor(database, false);
    await monitor.checkNow();
    expect(delivered).toEqual([]);
    expect(database.sqlite.query("select id from pi_notification_intents").all()).toEqual([]);
    expect(database.sqlite.query("select id from sync_outbox").all()).toEqual([]);
  });

  test("a chosen contact honors quiet hours without changing legacy notification delivery", async () => {
    const database = await testDatabase();
    writeContactSettings(database, { channel: "telegram", chat_id: "10001", user_id: "" });
    const { monitor, delivered } = personalMonitor(database);
    await monitor.checkNow();
    expect(delivered).toEqual([]);
    expect(database.sqlite.query<{ state: string }, []>(
      "select state from pi_notification_intents where kind='release_update_available'"
    ).get()?.state).toBe("aggregated");
  });

  test("selecting an already notified default as the primary does not repeat the same release", async () => {
    const database = await testDatabase();
    const { monitor, delivered } = personalMonitor(database);
    await monitor.checkNow();
    expect(delivered.map(item => item.channel).sort()).toEqual(["feishu", "telegram"]);
    writeContactSettings(database, { channel: "telegram", chat_id: "-10001" });
    writeUserSchedule(database, { workdays: [0, 1, 2, 3, 4, 5, 6], work_start: "00:00", work_end: "23:59" });
    await monitor.checkNow();
    expect(database.sqlite.query("select id from sync_outbox").all()).toHaveLength(2);
    expect(delivered).toHaveLength(2);
  });

  test("clearing a primary preserves release dedupe for that target when legacy defaults resume", async () => {
    const database = await testDatabase();
    writeContactSettings(database, { channel: "telegram", chat_id: "-10001" });
    writeUserSchedule(database, { workdays: [0, 1, 2, 3, 4, 5, 6], work_start: "00:00", work_end: "23:59" });
    const { monitor, delivered, connectors, now } = personalMonitor(database);
    await monitor.checkNow();
    await dispatchImOutbox({ database, now, resolveConnector: source => connectors.get(source)! });
    expect(delivered.map(item => item.channel)).toEqual(["telegram"]);
    writeContactSettings(database, { channel: "" });
    await monitor.checkNow();
    expect(delivered.map(item => item.channel)).toEqual(["telegram", "feishu"]);
    expect(database.sqlite.query("select id from sync_outbox where source='telegram'").all()).toHaveLength(1);
  });
});

function personalMonitor(database: RunnerDatabase, telegramEnabled = true) {
  const delivered: Array<{ channel: string; text: string }> = [];
  const connectors = new Map<string, ChannelConnector>([
    ["feishu", fakeConnector("feishu", delivered)], ["telegram", fakeConnector("telegram", delivered)]
  ]);
  // 默认作息为 09:00 上班；这个时刻是上海 08:00，便于同时验证静默策略。
  const now = new Date("2026-09-01T00:00:00.000Z");
  const monitor = createReleaseUpdateMonitor({
    checkUpdate: async () => ({ current: "v1.0.0", latest: "v1.1.0", update_available: true }),
    database,
    feishuConfig: () => buildFeishuConnectorConfig({
      allowedChatIds: ["oc_release"], appId: "app", appSecret: "secret", defaultChatId: "oc_release"
    }),
    telegramConfig: () => buildTelegramConnectorConfig({
      allowedChatIds: ["10001", "-10001"], allowedUserIds: ["10001"],
      botToken: "token", defaultChatId: "-10001", enabled: telegramEnabled
    }),
    imChannels: { get: id => ({ connector: connectors.get(id)! }) },
    now: () => now
  });
  return { monitor, delivered, connectors, now };
}

function fakeConnector(channel: "feishu" | "telegram", delivered: Array<{ channel: string; text: string }>): ChannelConnector {
  const manifest = channel === "feishu" ? feishuChannelConnectorManifest() : telegramChannelConnectorManifest();
  return {
    manifest,
    health: () => ({ checked_at: "", last_error: "", reconnect_attempts: 0, state: "healthy" }),
    deliver: async (envelope: OutboundEnvelope) => {
      const payload = envelope.payload as { text?: string };
      delivered.push({ channel, text: String(payload.text || "") });
      return { provider_request_ref: `${channel}-message`, replayed: false, target: envelope.target };
    }
  };
}

async function testDatabase(): Promise<RunnerDatabase> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-release-monitor-"));
  roots.push(root);
  const database = await openDatabase({ stateDir: root });
  databases.push(database);
  return database;
}
