import type { Turn } from "./turn.ts";

// 这里只收整句明确的结单原话。数字、动词以外有其他指示时，仍让主脑按普通对话理解。
const refs = /(?:issue#|[i#])?[1-9]\d*(?:[,，、和及与](?:issue#|[i#])?[1-9]\d*)*/i;
const intro = /^(?:请|麻烦)?(?:帮我)?(?:把|将)?(?:看板)?(?:任务|工单|issue)?$/i;
const mark = /^(?:请|麻烦)?(?:帮我)?(?:都|全部|统一)?(?:直接)?(?:(?:[把将]?状态)?(?:改成|改为|标记为|标为|标成|设为|设置为|挪到|算)(?:已)?完成(?:态|状态)?|结单)吧?$/;
/** 不带 # 的数字更像在回答玄武列的清单，要明说改看板状态才算。 */
const board = /改成|改为|标记为|标为|标成|设为|设置为|结单/;
const named = (before: string, first: string) => /^\D/.test(first) || /(?:任务|工单|issue)$/i.test(before);
const done = /^(?:都|全部|均)?(?:是我|我)?(?:都|全部|均)?(?:已经|已)?(?:自己|手动|亲自|自行)?(?:处理完成|处理完|处理好|做完|办完|完成|搞定)了?$/;
const finished = (text: string) => done.test(text) && (text.includes("已") || text.endsWith("了"));

export function ownerCompletion(turn: Turn): number[] | undefined {
  if (turn.from !== "owner" || turn.job || turn.hand || turn.void || turn.drop || turn.mails.length !== 1) return;
  const [mail] = turn.mails;
  if (mail.who !== "owner" || mail.note || mail.todo != null || mail.files !== "[]") return;
  const words = mail.body.trim();
  if (words.length > 4000 || /[\r\n]|\d\s+\d/.test(words)) return;
  const text = words.replace(/[ \t　]+/g, "").replace(/[。.!！]$/, "");
  const match = refs.exec(text);
  if (!match) return;
  const before = text.slice(0, match.index), after = text.slice(match.index + match[0].length);
  if (after) {
    if (!intro.test(before)) return;
    const [first, second, extra] = after.replace(/^[,，]/, "").split(/[,，。]/);
    if (extra !== undefined || second !== undefined && !mark.test(second)) return;
    if (!named(before, match[0]) && !board.test(after)) return;
    // “请把 #43 做完了”是让人干活，和“请把 #43 标为完成”不同。
    if (second !== undefined || !mark.test(first)) {
      if (/请|麻烦|帮我|把|将/.test(before) || !finished(first)) return;
    }
  } else {
    // “我完成了 3”可能是数量，倒装句必须写明任务或编号前缀。
    const statement = before.replace(/(?:任务|工单|issue)$/i, "");
    if (statement === before && /^\d/.test(match[0])) return;
    if (!statement.startsWith("我") || !finished(statement)) return;
  }
  const ids = match[0].match(/\d+/g)!.map(Number);
  if (ids.length > 200 || !ids.every(Number.isSafeInteger)) return;
  return [...new Set(ids)];
}
