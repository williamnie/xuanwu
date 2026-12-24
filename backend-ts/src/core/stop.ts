import type { Core } from "./core.ts";
import { Refused, type parseRef } from "./turn.ts";

/** 停止：先关上关口，再停闹钟，照实说停到了哪。按钮和 agent 走的是同一条路。 */
export function stopOne(core: Core, ref: NonNullable<ReturnType<typeof parseRef>>, why: string): string {
  const { store, gate, clock, alarms } = core;
  if (ref.kind === "A") return gate.cancel(ref.id, why);
  if (ref.kind === "R") {
    if (!store.run("update alarms set state='void' where id=? and state in ('set','paused')", ref.id)) throw new Refused(`没有还在等的 R${ref.id}`);
    return `R${ref.id} 取消了，不会再响`;
  }
  if (ref.kind === "T") {
    const todo = store.get("select * from todos where id=?", ref.id);
    if (!todo) throw new Refused(`没有 T${ref.id}`);
    if (todo.state !== "open") return `T${ref.id} 本来就没在办`;
    const lines = [`T${ref.id} ${todo.title} 停了`];
    store.run("update todos set state='stopped', updated_at=? where id=?", clock.now(), ref.id);
    for (const row of gate.open().filter(row => row.todo === ref.id)) lines.push(gate.cancel(row.id, why));
    alarms.voidForTodo(ref.id);
    return lines.join("；");
  }
  throw new Refused("这一类还停不了");
}
