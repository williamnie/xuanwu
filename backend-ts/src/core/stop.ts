export { businessHeld, businessPause, businessResume, businessStatus } from "./collaboration/commands.ts";
import type { Core } from "./core.ts";
import { Refused, type parseRef, type Turn } from "./turn.ts";

type Ref = NonNullable<ReturnType<typeof parseRef>>;

/** 停止：先关上关口，再停闹钟和授权，最后结束活，照实说停到了哪。按钮和 agent 走的是同一条路。 */
export async function stopOne(core: Core, ref: Ref, why: string, turn?: Turn): Promise<string> {
  const { t, store, gate, clock, alarms, jobs } = core;
  if (ref.kind === "A") {
    const effect = core.effects?.stopAction(ref.id);
    return effect ? (await effect).text : gate.cancel(ref.id, why);
  }
  if (ref.kind === "J") return jobs.stop(ref.id);
  if (ref.kind === "G") return gate.setGrant(ref.id, "paused", turn);
  if (ref.kind === "R") {
    if (!core.todos.cancelAlarm(ref.id)) throw new Refused(`没有还在等的 R${ref.id}`);
    return t("R{0} 取消了，不会再响", ref.id);
  }
  const todo = store.get("select * from todos where id=?", ref.id);
  if (!todo) throw new Refused(`没有 T${ref.id}`);
  if (todo.state === "done") return t("T{0} 已经办完了，没有要停的", ref.id);
  const lines = [t("T{0} {1} 停了", ref.id, todo.title), ...core.halt(ref.id)];
  store.tx(() => {
    core.todos.stop(ref.id);
    core.watches.discard(ref.id);
    for (const row of [...gate.open(), ...agreed(core)].filter(row => row.todo === ref.id)) lines.push(gate.cancel(row.id, why));
    alarms.voidForTodo(ref.id);
    // 还没看的闹钟和巡视也不用看了；动作和活的结果照看。
    store.run("update inbox set state='done', done_at=? where todo=? and who='self' and state='new'", clock.now(), ref.id);
    core.journal.add("stop", { text: `T${ref.id}：${why}` });
  });
  core.sessionTasks?.stop(ref.id);
  core.watches.stop(ref.id);
  const managed = stopManaged(core, ref.id);
  lines.push(...await managed.results);
  for (const job of store.all("select id from jobs where state='running' and todo=?", ref.id)) if (!managed.ids.has(job.id)) lines.push(await jobs.stop(job.id));
  return lines.join(core.language === "en" ? "; " : "；");
}

/** 点晚了的同意：要么还能凭它做一次，要么叫它再交一次的信还没看。 */
const agreed = ({ store, clock }: Core) => store.all<{ id: number; todo: number | null }>(`select id, todo from grants g where kind in ('once','later') and state='agreed'
  and (latest_at>? or exists (select 1 from inbox where who='result' and state='new' and name='动作 A'||g.id)) order by id`, clock.now());

function stopManaged(core: Core, todo?: number) {
  const ids = new Set([...(core.changes?.stoppable(todo) ?? []), ...(core.effects?.stoppable(todo) ?? []),
    ...(core.delivery?.stoppable(todo) ?? [])]);
  return { ids, results: Promise.all([...ids].map(id => core.jobs.stop(id))) };
}

/** 全停。长期授权只是暂停，主人说继续才恢复；写好文字的提醒照响，主人自己的待办也不动。turn 是主人在哪一回合里说的，那之后又说的话照看。 */
export async function stopAll(core: Core, why: string, turn?: Turn): Promise<string> {
  const { t, store, gate, clock, jobs, journal } = core;
  const lines: string[] = core.halt();
  store.tx(() => {
    for (const row of [...gate.open(), ...agreed(core)]) lines.push(gate.cancel(row.id, why));
    for (const row of gate.grants()) if (row.kind === "standing") {
      if (row.state === "card") gate.decline(row.id);
      else if (row.state === "on") lines.push(gate.setGrant(row.id, "paused", undefined));
    }
    const alarms = store.run("update alarms set state='paused' where state='set' and say is null and coalesce(purpose,'')<>'remind'");
    if (alarms) lines.push(t("{0} 个闹钟暂停了，写好文字的提醒照响", alarms));
    const todos = store.all("select id, title from todos where state='open' and who='agent'");
    for (const row of todos) lines.push(t("T{0} {1} 停了", row.id, row.title));
    core.todos.stop();
    core.watches.discard();
    store.run("update inbox set state='done', done_at=? where who='self' and state in ('new','scheduled','oversize')", clock.now());
    const before = turn?.mails.length ? Math.min(...turn.mails.map(mail => mail.id)) : Number.MAX_SAFE_INTEGER;
    const unread = store.run("update inbox set state='done', done_at=? where who='owner' and state in ('new','oversize') and id<?", clock.now(), before);
    if (unread) lines.push(t("你有 {0} 句话我还没看，也不办了", unread));
    journal.add("stop", { text: `全停：${why}` });
  });
  core.sessionTasks?.stop();
  core.watches.stop();
  const managed = stopManaged(core);
  lines.push(...await managed.results);
  for (const job of store.all("select id from jobs where state='running'")) if (!managed.ids.has(job.id)) lines.push(await jobs.stop(job.id));
  return t("全停了。{0}", lines.length ? lines.join(core.language === "en" ? "; " : "；") : t("本来也没有在办的事"));
}
