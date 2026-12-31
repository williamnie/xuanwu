import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Brain } from "../model.ts";
import type { Turn } from "../turn.ts";

/** 换个对象、重新登录不算换模型。名字或者能装多少变了才算。 */
const nameOf = ({ model }: Brain) => `${model.provider}/${model.id}/${model.contextWindow}/${model.maxTokens}`;
const mark = (id: number) => `oversize:${id}:`;

/**
 * 装不下的信单独放着，收到的时间一个字不改，也不进看板复查的排期。
 * 是哪个模型装不下记在日志里，重启后还认得，不会自己反复试。
 * 办到一半才装不下的也算没看：再办时得从头看，这之前主人的话一直拦着要发出去的。
 */
export function hold(core: Core, ids: number[], brain: Brain): void {
  core.store.tx(() => {
    for (const id of ids) {
      if (!core.store.run("update inbox set state='oversize', read_at=null where id=? and state='taken'", id)) continue;
      core.journal.add("mark", { text: `${mark(id)}${nameOf(brain)}` });
    }
  });
}

/**
 * 这一回合没办完就断在装不下：正在数的按住，存进库里。放回去重试、换模型、停止、重启都不会放开，只有主人的回合里明确放行才行。
 * 主人的话可能是冲着任何一件说的，全按住；别人的信只按住这一回合交上去的。
 */
export function fence(core: Core, turn: Turn): void {
  if (turn.from === "owner") core.gate.ownerSpoke();
  else core.store.run("update grants set held=1, updated_at=? where state='counting' and json_extract(cause,'$.turn')=?", core.clock.now(), turn.id);
}
/** 这一回合里已经动手、按不住的，写给主人看。 */
export const begun = (core: Core, turn: Turn): string[] => core.store.all<{ action: string; args: string }>(
  "select action, args from grants where kind in ('once','later') and state in ('started','done','unclear') and json_extract(cause,'$.turn')=? order by id", turn.id).map(row => core.gate.preview(row, core.t));

export const heldMails = (core: Core): Mail[] => core.store.all<Mail>("select * from inbox where state='oversize' order by id");

/**
 * 主人说那几条超长的不用看了。只划掉主人自己的话，别人的信、活和动作的结果照留。
 * 没看过的话不再拦着，所以先把正在数的按住：不看了不等于同意发。返回划掉几条。
 */
export function discard(core: Core): number {
  const ids = heldMails(core).filter(mail => mail.who === "owner").map(mail => mail.id);
  if (ids.length) core.store.tx(() => {
    core.gate.ownerSpoke();
    core.inbox.done(ids);
    for (const id of ids) core.journal.add("mark", { text: `discard:${id}` });
  });
  return ids.length;
}

/** 真换了模型，或者主人点了重试，才放回去。期间叫停了的不再办。返回放回去几封。 */
export function release(core: Core, brain: Brain, retry = false): number {
  const { store, inbox } = core;
  let back = 0;
  for (const mail of heldMails(core)) {
    const last = store.get<{ id: number; text: string }>("select id, text from journal where kind='mark' and substr(text,1,?)=? order by id desc limit 1", mark(mail.id).length, mark(mail.id));
    const stopped = (mail.who === "owner" || mail.who === "self") && !!store.get("select 1 from journal where kind='stop' and id>? and text like '全停：%'", last?.id ?? 0)
      || mail.who === "self" && !!mail.todo && !store.get("select 1 from todos where id=? and state='open'", mail.todo);
    if (stopped) inbox.done([mail.id]);
    else if (retry || last?.text !== `${mark(mail.id)}${nameOf(brain)}`) { inbox.putBack([mail.id]); back++; }
  }
  return back;
}
