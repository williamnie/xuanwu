import { fileLine, filesOf } from "../attachments.ts";
import { stamp } from "../clock.ts";
import type { Row } from "../db.ts";
import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Turn } from "../turn.ts";
import { type Item, mailsOf, rounds } from "./projection.ts";

type From = Pick<Mail, "who" | "channel" | "sender">;
/** 外面的人来的信。主人自己的、程序的、活的结果都算家里的。 */
const outsider = ({ who }: Pick<Mail, "who">) => who === "other" || who === "ai";
/** 同一个入口、同一个对话、同一个账号才算同一个人。名字谁都能改，没有账号的就认不出是谁，不跟以前的并。 */
const keyOf = ({ who, channel, sender }: From) => sender ? JSON.stringify([who, channel, sender]) : undefined;
/** 这一回合在跟哪个外人打交道。家里的回合没有。 */
export const guest = (turn: Turn | undefined): Mail | undefined => turn?.mails[0] && outsider(turn.mails[0]) ? turn.mails[0] : undefined;

/** 主人让忘掉的，提到的那几句不再摆出来。 */
const forgotten = (core: Core) => { const gone = core.memory.gone().map(text => text.trim()).filter(Boolean); return (text: string) => gone.some(one => text.includes(one)); };
const without = (text: string, hidden: (line: string) => boolean) => text.split("\n").filter(line => !hidden(line)).join("\n");

/** 这一轮里模型真做过、说过什么。断线、被打断的空回话不算。 */
const worked = (round: Item[]) => round.some(({ message }) => message.role === "toolResult" || message.role === "assistant" && (message.stopReason !== "error" && message.stopReason !== "aborted" || message.content.some(part => part.type === "toolCall")));

/**
 * 这一回合看得到哪些原文。主人的回合看全部；外人的回合只看跟他自己的那几轮，别人的私聊、主人的话都不带。
 * from 是从哪一条起。库里已经没有的信、模型没看过就搁下或叫停的信、提到忘掉的事的旧轮次，谁都不再看。
 * 正在办的信照给，但只给它自己那几轮：断过再办时，中间插进来的别人的对话不能跟着带上。什么都没做就断了的那几遍不重复摆。
 */
export function visible(core: Core, all: Item[], from: string | undefined, turn: Turn | undefined): Item[] {
  const items = all.slice(from ? Math.max(0, all.findIndex(item => item.id === from)) : 0), ids = [...new Set(items.flatMap(mailsOf))];
  const mails = new Map(ids.length ? core.store.all<Mail>(`select id, who, name, channel, sender, read_at from inbox where id in (${ids.join(",")})`).map(mail => [mail.id, mail]) : []);
  const mine = guest(turn), key = mine && keyOf(mine), hidden = forgotten(core), now = new Set(turn?.mails.map(mail => mail.id));
  const every = rounds(items), last = new Map(every.flatMap((round, i) => mailsOf(round[0]).map(id => [id, i])));
  return every.filter((round, i) => {
    const list = mailsOf(round[0]), [id] = list, mail = id === undefined ? undefined : mails.get(id);
    if (list.length && list.every(one => last.get(one)! > i) && !worked(round)) return false;
    if (list.some(one => now.has(one))) return true;
    if (id !== undefined && !mail || mail && mail.read_at === null) return false;
    if (mine && (!key || !mail || keyOf(mail) !== key)) return false;
    return !hidden(JSON.stringify(round.map(item => "content" in item.message ? item.message.content : "")));
  }).flat();
}

const WHO: Record<string, string> = { owner: "主人", reply: "你", proactive: "你（主动说的）", reminder: "提醒", system: "程序" };
/** 说过的话，从旧到新。模型没看过的（在排队、装不下、没看就叫停了）不摘，这一回合正在办的另外给原文，也不摘。 */
export function said(core: Core, only: string, limit: number, turn?: Turn): Row[] {
  const now = turn?.mails.map(mail => mail.id).join() || "0";
  return core.store.all(`select * from conversation c where held=0 and ${only} and not (how='owner' and exists (select 1 from inbox i
    where i.who='owner' and i.received_at=c.at and i.channel=c.channel and i.body=c.text and (i.read_at is null or i.id in (${now})))) order by id desc limit ?`, limit).reverse();
}

/** 从库里摘的前情。外人的回合只摘他自己说过的，和确实回给他的。 */
export function pastOf(core: Core, turn: Turn | undefined): string {
  const mine = guest(turn), hidden = forgotten(core);
  if (!mine) {
    const rows = said(core, "1", 24, turn);
    return rows.length ? without(["【之前的对话】程序从记录里摘的，更早的可以用 look_history 翻", ...rows.map(row => {
      const text = [row.text.replace(/\n/g, " "), ...filesOf(row).map(fileLine)].filter(Boolean).join(" ");
      return `${stamp(row.at)} ${WHO[row.how]}：${text.length > 400 ? `${text.slice(0, 400)}…` : text}`;
    })].join("\n"), hidden) : "";
  }
  const { store } = core, now = turn!.mails.map(mail => mail.id).join();
  const only = "【之前的对话】程序从记录里摘的，只有跟这个人有关的。跟别人的、主人自己的，这一回合没有摆出来";
  if (!mine.sender) return only;
  const heard = store.all<Mail>(`select * from inbox where who=? and channel=? and sender=? and id not in (${now}) and state='done' order by id desc limit 12`, mine.who, mine.channel, mine.sender)
    .map(mail => ({ at: mail.said_at, line: `${mail.name}：${mail.body}` }));
  // 回过他什么：只认程序自己绑在他那几封信上、确实发成了的回复，只摆发给他的那句。主人怎么交代的不带。
  const sent = store.all<{ at: number; args: string }>(`select j.at, g.args from grants g join inbox i on i.id=json_extract(g.spec,'$.reply.mail') join journal j on j.action=g.id and j.kind='receipt' and j.status='done'
    where i.who=? and i.channel=? and i.sender=? order by j.id desc limit 6`, mine.who, mine.channel, mine.sender)
    .flatMap(row => { const { text } = JSON.parse(row.args) as { text?: unknown }; return typeof text === "string" ? [{ at: row.at, line: `你回过：${text}` }] : []; });
  const lines = [...heard, ...sent].sort((a, b) => a.at - b.at).map(row => `${stamp(row.at)} ${row.line.replace(/\s*\n\s*/g, " ").slice(0, 400)}`).filter(line => !hidden(line));
  return [only, ...lines].join("\n");
}
