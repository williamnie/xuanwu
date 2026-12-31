import type { Core } from "./core.ts";
import { subjectVersion } from "./subjects.ts";
import { Refused } from "./turn.ts";

type Disposition = "open" | "folded" | "handled";

export function unknownActions(core: Core) {
  return core.store.all(`select g.id,g.action,g.created_at,g.print,g.kind,d.rev,d.disposition,
    (select name from inbox where id=json_extract(g.spec,'$.reply.mail') and who='other') original_name,
    json_extract(g.args,'$.chat') chat,json_extract(g.args,'$.to') recipient
    from grants g left join unknown_dispositions d on g.id=d.action_id
    where g.state='unclear' and g.kind in ('once','later') order by g.id desc`).map(row => {
    const ref = "A" + row.id, subjectKey = "action:" + ref;
    const version = subjectVersion([subjectKey, row.action, row.kind, row.print, row.created_at, row.rev ?? 0]);
    const en = core.language === "en", send = core.actions.get(row.action)?.level === "send";
    const to = [row.original_name, row.chat, row.recipient].find(x => typeof x === "string" && x.trim());
    const target = to?.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 40);
    const title = send
      ? en ? `Checking delivery${target ? " to " + target : ""}` : `${target ? "发给" + target + "的消息" : "消息发送"}待核实`
      : en ? "Checking action result" : "操作结果待核实";
    return { subjectKey, version, ref, title, at: row.created_at,
      disposition: (row.disposition ?? "open") as Disposition };
  });
}

// 只改显示和接手记录。原始动作仍由 Gate 接收迟到回执，不触发发送或批准。
export function ackUnknown(core: Core, key: string, version: string, reason: Disposition) {
  const row = unknownActions(core).find(one => one.subjectKey === key);
  if (!row || row.version !== version) throw new Refused("核对进度已经变化，请刷新后再看。");
  core.store.run(`insert into unknown_dispositions(action_id,rev,disposition,at) values(?,1,?,?)
    on conflict(action_id) do update set rev=rev+1, disposition=excluded.disposition, at=excluded.at`,
    Number(row.ref.slice(1)), reason, core.clock.now());
  return unknownActions(core).find(one => one.subjectKey === key);
}
