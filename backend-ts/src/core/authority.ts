import type { Core } from "./core.ts";
import { trustedMail } from "./knowledge/provenance.ts";
import { parseRef, Refused, type Turn } from "./turn.ts";

/** 所有硬停止入口先核同一份授权。网页/已配对设备的按钮由调用方核权，没有模型回合。 */
export function assertStopScope(core: Core, refs: string[], turn?: Turn) {
  if (!turn) return;
  if (turn.job || turn.void) throw new Refused("这次操作没有停止授权");
  if (turn.from === "owner" && (turn.hand || trustedMail(core,turn).length)) return;
  // 允许收回自己在当轮新交的未批准卡，不能借它停掉别人的任务和长期授权。
  for (const text of refs) {
    const ref = parseRef(text);
    const row = ref?.kind === "A" && core.store.get("select cause from grants where id=? and kind='once' and state='card'", ref.id);
    if (row && JSON.parse(row.cause).turn === turn.id) continue;
    throw new Refused("只有主人可以直接停止。原请求人提出业务暂停时，用 guide_job 联系对应的原执行者");
  }
}

export function sameRequesterTodo(core: Core, id: number, turn: Turn) {
  const mails = trustedMail(core,turn);
  if (turn.from !== "other" || !mails.length || !mails[0].sender) return false;
  const rows = core.store.all(`select distinct i.id, i.sender, i.channel from matter_links t
    join matter_links l on l.matter_id=t.matter_id and l.role='owner' and l.entity_type='inbox' and l.to_rev is null
    join inbox i on i.id=l.entity_id and i.who='other'
    where t.entity_type='todo' and t.entity_id=? and t.role='owner' and t.to_rev is null`, String(id));
  return !!rows.length && rows.every(row => mails.every(mail => row.sender === mail.sender && row.channel === mail.channel &&
    core.chain.sameOrigin(row.id, mail.id)));
}
