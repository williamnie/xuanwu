import type { Core } from "../core.ts";
import type { Obligation } from "./contracts.ts";
import { possibleFault } from "./coverage.ts";
import { act, answeredByLooking, clauses } from "./readOnlyResult.ts";
import { readChat } from "./sources.ts";
import { matterKey } from "./store.ts";
import { releaseWords } from "../packages/delivery/releaseWords.ts";

const consent = /(?:行|好|可以|方便|成)(?:吗|么|不|嘛)?[？?。！!\s]*$/u;
const begs = /帮|替|麻烦|请|把|给/u;

/**
 * 没有交付记录时，只认主人自己结的单，而且那张单正好是这一项、这一版的。
 * 批准过、做完过别的动作不算：同一轮、同一张单里也可能是另一个项目或版本。主脑自己勾的也不算。
 */
function settledByOwner(core: Core, id: string, ob: Obligation, todo?: number) {
  const key = matterKey(id);
  // 最后一次改动就在主人的回合里。之后主脑又动过的，不再算主人结的。
  return !!core.store.get(`select 1 from matter_links l join matters m on m.id=l.matter_id and m.rev=l.from_rev join todos t on t.id=cast(l.entity_id as integer)
    where l.matter_id=? and l.entity_type='todo' and l.role='owner' and l.to_rev is null and (? is null or t.id=?)
      and t.state='done' and t.owner_step_at is not null and t.owner_step_at>=t.updated_at
      and (exists(select 1 from matter_links b where b.matter_id=m.id and b.entity_type='obligation_todo' and b.entity_id=l.entity_id
          and b.role=? and b.from_rev=m.rev and b.to_rev is null)
        or (select count(*) from matter_obligations o where o.matter_id=m.id)=1)`, key, todo ?? null, todo ?? null, ob.id);
}

/**
 * 对方要的是动手的事，而现在没有办成的凭据。这时回什么都不能把事情关掉，只能算回应过。
 * 问情况、征求同意的，答了就是办完。看不出要动手的，照原来的规矩。
 */
export function stillOwed(core: Core, id: string, ob: Obligation, todo?: number): boolean {
  if (answeredByLooking(core, id, ob)) return false;
  const row = core.store.get(`select s.*,p.segments,p.reply_to from matter_obligations o join source_events s on s.id=o.request_id
    left join source_parts p on p.source_id=s.id where o.matter_id=? and o.id=?`, matterKey(id), ob.id);
  const fact = row && readChat(core, row);
  const text = (ob.request.segmentId ? fact?.segments?.find(one => one.id === ob.request.segmentId)?.text : fact?.text)?.split(/\n> 引用 /)[0].trim() ?? "";
  const release = releaseWords(text), ships = release.mentioned.size > 0 || release.bare || release.unknown;
  if (text && consent.test(text) && !begs.test(text) && !ships && !ob.target) return false;
  const work = !text || !!ob.target || ships || possibleFault(text) || [text, ob.deliverable].some(one => one.split(clauses).some(part => act.test(part)));
  return work && !settledByOwner(core, id, ob, todo);
}
