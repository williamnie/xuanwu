/**
 * Gmail 插件映射单测（TD-2 第 11 节）。全部是构造的 Gmail API 响应，不含任何真实邮件。
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConnectorManifest } from "../../src/pi/intake/connectorManifest.ts";
import { validateSourceEventLine } from "../../src/pi/inbox/sourceEvent.ts";
import {
  bodyText, buildRaw, mapMessage, nextCursor, parseAddress, parseAddressList, pollQueries, replySubject, selfAddresses,
  sendPlan, threadSubject, type EventLine, type GmailMessage, type MapResult
} from "./map.ts";

const ME = "me@example.com";
const SELVES = selfAddresses("Me@Example.com", ["alias@example.org"]);
const T0 = 1793433600000; // 2026-10-31T08:00:00.000Z

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

function mail(id: string, threadId: string, headers: Record<string, string>, body: string, extra: Partial<GmailMessage> = {}): GmailMessage {
  return {
    id, threadId, internalDate: String(T0), labelIds: ["INBOX"],
    payload: {
      mimeType: "multipart/alternative",
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      parts: [{ mimeType: "text/plain", body: { data: b64(body) } }, { mimeType: "text/html", body: { data: b64(`<p>${body}</p>`) } }]
    },
    ...extra
  };
}

function line(result: MapResult): EventLine {
  if (result.kind !== "event") throw new Error(`expected event, got skip: ${result.reason}`);
  const validated = validateSourceEventLine(JSON.parse(JSON.stringify(result.line)));
  if (!validated.ok) throw new Error(`host rejects line: ${validated.reason}`);
  return result.line;
}

describe("manifest", () => {
  test("is a valid v1 poll manifest with email_thread tier and self_id addresses", () => {
    const raw = JSON.parse(readFileSync(join(import.meta.dir, "manifest.json"), "utf8"));
    expect(parseConnectorManifest(raw).ok).toBe(true);
    expect(raw.id).toBe("gmail");
    expect(raw.source).toMatchObject({ mode: "poll", catch_up: "cursor", default_tier: { email_thread: "triage" } });
    expect(raw.settings.find((setting: { role?: string }) => setting.role === "self_id").key).toBe("GMAIL_SELF_ADDRESSES");
    expect(JSON.stringify(raw)).not.toContain("朱雀");
  });
});

describe("messages", () => {
  test("incoming mail: chat key is the thread id, sender is the address, reply goes back to the thread", () => {
    const event = line(mapMessage(mail("m1", "t-100", {
      From: '"王经理" <Wang@Partner.example>', To: ME, Subject: "报价单", "Message-ID": "<m1@partner.example>"
    }, "请周五前确认报价。"), SELVES));
    expect(event).toEqual({
      type: "event", id: "m1", occurred_at: "2026-10-31T08:00:00.000Z",
      chat: { key: "t-100", type: "email_thread", label: "报价单" }, thread_key: "",
      sender: { key: "wang@partner.example", name: "王经理" }, is_self: false, text: "报价单\n\n请周五前确认报价。",
      reply_target: { threadId: "t-100", messageId: "<m1@partner.example>", subject: "报价单", to: "wang@partner.example" },
      hints: { labels: ["INBOX"] }, url: "https://mail.google.com/mail/u/0/#all/t-100"
    });
  });

  test("a thread's replies (from different people, with Re:/回复: prefixes) all land in the same chat with the same label", () => {
    const first = line(mapMessage(mail("m1", "t-100", { From: "a@partner.example", Subject: "报价单" }, "一"), SELVES));
    const second = line(mapMessage(mail("m2", "t-100", { From: "b@partner.example", Subject: "Re: RE: 报价单" }, "二"), SELVES));
    const third = line(mapMessage(mail("m3", "t-100", { From: "c@partner.example", Subject: "回复：Fwd: 报价单" }, "三"), SELVES));
    expect(new Set([first.chat.key, second.chat.key, third.chat.key])).toEqual(new Set(["t-100"]));
    expect(new Set([first.chat.label, second.chat.label, third.chat.label])).toEqual(new Set(["报价单"]));
    // Two threads with the same correspondent never merge (no more from:<address> keys).
    const other = line(mapMessage(mail("m4", "t-200", { From: "a@partner.example", Subject: "另一件事" }, "四"), SELVES));
    expect(other.chat.key).toBe("t-200");
    // Reply-To wins over From for the reply address.
    const replyTo = line(mapMessage(mail("m5", "t-300", { From: "noreply@x.example", "Reply-To": "Desk <desk@x.example>", Subject: "工单" }, "五"), SELVES));
    expect(replyTo.reply_target?.to).toBe("desk@x.example");
  });

  test("my sent mail: is_self, stays in its thread, reply target is the first other recipient", () => {
    const mine = line(mapMessage(mail("m6", "t-100", {
      From: "我 <ME@example.com>", To: "me@example.com, \"Wang, Jun\" <wang@partner.example>", Cc: "c@partner.example", Subject: "Re: 报价单", "Message-ID": "<m6@example.com>"
    }, "周五前给你。", { labelIds: ["SENT"] }), SELVES));
    expect(mine).toMatchObject({ is_self: true, chat: { key: "t-100", label: "报价单" }, sender: { key: "me@example.com", name: "我" } });
    expect(mine.reply_target).toEqual({ threadId: "t-100", messageId: "<m6@example.com>", subject: "Re: 报价单", to: "wang@partner.example" });
    // Sent from an alias in the self list.
    expect(line(mapMessage(mail("m7", "t-1", { From: "alias@example.org", To: "x@y.example", Subject: "s" }, "b"), SELVES)).is_self).toBe(true);
    // Sent via a send-as address not in the list: the SENT label still marks it as mine.
    expect(line(mapMessage(mail("m8", "t-1", { From: "other-sendas@example.net", To: "x@y.example", Subject: "s" }, "b", { labelIds: ["SENT"] }), SELVES)).is_self).toBe(true);
    // A note to myself: no one else to reply to.
    expect(line(mapMessage(mail("m9", "t-2", { From: ME, To: ME, Subject: "备忘" }, "b", { labelIds: ["SENT", "INBOX"] }), SELVES)).reply_target).toBeNull();
    // Someone else's mail is never self even when sent to me.
    expect(line(mapMessage(mail("m10", "t-3", { From: "x@y.example", To: ME, Subject: "s" }, "b"), SELVES)).is_self).toBe(false);
  });

  test("drafts, spam, trash and malformed messages are dropped", () => {
    const base = (extra: Partial<GmailMessage>) => mapMessage(mail("m1", "t-1", { From: "x@y.example", Subject: "s" }, "b", extra), SELVES);
    expect(base({ labelIds: ["DRAFT"] })).toEqual({ kind: "skip", reason: "draft" });
    expect(base({ labelIds: ["SPAM"] })).toEqual({ kind: "skip", reason: "spam" });
    expect(base({ labelIds: ["TRASH", "INBOX"] })).toEqual({ kind: "skip", reason: "trash" });
    expect(base({ threadId: "" })).toEqual({ kind: "skip", reason: "missing_thread_id" });
    expect(base({ id: "" })).toEqual({ kind: "skip", reason: "missing_id" });
    expect(base({ internalDate: "soon" })).toEqual({ kind: "skip", reason: "invalid_time" });
    expect(mapMessage(mail("m1", "t-1", { Subject: "s" }, "b"), SELVES)).toEqual({ kind: "skip", reason: "missing_sender" });
  });

  test("html-only bodies become text; very long bodies are cut and flagged", () => {
    const html: GmailMessage = { id: "h1", threadId: "t-h", internalDate: String(T0), payload: { mimeType: "text/html", headers: [{ name: "From", value: "x@y.example" }, { name: "Subject", value: "通知" }], body: { data: b64("<style>p{}</style><p>第一段</p><p>A &amp; B</p>") } } };
    expect(bodyText(html)).toBe("第一段\nA & B");
    const long = line(mapMessage(mail("l1", "t-l", { From: "x@y.example", Subject: "长" }, "字".repeat(9000)), SELVES));
    expect([...long.text]).toHaveLength(8000);
    expect(long.hints.truncated).toBe(true);
    expect(line(mapMessage(mail("e1", "t-e", { From: "x@y.example" }, "无题"), SELVES)).chat.label).toBe("（无主题）");
  });
});

describe("poll", () => {
  test("queries re-read five minutes before the cursor, include sent mail, and start one day back on first run", () => {
    expect(pollQueries("1793433600", T0, "in:inbox", true)).toEqual({ since: 1793433300, queries: ["(in:inbox) after:1793433300", "in:sent after:1793433300"] });
    expect(pollQueries(undefined, T0, "", false).queries).toEqual([`(in:inbox -category:promotions -category:social) after:${1793433600 - 86_400 - 300}`]);
  });

  test("cursor advances to the newest mail and never moves back", () => {
    expect(nextCursor("1793433600", [{ internalDate: String(T0 + 5000) }, { internalDate: String(T0 - 9000) }])).toBe("1793433605");
    expect(nextCursor("1793433600", [{ internalDate: String(T0 - 9000) }])).toBe("1793433600");
    expect(nextCursor(undefined, [])).toBe("");
  });
});

describe("send", () => {
  const target = { threadId: "t-100", messageId: "<m1@partner.example>", subject: "报价单", to: "Wang@Partner.example" };

  test("replies in the thread to the reply address with Re: subject", () => {
    expect(sendPlan({ idempotency_key: "act-1", reply_target: target, text: "收到" })).toEqual({
      key: "act-1", threadId: "t-100", to: "wang@partner.example", subject: "Re: 报价单", inReplyTo: "<m1@partner.example>", text: "收到"
    });
    expect(replySubject("RE: 报价单")).toBe("RE: 报价单");
  });

  test("rejects bad targets, empty or oversized text, and header injection in the address", () => {
    expect(() => sendPlan({ idempotency_key: "k", reply_target: { ...target, to: "a@b.example\r\nBcc: x@y" }, text: "hi" })).toThrow();
    expect(() => sendPlan({ idempotency_key: "k", reply_target: { ...target, threadId: "" }, text: "hi" })).toThrow();
    expect(() => sendPlan({ idempotency_key: "k", reply_target: null, text: "hi" })).toThrow();
    expect(() => sendPlan({ idempotency_key: "k", reply_target: target, text: " " })).toThrow();
    expect(() => sendPlan({ idempotency_key: "k", reply_target: target, text: "字".repeat(2001) })).toThrow();
    expect(() => sendPlan({ idempotency_key: "", reply_target: target, text: "hi" })).toThrow();
  });

  test("raw mail strips newlines from headers and encodes non-ASCII subjects", () => {
    const raw = Buffer.from(buildRaw({ from: ME, to: "x@y.example", subject: "Re: 报价\r\nBcc: evil@z", text: "正文", inReplyTo: "<m1@p>" }), "base64url").toString("utf8");
    const [head, body] = raw.split("\r\n\r\n");
    expect(head).not.toContain("Bcc:");
    expect(head).toContain(`Subject: =?UTF-8?B?${Buffer.from("Re: 报价 Bcc: evil@z").toString("base64")}?=`);
    expect(head).toContain("In-Reply-To: <m1@p>");
    expect(Buffer.from(body!.trim(), "base64").toString("utf8")).toBe("正文");
  });
});

describe("helpers", () => {
  test("addresses and subjects", () => {
    expect(parseAddress('"Li Si" <LI@X.example>')).toEqual({ name: "Li Si", address: "li@x.example" });
    expect(parseAddressList('"Wang, Jun" <w@x.example>, b@y.example')).toEqual([{ name: "Wang, Jun", address: "w@x.example" }, { name: "", address: "b@y.example" }]);
    expect(threadSubject("Re: Fwd: 回复: 计划")).toBe("计划");
    expect(SELVES).toEqual(["me@example.com", "alias@example.org"]);
  });
});
