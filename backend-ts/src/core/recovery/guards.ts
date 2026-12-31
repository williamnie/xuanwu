import type { Store } from "../db.ts";
import type { Pending } from "../gateRows.ts";
import type { GateDeps } from "../gate.ts";

function paused(db: Store, job: unknown) {
  if (typeof job !== "string" || !/^J[1-9]\d*$/.test(job)) return false;
  const record = db.get("select status from journal where kind='mark' and text=? order by id desc limit 1", "business-hold:" + job);
  return record && record.status !== "released";
}

function stopped(db: Store, todo: number | null) {
  return todo != null && db.get("select state from todos where id=?", todo)?.state === "stopped";
}

// 插件可能尚未升级或被关闭。受管尝试只能让原交付通道对账，不能改从普通 worker.resume 重放。
export function keepJob(db: Store, id: number, todo: number | null) {
  const ref = "J" + id;
  if (stopped(db, todo) || paused(db, ref)) return true;
  const has = (name: string) => db.get("select 1 from sqlite_master where type='table' and name=?", name);
  return !!(has("delivery_attempts") && db.get("select 1 from delivery_attempts where job_ref=?", ref) ||
    has("delivery_effects") && db.get("select 1 from delivery_effects where json_extract(plan_json,'$.nodeJobRef')=?", ref));
}

/** 已经开始的只认原动作回执。尚未开工的先核对暂停与撤销，再由 Gate 决定倒计时和过期。 */
export function recoverGrants(deps: GateDeps, lost: (id: number) => void) {
  const { store, journal, clock } = deps;
  store.tx(() => {
    for (const row of store.all<Pending>("select * from grants where state in ('started','unclear')")) {
      const state = journal.outcome(row.id);
      if (state === "done" || state === "failed")
        store.run("update grants set state=?,updated_at=? where id=? and state in ('started','unclear')", state, clock.now(), row.id);
      else if (row.state === "started") lost(row.id);
    }
    for (const row of store.all<Pending>("select * from grants where kind in ('once','later') and state in ('card','waiting','counting','agreed')")) {
      if (row.asked === null && row.latest_at !== null && row.latest_at <= clock.now() && ["counting","waiting"].includes(row.state)) {
        store.run("update grants set state='late',updated_at=? where id=?", clock.now(), row.id);
        continue;
      }
      const job = JSON.parse(row.cause)?.job;
      const prior = row.action === "job_code" || row.action === "job_code_look" ? JSON.parse(row.args)?.continue : undefined;
      if (!stopped(store, row.todo) && !paused(store, job) && !paused(store, prior)) continue;
      store.run("update grants set state='void',note='原任务已暂停或停止，旧动作不再执行', updated_at=? where id=?", clock.now(), row.id);
      if (row.state === "agreed") store.run("update inbox set state='done',done_at=? where who='result' and state='new' and name=?",
        clock.now(), "动作 A" + row.id);
    }
  });
}
