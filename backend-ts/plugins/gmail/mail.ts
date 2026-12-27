import { attached, type GmailMessage, header, type MapResult, mapMessage, parseAddressList, type Part } from "./map.ts";

/** 只在插件内保留 MIME 部件。给玄武的编号按深度优先顺序排，从 1 开始。 */
export function files(message: GmailMessage): Part[] {
  function visit(part: Part): Part[] {
    return attached(part) ? [part] : (part.parts ?? []).flatMap(visit);
  }
  return message.payload ? visit(message.payload) : [];
}

export interface Details {
  account: string; to: string[]; cc: string[]; more: string[]; copies: string[];
  files: { name: string; size: number }[];
  quiet: boolean;
  subject?: string;
}

/** 原信和回复全部分开算，不能把抄送的人放进收件人，也不拿 Bcc。 */
export function mailEvent(message: GmailMessage, selves: string[]): MapResult {
  const result = mapMessage(message, selves);
  if (result.kind !== "event") return result;
  const { line } = result;
  const list = (name: string) => parseAddressList(header(message, name)).map(item => item.address);
  const to = list("To"), cc = list("Cc");
  const seen = new Set([...selves, line.reply_target?.to]);
  const other = (address: string) => {
    if (seen.has(address)) return false;
    seen.add(address);
    return true;
  };
  const labels = message.labelIds ?? [];
  line.hints.mail = {
    account: selves[0], to, cc, more: to.filter(other), copies: cc.filter(other), subject: header(message, "Subject").trim(),
    files: files(message).map(part => ({ name: part.filename || "附件", size: part.body?.size ?? Buffer.byteLength(part.body?.data ?? "", "base64url") })),
    quiet: labels.some(label => ["CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_SOCIAL", "CATEGORY_FORUMS"].includes(label))
      || !!header(message, "List-Unsubscribe") || /^(bulk|list|junk)$/i.test(header(message, "Precedence"))
      || /^(no[-_.]?reply|notifications?|mailer-daemon)@/i.test(line.sender.key)
      || /^auto-(generated|replied)/i.test(header(message, "Auto-Submitted")),
  } satisfies Details;
  return result;
}
