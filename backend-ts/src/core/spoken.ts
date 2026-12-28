import type { Core } from "./core.ts";
import type { Cause, Pending } from "./gateRows.ts";
import type { Row } from "./db.ts";

/**
 * 玄武找主人时，摆在按钮上面的是它自己说的那句话。这里只管把话和按钮认成一条：
 * 要点头的动作认同一回合里说的，让主人挑的认一字不差的那句。
 */
const causeOf = (row: Pending) => JSON.parse(row.cause) as Cause;
/** 主人自己的回合、子 agent 和网页上亲手做的，不用它另外说。 */
const needsWords = (row: Pending) => { const cause = causeOf(row); return row.kind === "once" && cause.from !== "owner" && !cause.hand && !cause.job; };

/** 它为这个动作跟主人说的话。还没说就是空的。 */
export function saidFor(core: Core, row: Pending): string | undefined {
  if (!needsWords(row)) return undefined;
  return core.store.get<{ text: string }>("select text from conversation where turn=? and how='proactive' and held=0 order by id desc limit 1", causeOf(row).turn)?.text;
}
/** 刚交上来、这一回合还没跟主人说是什么事的，先不摆出来。回合完了还没说，也不能一直藏着。 */
export const unsaid = (core: Core, row: Pending): boolean =>
  row.state === "card" && core.loop.current?.id === causeOf(row).turn && needsWords(row) && !saidFor(core, row);

/** 起因要不要写在下面：别人的原话留着，主人好核对是谁提的；活和动作带回来的是玄武写的交代，不摆。 */
export function causeLine(core: Core, row: Pending): { name: string; words: string } | undefined {
  const { from, name, words } = causeOf(row);
  return from === "owner" || from === "result" ? undefined : { name, words };
}

/** 问主人的那句是它当面说过的，不是待办里记的半截话。 */
export const spokenQuestion = (core: Core, text: string | null): boolean =>
  !!text && !!core.store.get("select 1 from conversation where how='proactive' and held=0 and text=?", text);

/** 正摆在按钮上面的几句。对话里先不重复，点完了再回去。 */
export function onButtons(core: Core, hidden: Set<string>): Set<string> {
  const said = core.gate.open().filter(row => row.state === "card" && !hidden.has(`A${row.id}`)).map(row => saidFor(core, row));
  const asked = core.store.all<Row>("select next_text from todos where state='open' and next_kind='ask_owner'").map(row => row.next_text as string | null);
  return new Set([...said, ...asked].filter((text): text is string => !!text));
}
