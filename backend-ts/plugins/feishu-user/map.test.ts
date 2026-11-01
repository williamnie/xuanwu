/**
 * 飞书（本人）插件映射单测（TD-2 第 11 节）。全部是构造的 lark-cli 输出，不含任何真实会话数据。
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConnectorManifest } from "../../src/pi/intake/connectorManifest.ts";
import { validateSourceEventLine } from "../../src/pi/inbox/sourceEvent.ts";
import {
  botOpenIdFromInfo, envelopeData, historyArgs, larkIdempotencyKey, localIso, mapHistory, mapSearchItem, mapSearchRuns,
  pollWindow, searchRuns, selfOpenIdFromStatus, sendArgs, sendExitCode, sendReceiptRef, settingList, toIso,
  type EventLine, type HistoryRequest, type Identity, type MapResult
} from "./map.ts";

const SELF = "ou_self";
const BOT = "ou_bot";
const T0 = 1793433600000; // 2026-10-31T08:00:00.000Z
const IDENTITY: Identity = { selfIds: [SELF], botChats: ["oc_botchat_cfg"], botOpenIds: [BOT] };

function line(result: MapResult): EventLine {
  if (result.kind !== "event") throw new Error(`expected event, got skip: ${result.reason}`);
  const validated = validateSourceEventLine(JSON.parse(JSON.stringify(result.line)));
  if (!validated.ok) throw new Error(`host rejects line: ${validated.reason}`);
  return result.line;
}

function message(extra: Record<string, unknown>): Record<string, unknown> {
  return { message_id: "om_1", chat_id: "oc_direct_a", chat_type: "p2p", msg_type: "text", content: "明天评审还开吗", create_time: String(T0), sender: { id: "ou_zhang", name: "张三", sender_type: "user" }, chat_partner: { open_id: "ou_zhang", name: "张三" }, ...extra };
}

describe("manifest", () => {
  test("is a valid v1 poll manifest: user identity only, self_id role, no bot path", () => {
    const raw = JSON.parse(readFileSync(join(import.meta.dir, "manifest.json"), "utf8"));
    expect(parseConnectorManifest(raw).ok).toBe(true);
    expect(raw.id).toBe("feishu-user");
    expect(raw.source).toMatchObject({ mode: "poll", catch_up: "cursor", default_tier: { direct: "triage", group: "context_only" } });
    expect(raw.settings.find((setting: { role?: string }) => setting.role === "self_id").key).toBe("FEISHU_SELF_OPEN_ID");
    const keys = raw.settings.map((setting: { key: string }) => setting.key);
    expect(keys).not.toContain("FEISHU_BOT");
    expect(keys).not.toContain("FEISHU_OWNER_OPEN_ID");
    expect(JSON.stringify(raw)).not.toContain("--as=bot");
  });
});

describe("search results", () => {
  test("someone's direct message: chat key is the chat_id, never the sender; reply goes back to the chat", () => {
    const event = line(mapSearchItem(message({}), IDENTITY, false));
    expect(event).toEqual({
      type: "event", id: "om_1", occurred_at: "2026-10-31T08:00:00.000Z",
      chat: { key: "oc_direct_a", type: "direct", label: "张三（飞书单聊）" }, thread_key: "",
      sender: { key: "ou_zhang", name: "张三" }, is_self: false, text: "明天评审还开吗",
      reply_target: { chat_id: "oc_direct_a" }, hints: { mentions_self: false }, url: null
    });
  });

  test("my own direct message stays in the original chat with the peer's label", () => {
    const mine = line(mapSearchItem(message({ message_id: "om_2", content: "开，下午三点", sender: { id: SELF, name: "我", sender_type: "user" } }), IDENTITY, false));
    expect(mine.chat).toEqual({ key: "oc_direct_a", type: "direct", label: "张三（飞书单聊）" });
    expect(mine.is_self).toBe(true);
    expect(mine.sender.key).toBe(SELF);
    expect(mine.reply_target).toEqual({ chat_id: "oc_direct_a" });
    // No partner name: the label is left empty rather than becoming my own name.
    const bare = line(mapSearchItem(message({ message_id: "om_3", chat_partner: {}, sender: { id: SELF, name: "我", sender_type: "user" } }), IDENTITY, false));
    expect(bare.chat).toEqual({ key: "oc_direct_a", type: "direct", label: "" });
  });

  test("group messages: label from chat name, thread id kept, at-me marks mentions_self", () => {
    const event = line(mapSearchItem(message({ message_id: "om_g1", chat_id: "oc_group_1", chat_type: "group", chat_name: "项目群", chat_partner: undefined, thread_id: "omt_9", sender: { id: "ou_li", name: "李四", sender_type: "user" }, content: "@你 报价呢" }), IDENTITY, true));
    expect(event).toMatchObject({ chat: { key: "oc_group_1", type: "group", label: "飞书群「项目群」" }, thread_key: "omt_9", hints: { mentions_self: true } });
    const unnamed = line(mapSearchItem(message({ chat_id: "oc_group_xyz123", chat_type: "group", chat_partner: undefined }), IDENTITY, false));
    expect(unnamed.chat.label).toBe("飞书群 …xyz123");
  });

  test("direct chats with the bot are skipped, whether configured by chat id or recognised by the bot's open_id", () => {
    expect(mapSearchItem(message({ chat_id: "oc_botchat_cfg", chat_partner: { open_id: "ou_other_app_bot" }, sender: { id: SELF, sender_type: "user" } }), IDENTITY, false))
      .toEqual({ kind: "skip", reason: "bot_chat" });
    expect(mapSearchItem(message({ chat_id: "oc_botchat_auto", chat_partner: { open_id: BOT, name: "玄武" }, sender: { id: SELF, sender_type: "user" } }), IDENTITY, false))
      .toEqual({ kind: "skip", reason: "bot_chat" });
    // A group that happens to contain the bot is not a bot direct chat.
    expect(mapSearchItem(message({ chat_id: "oc_botchat_cfg", chat_type: "group" }), IDENTITY, false).kind).toBe("event");
    // Messages sent by bots/apps in groups are not triaged from the user path.
    expect(mapSearchItem(message({ chat_type: "group", sender: { id: "cli_app", sender_type: "app" } }), IDENTITY, false))
      .toEqual({ kind: "skip", reason: "not_a_user" });
  });

  test("deleted, empty, id-less, chat-less and unparseable-time messages are dropped; non-text gets a placeholder", () => {
    const skip = (extra: Record<string, unknown>) => mapSearchItem(message(extra), IDENTITY, false);
    expect(skip({ deleted: true })).toEqual({ kind: "skip", reason: "deleted" });
    expect(skip({ message_id: "" })).toEqual({ kind: "skip", reason: "missing_id" });
    expect(skip({ chat_id: "" })).toEqual({ kind: "skip", reason: "missing_chat_id" });
    expect(skip({ create_time: "yesterday" })).toEqual({ kind: "skip", reason: "invalid_time" });
    expect(skip({ content: "", msg_type: "" })).toEqual({ kind: "skip", reason: "empty_content" });
    expect(skip({ sender: {} })).toEqual({ kind: "skip", reason: "missing_sender" });
    expect(line(skip({ content: "", msg_type: "image" })).text).toBe("[image 消息]");
  });

  test("runs merge: duplicates across at-me and all-group collapse once, mentions_self wins, output is time ordered", () => {
    const group = (id: string, at: number) => message({ message_id: id, chat_id: "oc_group_1", chat_type: "group", chat_name: "项目群", create_time: String(at), sender: { id: "ou_li", name: "李四", sender_type: "user" } });
    const { lines, skipped } = mapSearchRuns([
      { data: { messages: [group("om_b", T0 + 2000), group("om_a", T0)] }, mentionsSelf: false },
      { data: { messages: [group("om_b", T0 + 2000), message({ chat_id: "oc_botchat_cfg" })] }, mentionsSelf: true }
    ], IDENTITY);
    expect(lines.map((item) => [item.id, item.hints.mentions_self])).toEqual([["om_a", false], ["om_b", true]]);
    expect(skipped).toEqual({ bot_chat: 1 });
  });
});

describe("history", () => {
  const request: HistoryRequest = {
    chat: { key: "oc_direct_a", type: "direct", label: "张三（飞书单聊）" }, reply_target: { chat_id: "oc_direct_a" },
    start: "2026-10-30T00:00:00.000Z", end: "2026-10-31T08:00:00.000Z", limit: 2
  };

  test("reads the chat by chat_id as the user; end widened by one minute; page size capped at 50", () => {
    const args = historyArgs(request);
    expect(args.slice(0, 3)).toEqual(["im", "+chat-messages-list", "--chat-id=oc_direct_a"]);
    expect(args).toContain(`--start=${localIso(new Date("2026-10-30T00:00:00.000Z"))}`);
    expect(args).toContain(`--end=${localIso(new Date("2026-10-31T08:01:00.000Z"))}`);
    expect(args).toContain("--as=user");
    expect(args).toContain("--page-size=2");
    expect(historyArgs({ ...request, limit: 100 })).toContain("--page-size=50");
    expect(() => historyArgs({ ...request, chat: { key: "--evil", type: "direct" }, reply_target: null })).toThrow();
    expect(() => historyArgs({ ...request, limit: 0 })).toThrow();
    expect(() => historyArgs({ ...request, start: request.end, end: request.start })).toThrow();
  });

  test("includes my own messages as is_self, keeps the requested chat, returns the latest `limit` oldest-first", () => {
    const data = { messages: [
      { message_id: "om_h3", chat_id: "oc_direct_a", content: "那就周五", create_time: String(T0), sender: { id: "ou_zhang", name: "张三", sender_type: "user" } },
      { message_id: "om_h2", chat_id: "oc_direct_a", content: "评审能挪吗", create_time: String(T0 - 60_000), sender: { id: SELF, name: "我", sender_type: "user" } },
      { message_id: "om_h1", chat_id: "oc_direct_a", content: "更早的", create_time: String(T0 - 120_000), sender: { id: "ou_zhang", name: "张三", sender_type: "user" } },
      { message_id: "om_hx", chat_id: "oc_direct_a", content: "撤回", deleted: true, create_time: String(T0), sender: { id: "ou_zhang" } }
    ] };
    const lines = mapHistory(data, request, [SELF]);
    expect(lines.map((item) => [item.id, item.is_self])).toEqual([["om_h2", true], ["om_h3", false]]);
    for (const item of lines) {
      expect(item.chat).toEqual({ key: "oc_direct_a", type: "direct", label: "张三（飞书单聊）" });
      expect(item.reply_target).toEqual({ chat_id: "oc_direct_a" });
      expect(validateSourceEventLine(item).ok).toBe(true);
    }
  });
});

describe("send", () => {
  const request = { idempotency_key: "act-7:send", reply_target: { chat_id: "oc_direct_a" }, text: "@周五可以" };

  test("sends back to the chat as the user; text never enters argv", () => {
    const args = sendArgs(request, { sendAsUser: true });
    expect(args).toEqual(["im", "+messages-send", "--chat-id=oc_direct_a", "--as=user", "--text=-", "--idempotency-key=act-7:send", "--format=json"]);
    expect(args.join(" ")).not.toContain("周五");
  });

  test("rejects when disabled, empty, too long, or targeting something that is not a chat id", () => {
    expect(() => sendArgs(request, { sendAsUser: false })).toThrow();
    expect(() => sendArgs({ ...request, text: "  " }, { sendAsUser: true })).toThrow();
    expect(() => sendArgs({ ...request, text: "字".repeat(2001) }, { sendAsUser: true })).toThrow();
    expect(() => sendArgs({ ...request, reply_target: { chat_id: "ou_someone" } }, { sendAsUser: true })).toThrow();
    expect(() => sendArgs({ ...request, idempotency_key: "" }, { sendAsUser: true })).toThrow();
  });

  test("long idempotency keys map to a stable key within Feishu's 50-character limit", () => {
    const long = `action:${"x".repeat(80)}`;
    expect(larkIdempotencyKey(long)).toHaveLength(50);
    expect(larkIdempotencyKey(long)).toBe(larkIdempotencyKey(long));
    expect(larkIdempotencyKey(`${long}y`)).not.toBe(larkIdempotencyKey(long));
    expect(larkIdempotencyKey("-flag")).toStartWith("xw-");
  });

  test("exit codes and receipt", () => {
    expect(sendExitCode(0, false)).toBe(0);
    expect(sendExitCode(1, false)).toBe(1);
    expect(sendExitCode(3, false)).toBe(1);
    expect(sendExitCode(4, false)).toBe(3);
    expect(sendExitCode(5, false)).toBe(3);
    expect(sendExitCode(0, true)).toBe(3);
    expect(sendReceiptRef('{"ok":true,"data":{"message_id":"om_sent"}}')).toBe("om_sent");
    expect(sendReceiptRef("not json")).toBe("");
  });
});

describe("helpers", () => {
  test("search runs per kind; group ids validated", () => {
    const runs = searchRuns(["at-me", "all-direct", "at-me"], ["oc_g1", "oc_g2"], new Date(T0 - 60_000), new Date(T0));
    expect(runs.map((run) => [run.args.slice(2).filter((arg) => !arg.startsWith("--start") && !arg.startsWith("--end"))[0], run.mentionsSelf])).toEqual([
      ["--chat-type=group", true], ["--chat-type=p2p", false], ["--chat-id=oc_g1,oc_g2", false]
    ]);
    expect(runs[0]!.args).toContain("--as=user");
    expect(() => searchRuns(["everything"], [], new Date(T0), new Date(T0))).toThrow();
    expect(() => searchRuns([], ["--evil"], new Date(T0), new Date(T0))).toThrow();
  });

  test("poll window re-reads five minutes before the cursor and never more than a day back", () => {
    const now = new Date(T0);
    expect(pollWindow("2026-10-31T07:58:00.000Z", now, 60_000).start.toISOString()).toBe("2026-10-31T07:53:00.000Z");
    expect(pollWindow(undefined, now, 60_000).start.toISOString()).toBe("2026-10-31T07:54:00.000Z");
    expect(pollWindow("2026-10-01T00:00:00.000Z", now, 60_000).start.toISOString()).toBe("2026-10-30T08:00:00.000Z");
  });

  test("time, settings, envelopes and identities", () => {
    expect(toIso(String(T0))).toBe("2026-10-31T08:00:00.000Z");
    expect(toIso(String(T0 / 1000))).toBe("2026-10-31T08:00:00.000Z");
    expect(toIso("2026-10-31 16:00")).toBe(new Date(2026, 9, 31, 16, 0).toISOString());
    expect(toIso("nope")).toBe("");
    expect(settingList('["oc_a","oc_b"]')).toEqual(["oc_a", "oc_b"]);
    expect(envelopeData('{"ok":true,"data":{"messages":[]}}')).toEqual({ messages: [] });
    expect(() => envelopeData('{"ok":false,"error":{"message":"no auth"}}')).toThrow("no auth");
    expect(selfOpenIdFromStatus('{"identities":{"user":{"openId":"ou_self"}}}')).toBe("ou_self");
    expect(botOpenIdFromInfo('{"bot":{"open_id":"ou_bot"}}')).toBe("ou_bot");
    expect(botOpenIdFromInfo("error")).toBe("");
  });
});
