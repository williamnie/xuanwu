import { stamp } from "../clock.ts";
import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Turn } from "../turn.ts";
import { recap } from "../view.ts";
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

/**
 * 这一回合看得到哪些原文。主人的回合看全部；外人的回合只看跟他自己的那几轮，别人的私聊、主人的话都不带。
 * from 是从哪一条起。库里已经没有的信、提到忘掉的事的旧轮次，谁都不再看。正在办的这一回合不动。
 */
export function visible(core: Core, all: Item[], from: string | undefined, turn: Turn | undefined): Item[] {
  const items = all.slice(from ? Math.max(0, all.findIndex(item => item.id === from)) : 0), ids = [...new Set(items.flatMap(mailsOf))];
  const mails = new Map(ids.length ? core.store.all<Mail>(`select id, who, name, channel, sender from inbox where id in (${ids.join(",")})`).map(mail => [mail.id, mail]) : []);
  const mine = guest(turn), key = mine && keyOf(mine), hidden = forgotten(core), now = new Set(turn?.mails.map(mail => mail.id));
  let current = false;
  return rounds(items).filter(round => {
    const [id] = mailsOf(round[0]), mail = id === undefined ? undefined : mails.get(id);
    if (current || id !== undefined && now.has(id)) return current = true;
    if (id !== undefined && !mail) return false;
    if (mine && (!key || !mail || keyOf(mail) !== key)) return false;
    return !hidden(JSON.stringify(round.map(item => "content" in item.message ? item.message.content : "")));
  }).flat();
}

/** 从库里摘的前情。外人的回合只摘他自己说过的，和确实回给他的。 */
export function pastOf(core: Core, turn: Turn | undefined): string {
  const mine = guest(turn), hidden = forgotten(core);
  if (!mine) return without(recap(core), hidden);
  const { store } = core, now = turn!.mails.map(mail => mail.id).join();
  const only = "【之前的对话】程序从记录里摘的，只有跟这个人有关的。跟别人的、主人自己的，这一回合没有摆出来";
  if (!mine.sender) return only;
  const said = store.all<Mail>(`select * from inbox where who=? and channel=? and sender=? and id not in (${now}) and state='done' order by id desc limit 12`, mine.who, mine.channel, mine.sender)
    .map(mail => ({ at: mail.said_at, line: `${mail.name}：${mail.body}` }));
  // 回过他什么：只认程序自己绑在他那几封信上、确实发成了的回复，只摆发给他的那句。主人怎么交代的不带。
  const sent = store.all<{ at: number; args: string }>(`select j.at, g.args from grants g join inbox i on i.id=json_extract(g.spec,'$.reply.mail') join journal j on j.action=g.id and j.kind='receipt' and j.status='done'
    where i.who=? and i.channel=? and i.sender=? order by j.id desc limit 6`, mine.who, mine.channel, mine.sender)
    .flatMap(row => { const { text } = JSON.parse(row.args) as { text?: unknown }; return typeof text === "string" ? [{ at: row.at, line: `你回过：${text}` }] : []; });
  const lines = [...said, ...sent].sort((a, b) => a.at - b.at).map(row => `${stamp(row.at)} ${row.line.replace(/\s*\n\s*/g, " ").slice(0, 400)}`).filter(line => !hidden(line));
  return [only, ...lines].join("\n");
}
