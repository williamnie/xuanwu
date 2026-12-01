/** 主联系会话的文本审批身份绑定。口令仅显示给网页用户，不经模型或通知发送。 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import type { ContactCommandInput, ContactCommandOutcome } from "./contactCommand.ts";
import { cleanString } from "../../util/values.ts";
import { CONTACT_BINDING_KEY, ContactSettingsError, readContactSettings, writeContactSettings } from "./contactSettings.ts";
import { bt } from "../../i18n/text.ts";

export const CONTACT_BINDING_TTL_MS = 10 * 60_000;
const TOKEN = /^[a-f0-9]{32}$/;
const COMMAND = /^(?:绑定玄武|bind xuanwu)\s+([a-f0-9]{32})$/i;
const INVALID_REPLY = () => (bt("b.pi.contact.contactBinding.1"));

type BindingRecord = { channel: string; chat_id: string; digest: string; expires_at: string };

export function isContactBindingCommand(text: string): boolean {
  return COMMAND.test(cleanString(text));
}

export function beginContactBinding(db: RunnerDatabase, now = new Date()): { command: string; expires_at: string } {
  return db.transaction(() => {
    const settings = readContactSettings(db);
    if (!settings.channel || !settings.chat_id) throw new ContactSettingsError(bt("b.pi.contact.contactBinding.2"));
    const token = randomBytes(16).toString("hex");
    const expires_at = new Date(now.getTime() + CONTACT_BINDING_TTL_MS).toISOString();
    const record: BindingRecord = { channel: settings.channel, chat_id: settings.chat_id, digest: digest(token), expires_at };
    db.sqlite.run(
      "insert into app_preferences (key,value,updated_at) values (?,?,?) on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at",
      [CONTACT_BINDING_KEY, JSON.stringify(record), now.toISOString()]
    );
    return { command: bt("b.pi.contact.contactBinding.3", { token }), expires_at };
  }).immediate();
}

/** 来自已认证渠道入站的 senderIDs；不接受用户在网页填一个 ID 来开通审批。 */
export function consumeContactBinding(db: RunnerDatabase, input: ContactCommandInput, now = new Date()): ContactCommandOutcome | null {
  if (!isContactBindingCommand(input.text)) return null;
  const token = COMMAND.exec(cleanString(input.text))?.[1] ?? "";
  const failed: ContactCommandOutcome = { handled: true, reply: INVALID_REPLY() };
  // 错投到群或其他会话的口令既不能公开回复，也不能继续进入模型/合并中的对话。
  const ignored: ContactCommandOutcome = { handled: true, reply: "" };
  if (!isPrivateInput(input)) return ignored;
  return db.transaction(() => {
    const settings = readContactSettings(db);
    if (settings.channel !== input.channel || settings.chat_id !== cleanString(input.chatID)) return ignored;
    if (!TOKEN.test(token)) return failed;
    const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(CONTACT_BINDING_KEY);
    let binding: Partial<BindingRecord> = {};
    try { binding = JSON.parse(row?.value || "{}"); } catch { return failed; }
    if (!binding || typeof binding !== "object" || typeof binding.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(binding.digest) || !Number.isFinite(Date.parse(binding.expires_at ?? "")) ||
      Date.parse(binding.expires_at!) <= now.getTime() ||
      binding.channel !== settings.channel || binding.chat_id !== settings.chat_id ||
      !timingSafeEqual(Buffer.from(binding.digest, "hex"), Buffer.from(digest(token), "hex"))) return failed;
    const sender = input.senderIDs.map(cleanString).find(Boolean)!;
    writeContactSettings(db, { user_id: sender }, now);
    // 与身份写入同一事务：并发消费只有一次成功。
    db.sqlite.run("delete from app_preferences where key=?", [CONTACT_BINDING_KEY]);
    createPiActionEvent(db, {
      action_id: "contact_binding", actor: `contact:${input.channel}`, event_type: "contact.identity_bound",
      decision: "bind", reason: "private_chat_challenge_completed", payload_json: "{}"
    });
    return { handled: true, reply: bt("b.pi.contact.contactBinding.4") };
  }).immediate();
}

function isPrivateInput(input: ContactCommandInput): boolean {
  const senders = input.senderIDs.map(cleanString).filter(Boolean);
  if (senders.length === 0) return false;
  if (input.channel === "telegram") return input.chatType === "private" && senders.includes(cleanString(input.chatID));
  return input.channel === "feishu" && input.chatType === "p2p";
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
