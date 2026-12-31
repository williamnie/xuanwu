import { takeOverDraft } from "./matters/lifecycle.ts";
import { reconcileDrafts } from "./matters/delivery.ts";
import type { Core } from "./core.ts";
import { subjectVersion } from "./subjects.ts";
import { Refused } from "./turn.ts";

type Disposition = "open" | "folded" | "handled";

export function unknownActions(core: Core) {
  return core.store.all(`select g.id,g.action,g.created_at,g.print,g.kind,d.rev,d.disposition,c.asked,
    (select name from inbox where id=json_extract(g.spec,'$.reply.mail') and who='other') original_name,
    json_extract(g.args,'$.chat') chat,json_extract(g.args,'$.to') recipient
    from grants g left join unknown_dispositions d on g.id=d.action_id left join unknown_checks c on c.action_id=g.id
    where g.state='unclear' and g.kind in ('once','later') order by g.id desc`).map(row => {
    const ref = "A" + row.id, subjectKey = "action:" + ref;
    const version = subjectVersion([subjectKey, row.action, row.kind, row.print, row.created_at, row.rev ?? 0]);
    const en = core.language === "en", send = core.actions.get(row.action)?.level === "send";
    const to = [row.original_name, row.chat, row.recipient].find(x => typeof x === "string" && x.trim());
    const target = to?.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 40);
    const status = send
      ? en ? `Checking delivery${target ? " to " + target : ""}` : `${target ? "发给" + target + "的消息" : "消息发送"}待核实`
      : en ? "Checking action result" : "操作结果待核实";
    const title = row.asked && row.disposition === "open" ? status + (en
      ? ". Still no receipt after repeated checks. Did you handle it? We will keep checking without retrying."
      : "。多次核对仍无回执，重复操作可能做两次。你已处理了吗？收起后我会继续查。") : status;
    return { subjectKey, version, ref, title, at: row.created_at,
      disposition: (row.disposition ?? "open") as Disposition };
  });
}

// 只改显示和接手记录。原始动作仍由 Gate 接收迟到回执，不触发发送或批准。
export function ackUnknown(core: Core, key: string, version: string, reason: Disposition) {
  const row = unknownActions(core).find(one => one.subjectKey === key);
  if (!row || row.version !== version) throw new Refused("核对进度已经变化，请刷新后再看。");
  return core.store.tx(() => {
    takeOverDraft(core,Number(row.ref.slice(1)),reason === "handled");
    core.store.run(`insert into unknown_dispositions(action_id,rev,disposition,at) values(?,1,?,?)
    on conflict(action_id) do update set rev=rev+1, disposition=excluded.disposition, at=excluded.at`,
    Number(row.ref.slice(1)), reason, core.clock.now());
    return unknownActions(core).find(one => one.subjectKey === key);
  });
}

/** 不触发新动作。即使列表收起、已人工接手或进程重启，也只向原插件查原编号。 */
export function nextUnknownCheck(core: Core) {
  if (core.dead) return;
  return core.store.get<{ due: number | null }>("select min(due) due from (" + candidates + ")")?.due ?? undefined;
}

export function checkUnknown(core: Core) {
  if (core.dead) return;
  const now = core.clock.now();
  const rows = core.store.all<Check>("select * from (" + candidates + ") where due<=? order by due,id limit 8", now);
  for (const row of rows) {
    const delay = retry[Math.min(row.attempts,retry.length-1)];
    const claimed = core.store.run(`insert into unknown_checks(action_id,attempts,due) values(?,1,?)
      on conflict(action_id) do update set attempts=attempts+1,due=excluded.due where due<=?`, row.id,now+delay,now);
    if (!claimed) continue;
    const task = reconcile(core,row).finally(() => core.gate.inflight.delete(task));
    core.gate.inflight.add(task);
  }
}

type Check = { id: number; print: string; action: string; kind: string; created_at: number; attempts: number };
const retry = [300000,1800000,7200000,21600000,86400000];
const candidates = `select g.id,g.action,g.kind,g.print,g.created_at,coalesce(c.attempts,0) attempts,
  coalesce(c.due,g.updated_at+60000) due from grants g left join unknown_checks c on c.action_id=g.id
  where g.kind in ('once','later') and g.state='unclear'
    and g.action not in ('job_code','delivery_effect')
    and exists (select 1 from journal j where j.action=g.id and j.kind='start')`;

async function reconcile(core: Core, row: Check) {
  const { id } = row;
  const action = core.actions.get(row.action);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: "unknown" | "done" | "not_done" = "unknown";
  try {
    if (action?.check) result = await Promise.race([
      action.check("A" + id),
      new Promise<"unknown">(resolve => { timer = setTimeout(() => resolve("unknown"), 15000); }),
    ]);
  } catch {
    // 网络失败不能当成没发出。保留原动作及其核对时间。
  } finally { clearTimeout(timer); }
  if (core.dead || core.actions.get(row.action) !== action) return;
  const db = core.store, now = core.clock.now();
  const changed = db.tx(() => {
    const current = db.get(`select 1 from grants where id=? and state='unclear' and kind=? and action=?
      and print=? and created_at=?`,id,row.kind,row.action,row.print,row.created_at);
    if (!current) return false;
    const known = core.journal.outcome(id);
    if (known === "done" || known === "failed") result = known === "done" ? "done" : "not_done";
    else if (result === "done" || result === "not_done")
      core.journal.receipt(id,undefined,{ ok:result === "done",text:result === "done" ? "已查到原动作的成功回执" : "已核实原动作没有做成" });
    if (result === "done" || result === "not_done") {
      db.run("update grants set state=?,updated_at=? where id=? and state='unclear'",result === "done" ? "done" : "failed",now,id);
      return true;
    }
    // 查不到时沿用原核对项，只向仍无人接手的主人展示一次选择。再次收起后不反复弹回。
    if (row.attempts + 1 < 3 || !db.run("update unknown_checks set asked=1 where action_id=? and asked=0",id)) return false;
    return !!db.run(`insert into unknown_dispositions(action_id,rev,disposition,at) values(?,1,'open',?)
      on conflict(action_id) do update set rev=rev+1,disposition='open',at=excluded.at where disposition!='handled'`,id,now);
  });
  if (changed && !core.dead) {
    reconcileDrafts(core);
    core.changed();
  }
}
