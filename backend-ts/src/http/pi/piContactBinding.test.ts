import { describe, expect, test } from "bun:test";
import { beginContactBinding, CONTACT_BINDING_TTL_MS, consumeContactBinding, isContactBindingCommand } from "../../pi/contact/contactBinding.ts";
import { CONTACT_BINDING_KEY, contactRoute, isContactSender, readContactSettings, writeContactSettings } from "../../pi/contact/contactSettings.ts";
import { handleContactCommand } from "./piContactCommands.ts";
import { audits, MANAGED } from "./piInboxAutonomy.testFixture.ts";
import { configure, contactFixture, ON_DUTY, USER_ID } from "./piContact.testFixture.ts";

const setup = contactFixture("xuanwu-contact-binding-");
const PRIVATE = { channel: "telegram", chatID: "42", chatType: "private", senderIDs: ["42"] };

describe("contact target and approval identity", () => {
  test("target alone enables notification routing but never text approval; legacy explicit owners survive", async () => {
    const f = await setup();
    writeContactSettings(f.db, { channel: "telegram", chat_id: "42" });
    const settings = readContactSettings(f.db);
    expect(contactRoute(settings)).toEqual({ channel: "telegram", chatID: "42" });
    expect(isContactSender(settings, PRIVATE)).toBe(false);
    expect(await handleContactCommand(f.context, { ...PRIVATE, text: "批准 1" })).toEqual({ handled: false });
    configure(f);
    expect(readContactSettings(f.db).user_id).toBe(USER_ID);
    writeContactSettings(f.db, { daily_limit: 12 });
    expect(readContactSettings(f.db).user_id).toBe(USER_ID);
    writeContactSettings(f.db, { chat_id: "new-chat" });
    expect(readContactSettings(f.db).user_id).toBe("");
  });

  test("HTTP cannot create an approval identity, including while switching targets", async () => {
    const f = await setup();
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { channel: "telegram", chat_id: "42", user_id: "42" } })).status).toBe(400);
    expect(readContactSettings(f.db).channel).toBe("");
    configure(f);
    const existing = readContactSettings(f.db);
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { ...existing, daily_limit: 5 } })).status).toBe(200);
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { chat_id: "new-chat", user_id: USER_ID } })).status).toBe(400);
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { chat_id: "new-chat" } })).status).toBe(200);
    expect((await f.call("/api/pi/contact/settings")).body.commands_enabled).toBe(false);
  });

  test("only users can issue binding challenges; issuance stores a hash and never sends a message", async () => {
    const f = await setup();
    expect((await f.call("/api/pi/contact/binding", { method: "POST" })).status).toBe(400);
    writeContactSettings(f.db, { channel: "telegram", chat_id: "42" });
    expect((await f.call("/api/pi/contact/binding", { method: "POST", headers: MANAGED })).status).toBe(403);
    const result = await f.call("/api/pi/contact/binding", { method: "POST" });
    expect(result.status).toBe(200);
    expect(result.body.command).toMatch(/^绑定玄武 [a-f0-9]{32}$/);
    const token = result.body.command.split(" ")[1];
    const stored = f.db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(CONTACT_BINDING_KEY)!.value;
    expect(stored).not.toContain(token);
    expect(JSON.stringify(audits(f.db, "contact.binding_started"))).not.toContain(token);
    expect(f.db.sqlite.query<{ n: number }, []>("select count(*) n from sync_outbox").get()!.n).toBe(0);
  });

  test("a private incoming challenge binds the actual sender once and enables approval only there", async () => {
    const f = await setup();
    writeContactSettings(f.db, { channel: "telegram", chat_id: "42" });
    const challenge = beginContactBinding(f.db, ON_DUTY);
    const context = { ...f.context, now: () => ON_DUTY };
    const accepted = await handleContactCommand(context, { ...PRIVATE, text: challenge.command });
    expect(accepted).toMatchObject({ handled: true });
    expect(accepted.handled && accepted.reply).toContain("身份绑定成功");
    expect(readContactSettings(f.db).user_id).toBe("42");
    expect((await f.call("/api/pi/contact/settings")).body.commands_enabled).toBe(true);
    const replay = await handleContactCommand(context, { ...PRIVATE, text: challenge.command });
    expect(replay.handled && replay.reply).toContain("绑定未完成");
    expect(audits(f.db, "contact.identity_bound")).toHaveLength(1);
    expect(isContactSender(readContactSettings(f.db), { ...PRIVATE, senderIDs: ["43"] })).toBe(false);
  });

  test("non-target or untrusted chats silently consume command handling without consuming the challenge", async () => {
    const f = await setup();
    writeContactSettings(f.db, { channel: "telegram", chat_id: "42" });
    const challenge = beginContactBinding(f.db, ON_DUTY);
    const context = { ...f.context, now: () => ON_DUTY };
    for (const patch of [
      { chatID: "43", senderIDs: ["43"] }, { channel: "feishu", chatType: "p2p" }, { chatType: undefined },
      { chatType: "group" }, { senderIDs: [] }, { senderIDs: ["43"] }
    ]) {
      const result = await handleContactCommand(context, { ...PRIVATE, text: challenge.command, ...patch });
      expect(result).toEqual({ handled: true, reply: "" });
      expect(readContactSettings(f.db).user_id).toBe("");
    }
    expect((await handleContactCommand(context, { ...PRIVATE, text: challenge.command })).handled).toBe(true);
    expect(readContactSettings(f.db).user_id).toBe("42");
  });

  test("the target private chat gets generic invalid-token feedback; ordinary binding questions remain chat", async () => {
    const f = await setup();
    writeContactSettings(f.db, { channel: "telegram", chat_id: "42" });
    const challenge = beginContactBinding(f.db, ON_DUTY);
    const context = { ...f.context, now: () => ON_DUTY };
    for (const text of ["绑定玄武 " + "0".repeat(32), "  绑定玄武 " + "0".repeat(32) + "  "]) {
      const result = await handleContactCommand(context, { ...PRIVATE, text });
      expect(result.handled && result.reply).toContain("绑定未完成");
      expect(readContactSettings(f.db).user_id).toBe("");
    }
    for (const text of [
      "绑定玄武 是什么", "绑定玄武 怎么弄", "如何绑定玄武", "请解释绑定玄武的步骤", "绑定玄武的方法是什么？",
      "普通聊天", "绑定玄武", "绑定玄武 wrong-code", "绑定玄武 " + "a".repeat(31), "绑定玄武 " + "a".repeat(33)
    ]) {
      expect(isContactBindingCommand(text)).toBe(false);
      for (const patch of [{}, { chatType: "group" }, { chatID: "43", senderIDs: ["43"] }]) {
        const input = { ...PRIVATE, text, ...patch };
        expect(consumeContactBinding(f.db, input, ON_DUTY)).toBeNull();
        expect(await handleContactCommand(context, input)).toEqual({ handled: false });
      }
    }
    expect((await handleContactCommand(context, { ...PRIVATE, text: challenge.command })).handled).toBe(true);
    expect(readContactSettings(f.db).user_id).toBe("42");
  });

  test("expired, superseded and target-change challenges stay invalid", async () => {
    const f = await setup();
    writeContactSettings(f.db, { channel: "telegram", chat_id: "42" });
    const old = beginContactBinding(f.db, ON_DUTY);
    const next = beginContactBinding(f.db, ON_DUTY);
    for (const [command, now] of [[old.command, ON_DUTY], [next.command, new Date(ON_DUTY.getTime() + CONTACT_BINDING_TTL_MS)]] as const) {
      const result = await handleContactCommand({ ...f.context, now: () => now }, { ...PRIVATE, text: command });
      expect(result.handled && result.reply).toContain("绑定未完成");
    }
    const current = beginContactBinding(f.db, ON_DUTY);
    writeContactSettings(f.db, { chat_id: "43" });
    writeContactSettings(f.db, { chat_id: "42" });
    const stale = await handleContactCommand({ ...f.context, now: () => ON_DUTY }, { ...PRIVATE, text: current.command });
    expect(stale.handled && stale.reply).toContain("绑定未完成");
    expect(readContactSettings(f.db).user_id).toBe("");
  });

  test("Feishu uses authenticated p2p sender identity and never treats a group as an owner", async () => {
    const f = await setup();
    writeContactSettings(f.db, { channel: "feishu", chat_id: "oc_dm" });
    const challenge = beginContactBinding(f.db, ON_DUTY);
    const input = { channel: "feishu", chatID: "oc_dm", senderIDs: ["ou_owner", "user_owner"], text: challenge.command };
    const context = { ...f.context, now: () => ON_DUTY };
    expect(await handleContactCommand(context, { ...input, chatType: "group" })).toEqual({ handled: true, reply: "" });
    expect(readContactSettings(f.db).user_id).toBe("");
    await handleContactCommand(context, { ...input, chatType: "p2p" });
    expect(readContactSettings(f.db).user_id).toBe("ou_owner");
  });
});
