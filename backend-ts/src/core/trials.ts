import type { Core } from "./core.ts";
import { DAY } from "./clock.ts";
import type { Cause, Pending } from "./gateRows.ts";
import { brief, clean } from "./packages/daily/privacy.ts";

/** 玄武写好了没发、主人自己回了的一次。 */
export interface Trial { at: number; who: string; asked: string; draft: string; real: string }
const MAX = 300;

/** 玄武写的回话和主人自己发的，对成一对一对。从卡和聊天记录现算，不另外存，也不问模型。 */
export function trials({ store, packages }: Pick<Core, "store" | "packages">, from: number, to: number): Trial[] {
  const actions = new Map(packages.flatMap(pack => pack.actions).filter(action => action.answered).map(action => [action.name, action]));
  const found = new Map<string, Trial>();
  if (!actions.size) return [];
  // 发出去了的、说不准发没发的不比。同一句回话前面改过几稿，后面的盖掉前面的。
  for (const row of store.all<Pending>("select * from grants where kind='once' and state not in ('done','started','unclear') and created_at>=? and created_at<? order by id", from - 4 * DAY, to)) {
    const action = actions.get(row.action), { mark } = JSON.parse(row.spec) as { mark?: number }, cause = JSON.parse(row.cause) as Cause;
    if (!action || mark === undefined || cause.from !== "other") continue;
    const args = JSON.parse(row.args) as Record<string, unknown>, reply = action.answered!(args, mark);
    if (!reply || reply.at < from || reply.at >= to) continue;
    const short = (text: string) => brief(clean(text), MAX);
    found.set(`${row.action} ${reply.key}`, { at: reply.at, who: cause.name, asked: short(cause.words), draft: short(action.words?.(args) ?? ""), real: reply.text.split("\n").map(short).join("\n") });
  }
  return [...found.values()].sort((a, b) => a.at - b.at);
}
