/**
 * TD-6 3.4：联系我渠道里的文本指令。解析沿用朱雀 `parseCommand` 的正则，整条消息必须完全匹配，
 * 否则当普通对话交给 Pi。指令只在联系我会话里、只对已认证的用户本人生效（执行见 http/pi/piContactCommands.ts）。
 */

/** `handled`：「已处理 12」——你自己办完了，关掉这件，不算驳回。 */
export type ContactCommand = { approve: boolean; shortNo: number; always: boolean; handled?: true };

// 中英文指令都认：界面语言是英文时，提示里写的是 approve / reject / done / always。
const COMMAND = /^\s*(批准|同意|通过|可以|ok|approve|approved|yes|驳回|拒绝|不行|不要|reject|deny|no)\s*#?(\d+)\s*(以后(同类)?(都)?自动|always|auto)?\s*$/i;
const REJECT_WORDS = ["驳回", "拒绝", "不行", "不要", "reject", "deny", "no"];
const HANDLED = /^\s*(已处理|处理了|做完了|已完成|搞定了?|done|handled)\s*#?(\d+)\s*$/i;

/** 「批准 12」「同意 #12 以后自动」「驳回 12」「ok 12」「已处理 12」。认不出返回 null。 */
export function parseContactCommand(text: string): ContactCommand | null {
  const handled = HANDLED.exec(text);
  if (handled !== null) {
    const shortNo = Number(handled[2]);
    return Number.isSafeInteger(shortNo) && shortNo > 0 ? { approve: false, shortNo, always: false, handled: true } : null;
  }
  const match = COMMAND.exec(text);
  if (match === null) return null;
  const shortNo = Number(match[2]);
  if (!Number.isSafeInteger(shortNo) || shortNo <= 0) return null;
  const approve = !REJECT_WORDS.includes(match[1]!.toLowerCase());
  // 「驳回 12 以后自动」没有意义：不认作指令，交给 Pi。
  if (!approve && match[3] !== undefined) return null;
  return { approve, shortNo, always: match[3] !== undefined };
}

export type ContactCommandInput = {
  channel: string;
  chatID: string;
  /** 可信渠道入站的会话类型，身份绑定必须是 p2p / private。 */
  chatType?: string;
  /** 发送者在该渠道的身份（飞书可同时给 open_id 与 user_id） */
  senderIDs: string[];
  text: string;
};

export type ContactCommandOutcome = { handled: false } | { handled: true; reply: string };

/** 渠道桥在把消息交给 Pi 之前调用；handled=false 时照常交给 Pi。 */
export type ContactCommandHandler = (input: ContactCommandInput) => Promise<ContactCommandOutcome>;
