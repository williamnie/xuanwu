/**
 * 钉钉插件映射单测（TD-2 第 11 节）。全部是构造的 dws 输出，不含任何真实会话数据。
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConnectorManifest } from "../../src/pi/intake/connectorManifest.ts";
import { validateSourceEventLine } from "../../src/pi/inbox/sourceEvent.ts";
import {
  cleanDownloadHints, cleanMediaPlaceholders, dwsErrorSummary, dwsSignedOut, extractAttachments, groupInfoArgs, mediaArgs, parseMediaRequest, groupTitleFromInfo, historyArgs, listenSubscriptions, mapEvent, mapHistory, PeerBook, sendArgs, sendReceiptRef, settingList, toIso,
  type EventLine, type HistoryRequest, type MapResult
} from "./map.ts";

const SELF = "od-self";
const DIRECT = { chat: "direct" as const, mentionsSelf: false };
const GROUP = { chat: "group" as const, mentionsSelf: false };
const AT_ME = { chat: "group" as const, mentionsSelf: true };
const T0 = 1793433600000; // 2026-10-31T08:00:00.000Z

function line(result: MapResult): EventLine {
  if (result.kind !== "event") throw new Error(`expected event, got skip: ${result.reason}`);
  // Whatever the plugin emits must pass the host's 5.2 validation unchanged.
  const validated = validateSourceEventLine(JSON.parse(JSON.stringify(result.line)));
  if (!validated.ok) throw new Error(`host rejects line: ${validated.reason}`);
  return result.line;
}

describe("manifest", () => {
  test("is a valid v1 source manifest with self_id role and history catch-up", () => {
    const raw = JSON.parse(readFileSync(join(import.meta.dir, "manifest.json"), "utf8"));
    const parsed = parseConnectorManifest(raw);
    expect(parsed.ok).toBe(true);
    expect(raw.id).toBe("dingtalk");
    expect(raw.source).toMatchObject({ mode: "stream", catch_up: "history", default_tier: { direct: "triage", group: "context_only" } });
    expect(raw.settings.find((setting: { role?: string }) => setting.role === "self_id").key).toBe("DWS_SELF_ID");
    // 「联系我」的 owner 逻辑已移出（TD-6 再定）。
    expect(JSON.stringify(raw)).not.toContain("CONTACT");
  });
});

describe("live events", () => {
  test("DingTalk system senders such as 钉钉电话 are skipped (their history cannot be read)", () => {
    const result = mapEvent({ message_id: "m9", conversation_id: "cid-call", sender: "钉钉电话", sender_open_dingtalk_id: "Dt02-call",
      content: "最近通话：张三", create_time: T0 }, DIRECT, [SELF], new PeerBook());
    expect(result).toEqual({ kind: "skip", reason: "system_sender" });
  });

  test("media placeholders keep only their kind", () => {
    const event = line(mapEvent({ message_id: "m8", conversation_id: "cid-direct-a", sender: "张三", sender_open_dingtalk_id: "od-zhang",
      content: "[图片消息](mediaId=@lQLPKGrsXq_lTc3N)海哥看下这个", create_time: T0 }, DIRECT, [SELF], new PeerBook()));
    expect(event.text).toBe("[图片消息]海哥看下这个");
    expect(cleanMediaPlaceholders("[文件](mediaId=abc) 和 [链接](https://x.y)")).toBe("[文件] 和 [链接](https://x.y)");
  });

  test("dws error summary prefers the JSON message over a trailing brace", () => {
    expect(dwsErrorSummary("", '{\n  "code": "403",\n  "message": "no permission to read conversation"\n}', 1)).toBe("403: no permission to read conversation");
    expect(dwsErrorSummary("boom: auth expired\n", "", 1)).toBe("boom: auth expired");
    expect(dwsErrorSummary("", "}\n", 2)).toBe("dws exited with code 2");
  });

  test("someone's direct message: chat key is conversation_id, reply target is the peer", () => {
    const peers = new PeerBook();
    const event = line(mapEvent({
      type: "user_im_message_receive_single", message_id: "m1", conversation_id: "cid-direct-a",
      sender: "张三", sender_open_dingtalk_id: "od-zhang", content: "明天的评审还开吗", create_time: T0
    }, DIRECT, [SELF], peers));
    expect(event).toEqual({
      type: "event", id: "m1", occurred_at: "2026-10-31T08:00:00.000Z",
      chat: { key: "cid-direct-a", type: "direct", label: "张三" }, thread_key: "",
      sender: { key: "od-zhang", name: "张三" }, is_self: false, text: "明天的评审还开吗",
      reply_target: { chat: "direct", openDingtalkId: "od-zhang", conversationId: "cid-direct-a" },
      hints: { mentions_self: false }, url: null
    });
  });

  test("my own direct message stays in the original conversation and still replies to the peer", () => {
    const peers = new PeerBook();
    line(mapEvent({ message_id: "m1", conversation_id: "cid-direct-a", sender: "张三", sender_open_dingtalk_id: "od-zhang", content: "在吗", create_time: T0 }, DIRECT, [SELF], peers));
    const mine = line(mapEvent({
      message_id: "m2", conversation_id: "cid-direct-a", sender: "我", sender_open_dingtalk_id: SELF, content: "在，下午聊", create_time: T0 + 60_000
    }, DIRECT, [SELF], peers));
    expect(mine.chat).toEqual({ key: "cid-direct-a", type: "direct", label: "张三" });
    expect(mine.is_self).toBe(true);
    expect(mine.sender.key).toBe(SELF);
    // Not my own ID: replies in this chat must go to the peer.
    expect(mine.reply_target).toEqual({ chat: "direct", openDingtalkId: "od-zhang", conversationId: "cid-direct-a" });
  });

  test("my direct message to a peer not seen yet: same conversation key, no reply target, no self label", () => {
    const peers = new PeerBook();
    const mine = line(mapEvent({ message_id: "m3", conversation_id: "cid-direct-b", sender: "我", sender_open_dingtalk_id: SELF, content: "合同发你了", create_time: T0 }, DIRECT, [SELF], peers));
    expect(mine.chat).toEqual({ key: "cid-direct-b", type: "direct", label: "" });
    expect(mine.is_self).toBe(true);
    expect(mine.reply_target).toBeNull();
    // Two of my messages in two direct chats never collapse into one "chat with myself".
    const other = line(mapEvent({ message_id: "m4", conversation_id: "cid-direct-c", sender_open_dingtalk_id: SELF, content: "收到", create_time: T0 }, DIRECT, [SELF], peers));
    expect(other.chat.key).toBe("cid-direct-c");
    expect(other.chat.key).not.toBe(mine.chat.key);
  });

  test("group message replies to the group; at-me subscription sets mentions_self", () => {
    const peers = new PeerBook();
    const group = line(mapEvent({
      type: "user_im_message_receive_group", message_id: "g1", conversation_id: "cid-group-1", conversation_title: "项目群",
      sender: "李四", sender_open_dingtalk_id: "od-li", content: "@我 看下报价", create_time: String(T0 / 1000)
    }, AT_ME, [SELF], peers));
    expect(group).toMatchObject({
      occurred_at: "2026-10-31T08:00:00.000Z",
      chat: { key: "cid-group-1", type: "group", label: "项目群" },
      sender: { key: "od-li", name: "李四" }, is_self: false,
      reply_target: { chat: "group", conversationId: "cid-group-1" }, hints: { mentions_self: true }
    });
    const mine = line(mapEvent({ message_id: "g2", conversation_id: "cid-group-1", sender_open_dingtalk_id: SELF, content: "好的", create_time: T0 }, GROUP, [SELF], peers));
    expect(mine).toMatchObject({ is_self: true, chat: { key: "cid-group-1", label: "群聊 …roup-1" }, reply_target: { chat: "group", conversationId: "cid-group-1" } });
  });

  test("quotes and merged forwards are folded into text and flagged in hints", () => {
    const event = line(mapEvent({
      message_id: "q1", conversation_id: "cid-group-1", sender: "王经理", sender_open_dingtalk_id: "od-wang", content: "这个能周五前好吗",
      create_time: T0, quoted_message: { sender: "我", content: "报价单在做了" },
      forward_messages: [{ sender: "客户", content: "要含税价" }, { sender_open_dingtalk_id: "od-x", content: "附件见邮件" }]
    }, GROUP, [SELF], new PeerBook()));
    expect(event.text).toBe("这个能周五前好吗\n> 引用 我：报价单在做了\n[合并转发 2 条]\n- 客户：要含税价\n- od-x：附件见邮件");
    expect(event.hints).toEqual({ mentions_self: false, quoted: true, forwarded_count: 2 });
  });

  test("recall, read receipts and reactions are dropped", () => {
    const peers = new PeerBook();
    const skip = (event: Record<string, unknown>) => mapEvent(event, GROUP, [SELF], peers);
    expect(skip({ type: "user_im_message_recall", message_id: "m1", conversation_id: "cid", sender_open_dingtalk_id: "od-a", content: "撤回了", create_time: T0 }))
      .toEqual({ kind: "skip", reason: "recall" });
    expect(skip({ type: "user_im_message_read", event_id: "e2", conversation_id: "cid", reader_open_dingtalk_id: "od-a", create_time: T0 }))
      .toEqual({ kind: "skip", reason: "read_receipt" });
    expect(skip({ event_id: "e3", conversation_id: "cid", reader_open_dingtalk_id: "od-a" })).toEqual({ kind: "skip", reason: "read_receipt" });
    expect(skip({ type: "user_im_message_reaction", message_id: "m4", conversation_id: "cid", content: "👍" })).toEqual({ kind: "skip", reason: "reaction" });
    expect(skip({ message_id: "m5", conversation_id: "cid", sender_open_dingtalk_id: "od-a", create_time: T0 })).toEqual({ kind: "skip", reason: "empty_content" });
  });

  test("never falls back to the sender as chat key", () => {
    expect(mapEvent({ message_id: "m1", sender_open_dingtalk_id: "od-a", content: "hi", create_time: T0 }, DIRECT, [SELF], new PeerBook()))
      .toEqual({ kind: "skip", reason: "missing_conversation_id" });
    expect(mapEvent({ content: "no id", conversation_id: "cid" }, DIRECT, [SELF], new PeerBook())).toEqual({ kind: "skip", reason: "missing_id" });
    expect(mapEvent({ message_id: "m1", conversation_id: "cid", content: "hi", create_time: "not a time", sender_open_dingtalk_id: "od-a" }, DIRECT, [], new PeerBook()))
      .toEqual({ kind: "skip", reason: "invalid_time" });
  });

  test("time and settings parsing", () => {
    expect(toIso("1793433600")).toBe("2026-10-31T08:00:00.000Z");
    expect(toIso(T0)).toBe("2026-10-31T08:00:00.000Z");
    expect(toIso("2026-10-31T16:00:00+08:00")).toBe("2026-10-31T08:00:00.000Z");
    expect(toIso("")).toBe("");
    expect(settingList('["at-me","all-direct"]')).toEqual(["at-me", "all-direct"]);
    expect(settingList("cid-1, cid-2")).toEqual(["cid-1", "cid-2"]);
    expect(settingList(undefined)).toEqual([]);
  });

  test("settings become listen invocations; duplicates collapse; flag-like ids are rejected", () => {
    expect(listenSubscriptions(["at-me", "all-direct", "at-me"], ["cid-1"])).toEqual([
      { args: ["--kind", "at-me"], chat: "group", mentionsSelf: true },
      { args: ["--kind", "all-direct"], chat: "direct", mentionsSelf: false },
      { args: ["--kind", "group", "--chat-id", "cid-1"], chat: "group", mentionsSelf: false }
    ]);
    expect(() => listenSubscriptions([], ["--debug"])).toThrow("invalid group id");
    expect(() => listenSubscriptions(["everything"], [])).toThrow("unknown kind");
  });
});

describe("history", () => {
  const window = { start: "2026-10-30T00:00:00.000Z", end: "2026-10-31T08:00:00.000Z", limit: 30 };
  const directRequest: HistoryRequest = {
    chat: { key: "cid-direct-a", type: "direct", label: "张三" },
    reply_target: { chat: "direct", openDingtalkId: "od-zhang", conversationId: "cid-direct-a" }, ...window
  };

  test("request → +chat-messages args", () => {
    expect(historyArgs(directRequest)).toEqual([
      "chat", "+chat-messages", "--open-dingtalk-id=od-zhang",
      "--start=2026-10-30T00:00:00.000Z", "--end=2026-10-31T08:00:00.000Z",
      "--order=desc", "--page-all", "--page-limit=5", "--max-results=30", "--no-reactions", "--format=json"
    ]);
    expect(historyArgs({ chat: { key: "cid-group-1", type: "group" }, reply_target: null, ...window })[2]).toBe("--group=cid-group-1");
    expect(() => historyArgs({ ...directRequest, reply_target: null })).toThrow("requires reply_target.openDingtalkId");
    expect(() => historyArgs({ chat: { key: "--debug", type: "group" }, reply_target: null, ...window })).toThrow("invalid conversationId");
    expect(() => historyArgs({ ...directRequest, limit: 0 })).toThrow("invalid limit");
    expect(() => historyArgs({ ...directRequest, limit: 101 })).toThrow("invalid limit");
    expect(() => historyArgs({ ...directRequest, start: "yesterday" })).toThrow("invalid start");
    expect(() => historyArgs({ ...directRequest, start: window.end, end: window.start })).toThrow("start must not be after end");
    expect(() => historyArgs({ ...directRequest, chat: { key: "x", type: "email_thread" } })).toThrow("unsupported chat type");
  });

  test("output → event lines in the requested chat, including my own messages", () => {
    const lines = mapHistory({ result: { messages: [
      { messageId: "m2", sender: "张三", senderId: "od-zhang", text: "做好了", createTime: T0, quotedMessage: { sender: "我", text: "把支付回调改了" } },
      { messageId: "m1", sender: { name: "我" }, senderId: SELF, text: "张三，把支付回调改了", createTime: T0 - 3_600_000 },
      { messageId: "m0", sender: "张三", senderId: "od-zhang", text: null, createTime: T0 },
      { messageId: "m-recalled", sender: "张三", senderId: "od-zhang", text: "撤回", createTime: T0, recalled: true },
      { sender: "张三", text: "no id", createTime: T0 }
    ] } }, directRequest, [SELF]);
    expect(lines.map((item) => validateSourceEventLine(item).ok)).toEqual([true, true]);
    expect(lines).toEqual([
      {
        type: "event", id: "m2", occurred_at: "2026-10-31T08:00:00.000Z",
        chat: { key: "cid-direct-a", type: "direct", label: "张三" }, thread_key: "",
        sender: { key: "od-zhang", name: "张三" }, is_self: false, text: "做好了\n> 引用 我：把支付回调改了",
        reply_target: directRequest.reply_target, hints: { quoted: true }, url: null
      },
      {
        type: "event", id: "m1", occurred_at: "2026-10-31T07:00:00.000Z",
        chat: { key: "cid-direct-a", type: "direct", label: "张三" }, thread_key: "",
        sender: { key: SELF, name: "我" }, is_self: true, text: "张三，把支付回调改了",
        reply_target: directRequest.reply_target, hints: {}, url: null
      }
    ]);
    expect(mapHistory({ messages: [{ messageId: "x", sender: "A", text: "hi", createTime: T0 }] }, directRequest, [])[0]!.sender)
      .toEqual({ key: "name:A", name: "A" });
  });
});

describe("send", () => {
  test("request → dws chat message send args", () => {
    expect(sendArgs({ idempotency_key: "act-42:send", reply_target: { chat: "group", conversationId: "cid-group-1" }, text: "-收到，周五前给", quote_ref: "" }))
      .toEqual(["chat", "message", "send", "--conversation-id=cid-group-1", "--content=-收到，周五前给", "--idempotency-key=act-42:send"]);
    expect(sendArgs({ idempotency_key: "k1", reply_target: { chat: "direct", openDingtalkId: "od-zhang", conversationId: "cid-direct-a" }, text: "好" })[3])
      .toBe("--open-dingtalk-id=od-zhang");
  });

  test("invalid requests are rejected before dws runs", () => {
    const target = { chat: "group", conversationId: "cid-group-1" };
    expect(() => sendArgs({ idempotency_key: "", reply_target: target, text: "hi" })).toThrow("missing idempotency_key");
    expect(() => sendArgs({ idempotency_key: "k", reply_target: target, text: "  " })).toThrow("message is empty");
    expect(() => sendArgs({ idempotency_key: "k", reply_target: target, text: "字".repeat(2001) })).toThrow("exceeds 2000");
    expect(() => sendArgs({ idempotency_key: "k", reply_target: { chat: "direct" }, text: "hi" })).toThrow("unsupported reply_target");
    expect(() => sendArgs({ idempotency_key: "k", reply_target: null, text: "hi" })).toThrow("unsupported reply_target");
    expect(() => sendArgs({ idempotency_key: "k", reply_target: { chat: "group", conversationId: "--debug" }, text: "hi" })).toThrow("invalid conversationId");
    expect(() => sendArgs({ idempotency_key: "-k", reply_target: target, text: "hi" })).toThrow("invalid idempotency_key");
  });

  test("receipt ref is read from dws output when present", () => {
    expect(sendReceiptRef('{"result":{"messageId":"msg-1"}}')).toBe("msg-1");
    expect(sendReceiptRef('progress\n{"data":{"openMessageId":"msg-2"}}\n')).toBe("msg-2");
    expect(sendReceiptRef("ok")).toBe("");
  });
});

describe("群名查询（personal-agent-experience 10.3）", () => {
  test("finds the title under the usual keys and refuses unsafe conversation ids", () => {
    expect(groupTitleFromInfo({ result: { conversationInfo: { title: "真实群名", ownerNick: "群主" } } })).toBe("真实群名");
    expect(groupTitleFromInfo({ title: "官网项目群" })).toBe("官网项目群");
    expect(groupTitleFromInfo({ data: { conversation: { conversationTitle: "安卓需求" } } })).toBe("安卓需求");
    expect(groupTitleFromInfo({ result: { name: "黑五活动" } })).toBe("黑五活动");
    expect(groupTitleFromInfo({ data: {} })).toBe("");
    expect(groupTitleFromInfo(null)).toBe("");
    expect(groupInfoArgs("cid-abc==")).toEqual(["chat", "+conversation-info", "--group=cid-abc==", "--format", "json"]);
    expect(() => groupInfoArgs("a b")).toThrow();
  });
});

describe("附件（personal-agent-experience 10.4）", () => {
  test("media placeholders become attachments that remember the message; quoted media is not ours", () => {
    const found = extractAttachments("[图片消息](mediaId=@lQLPabc) 看下 [文件] 排期.xlsx", "msg-1", "cid-1");
    expect(found.map((item) => [item.kind, item.name])).toEqual([["image", ""], ["file", "排期.xlsx"]]);
    expect(JSON.parse(found[0]!.ref)).toEqual({ message_id: "msg-1", conversation_id: "cid-1", media_id: "@lQLPabc", index: 0 });
    expect(extractAttachments("好的 > 引用 琳：[图片消息](mediaId=$x)", "m", "c")).toEqual([]);
    expect(extractAttachments("[分享] 链接", "m", "c")).toEqual([]);
    expect(cleanDownloadHints("[图片消息] 注意：如需下载使用dws chat message download-media命令下载")).toBe("[图片消息]");
  });

  test("the media command downloads by message id first, then by media id", () => {
    const ref = JSON.stringify({ message_id: "msg-1", conversation_id: "cid-1", media_id: "@lQLPabc", index: 0 });
    const request = parseMediaRequest(JSON.stringify({ ref, out_dir: "/data/attachments/7/0" }));
    const [first, second] = mediaArgs(request);
    expect(first).toEqual(["chat", "+messages-mget", "--msg-ids=msg-1", "--download-resources", "--output-dir=.", "--format", "json"]);
    expect(second).toContain("--resource-id=@lQLPabc");
    expect(second).toContain("--output=./");
    expect(mediaArgs({ ...request, mediaId: "" })).toHaveLength(1);
    expect(() => parseMediaRequest(JSON.stringify({ ref, out_dir: "relative" }))).toThrow("absolute");
    expect(() => parseMediaRequest(JSON.stringify({ ref: JSON.stringify({ message_id: "a b" }), out_dir: "/x" }))).toThrow();
  });
});

 test("file placeholder preserves spaces and records fileId without using it for download", () => {
  const [file] = extractAttachments("[文件] 项目 排期 v2.xlsx fileId: resource-123", "msg-1", "cid-1");
  expect(file?.name).toBe("项目 排期 v2.xlsx");
  expect(JSON.parse(file!.ref)).toEqual({ message_id: "msg-1", conversation_id: "cid-1", file_id: "resource-123", index: 0 });
  expect(mediaArgs(parseMediaRequest(JSON.stringify({ ref: file!.ref, out_dir: "/tmp/files" })))).toHaveLength(1);
});

for (const outer of ["quoted_message", "quotedMessage"]) {
  test(`${outer} preserves quote text and selects the first nonempty string id`, () => {
    for (const quote of [{ messageId: "old", id: "fallback" }, { messageId: "", message_id: "old" }, { messageId: 1, msg_id: "old" }, { id: "old" }, {}]) {
      const event = line(mapEvent({ message_id: "reply", conversation_id: "chat", sender: "张三", content: "回复", create_time: T0,
        [outer]: { sender: "我", content: "原话", ...quote } }, DIRECT, [], new PeerBook()));
      expect(event.text).toBe("回复\n> 引用 我：原话");
      expect(event.hints.quoted_message_id).toBe(Object.keys(quote).length ? "old" : undefined);
    }
  });
}

test("dws exits 0 when signed out, so the auth check reads the JSON", () => {
  expect(dwsSignedOut('{"success":true,"authenticated":false,"message":"未登录"}')).toBe(true);
  expect(dwsSignedOut('{"success":true,"authenticated":true,"refresh_token_valid":true}')).toBe(false);
  // 密钥读不到是不确定状态，不当成没登录。
  expect(dwsSignedOut('{"success":true,"authenticated":false,"reason":"dek_missing"}')).toBe(false);
  expect(dwsSignedOut("not json")).toBe(false);
});
