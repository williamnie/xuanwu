import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Brain } from "../model.ts";

/** 换个对象、重新登录不算换模型。名字或者能装多少变了才算。 */
const nameOf = ({ model }: Brain) => `${model.provider}/${model.id}/${model.contextWindow}/${model.maxTokens}`;
const mark = (id: number) => `oversize:${id}:`;

/**
 * 装不下的信单独放着，收到的时间一个字不改，也不进看板复查的排期。
 * 是哪个模型装不下记在日志里，重启后还认得，不会自己反复试。
 */
export function hold(core: Core, ids: number[], brain: Brain): void {
  core.store.tx(() => {
    for (const id of ids) {
      if (!core.store.run("update inbox set state='oversize' where id=? and state='taken'", id)) continue;
      core.journal.add("mark", { text: `${mark(id)}${nameOf(brain)}` });
    }
  });
}

export const heldMails = (core: Core): Mail[] => core.store.all<Mail>("select * from inbox where state='oversize' order by id");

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
