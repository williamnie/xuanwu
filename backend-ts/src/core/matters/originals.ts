import { ACK } from "./ownerDeferral.ts";
import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import { parseLocal } from "../followup/time.ts";
import type { ProgressPatch } from "../followup/todos.ts";
import { visibleHistory } from "../knowledge/visibility.ts";
import { subjectVersion } from "../subjects.ts";
import { fromGmail, Refused, type Turn } from "../turn.ts";
import type { ChatFact } from "./contracts.ts";
import { faultParts, requestLine } from "./coverage.ts";
import { asksOnly } from "./readOnlyResult.ts";
import { readChat } from "./sources.ts";
import { updateMatter } from "./update.ts";

const words = (f: ChatFact) => f.text.split(/\n> 引用 /)[0].trim();

/** 本轮来信里还读得到的最新原件。拒绝时只列这些编号，不提别的会话。 */
export function originalsOf(core: Core, turn: Turn) {
  if (turn.job || turn.hand || turn.void) return [];
  return turn.mails.flatMap(mail => visibleHistory(core, "inbox", mail.id) ? core.store.all(`select s.*,p.segments,p.reply_to from source_inbox i
    join source_events s on s.id=i.source_id left join source_parts p on p.source_id=s.id where i.inbox_id=? and s.kind='chat' and s.unavailable is null
      and not exists(select 1 from source_events n where n.source=s.source and n.account_key=s.account_key and n.kind='chat' and n.native_id=s.native_id and n.id>s.id)
    order by s.id`, mail.id).flatMap(row => {
      const f = readChat(core, row);
      return f.unavailable || !f.text.trim() ? [] : [{ id: Number(row.id), f, mail }];
    }) : []);
}

/** 这一轮只有一条原件时，没填编号说的也是它。有几条就不猜。 */
export function soleOriginal(core: Core, turn: Turn) {
  const ids = new Set(originalsOf(core, turn).filter(one => turn.from !== "other" || one.f.origin === "other").map(one => one.id));
  return ids.size === 1 ? [...ids][0] : undefined;
}

/** 来信人的这条原件只是给一件还在办的事提了建议或补了资料，没有单独的责任。返回是哪件事、算什么。 */
function attachedTo(core: Core, sourceId: number): { mid: string; suggests: boolean } | undefined {
  const row = core.store.get(`select lower(hex(m.id)) mid,x.suggests from (
      select matter_id,rev,1 suggests from matter_intents where source_id=? and operation='suggest'
      union all select matter_id,from_rev,0 from matter_links where entity_type='supplement' and entity_id=? and to_rev is null) x
    join matters m on m.id=x.matter_id and m.rev=x.rev and m.state in ('open','paused') join source_events s on s.id=? and s.origin='other'
    where not exists(select 1 from matter_obligations o where o.request_id=s.id) order by x.suggests desc limit 1`, sourceId, String(sourceId), sourceId);
  return row && { mid: String(row.mid), suggests: !!row.suggests };
}

/** 没填编号的提问和新待办会按整封信去找归属。信里既有建议或补充又有别的事时找不准，必须填明，不按人、标题或先后猜。 */
export function refuseMixed(core: Core, turn: Turn) {
  if (turn.from !== "other") return;
  const ids = [...new Set(originalsOf(core, turn).map(one => one.id))], extra = ids.find(id => attachedTo(core, id));
  if (extra === undefined) return;
  const { mid, suggests } = attachedTo(core, extra)!;
  // 已略过的，和只归在同一件事里的，不会挂错。还没登记的说不准是什么，也要先分清。
  const apart = ids.filter(id => !core.store.get("select 1 from source_events where id=? and analysis='ignored'", id) &&
    core.store.all("select distinct lower(hex(matter_id)) mid from matter_events where source_id=?", id).map(row => row.mid).join() !== mid);
  if (apart.length) throw new Refused(`这一轮有已有事项的${suggests ? "变更建议" : "补充资料"} E${extra}，还有 ${apart.slice(0, 4).map(id => "E" + id).join("、")}${apart.length > 4 ? " 等" : ""}，没填 sourceId 分不清说的是哪件。` +
    `别的事就填它自己的 sourceId；E${extra} 的事先用 tell_owner（just_fyi，带 sourceId）告诉主人`);
}

/**
 * 建议和补充都没有单独的责任，不能拿来绑定提问或新待办。这里只说清下一步，不替它登记。
 * 这一轮还有别的原件时不能教它去掉编号，那样问题会挂到别的事上。
 */
export function refuseAttached(core: Core, turn: Turn, sourceId: number) {
  const found = attachedTo(core, sourceId);
  if (!found) return;
  const { suggests } = found, alone = soleOriginal(core, turn) === sourceId;
  throw new Refused(`E${sourceId} 是${suggests ? "对已有事项的变更建议，主人还没同意" : "已有事项的补充资料，不是单独的请求"}，不能拿它绑定提问或另建待办。` +
    (alone ? "要主人决定，用 ask_owner，去掉 sourceId，写明" : "先用 tell_owner（reply 填 just_fyi，带这个 sourceId）如实告诉主人") +
    (suggests ? "原来是什么、对方想改成什么。他定之前不改范围、不动手" : "是哪件事、对方补了什么。只记进展就用 save_todo，id 填原来的 T"));
}

export function listOriginals(core: Core, turn: Turn) {
  const ids = [...new Set(originalsOf(core, turn).map(one => one.id))];
  return ids.length ? "本轮可用的原件是 " + ids.map(id => "E" + id).join("、") : "本轮没有可用的原件编号，不用填 sourceId";
}

/** 指定的编号必须正好属于本轮的一封信。核实的是哪条消息，不代表谁同意了什么。 */
export function currentOriginal(core: Core, turn: Turn, sourceId: number) {
  const found = ["other", "feed"].includes(turn.from) ? originalsOf(core, turn).filter(one => one.id === sourceId) : [];
  if (found.length !== 1) throw new Refused(["other", "feed"].includes(turn.from) ? `E${sourceId} 不是这一轮能用的原件。${listOriginals(core, turn)}`
    : "只有当前来信可以指定原件编号。这一轮程序已经带着原请求，去掉 sourceId；有多项责任就填 obligationId");
  return found[0];
}

/** 来信人本人直接对主人说的话。群里的旁人、没点名的话、代发和转述都不算。 */
function fromSender(core: Core, mail: Mail, f: ChatFact) {
  if (mail.who !== "other" || !mail.sender || fromGmail(mail) || f.origin !== "other" || f.direction !== "incoming" || f.recipientKey !== f.accountKey) return false;
  const named = f.source + ":" + subjectVersion([f.source, f.accountKey]);
  if (mail.sender !== f.source + ":" + f.actorKey && mail.sender !== named + ":" + f.actorKey) return false;
  const packs = core.packages.filter(pack => pack.id === f.source && pack.matterAudience);
  return packs.length === 1 && ["direct", "addressed"].includes(packs[0].matterAudience!(f.source, f.accountKey, f.nativeId) ?? "");
}

const shifts = /先别|先不|别再|不用|不要|不必|暂停|暂缓|取消|撤销|撤回|停掉|停下|等一等|等等|稍等|改成|改为|改到|换成|换到|改期|延后|推迟|提前|另外|同意|批准|确认过|没问题|已经|收到|\b(?:stop|cancel|pause|hold|instead|approved?|postpone)\b/iu;

type Found = ReturnType<typeof originalsOf>[number];
/**
 * 这条原件现在能不能直接拿来提问或建待办。只看不写，提示和拒绝用的是同一份判断。
 * 只认来信人本人明确提出的一件事。知会、改口、叫停、确认、带引用的话和同一会话还有在办的事，都要主脑先说清是哪种。
 */
function claimState(core: Core, { id, f, mail }: Found): { kind: "registered" | "auto" | "explicit" } | { kind: "related"; related: string[] } {
  if (core.store.get("select 1 from matter_events where source_id=?", id)) return { kind: "registered" };
  const text = words(f), ask = text.split(/[，,。；;！!\n]/).some(one => requestLine(one, false)) || asksOnly(text);
  if (!fromSender(core, mail, f) || f.replyTo || shifts.test(text) || !ask || faultParts(core, f).length) return { kind: "explicit" };
  const related = core.chain.relatedTo(mail, f, id);
  return related.length ? { kind: "related", related } : { kind: "auto" };
}

/** 眼前情况里的一行：每条原件能不能直接用。只说登记的规则，不替主脑判断对方要什么。 */
export function originalHints(core: Core, turn: Turn): string[] {
  if (!["other", "feed"].includes(turn.from)) return [];
  const all = new Map(originalsOf(core, turn).map(one => [one.id, one])), groups = new Map<string, string[]>();
  const first = new Set<string>();
  for (const one of [...all.values()].slice(-16)) {
    const state = claimState(core, one).kind, chat = JSON.stringify([one.f.source, one.f.accountKey, one.f.chatKey, one.f.actorKey]);
    // 登记了同批的前一件，后一件就成了“同会话还有在办的”。提前说，免得第二次才被拦。
    const kind = state === "auto" && first.has(chat) ? "batch" : state;
    if (state === "auto") first.add(chat);
    groups.set(kind, [...groups.get(kind) ?? [], "E" + one.id]);
  }
  const say = ([["registered", "已登记"], ["auto", "可直接填 sourceId 提问或建待办"], ["batch", "是同批的另一件，先单独 track 再用"], ["related", "同会话有在办的，先分清是补充还是另一件"], ["explicit", "先用 update_matter 说清是什么"]] as const)
    .flatMap(([kind, text]) => groups.has(kind) ? [groups.get(kind)!.join("、") + " " + text] : []);
  if (!say.length) return [];
  const ways = ["batch", "related", "explicit"].some(kind => groups.has(kind)) ? "。补充用 supplement，新事用 track 加 goal，知会用 ignore" : "";
  return ["原件能不能直接用（只是登记规则，不代表要办）：" + say.join("；") + ways];
}

/** 第一次就指着一条新原件提问或建待办，替主脑补上登记。 */
export function claimOriginal(core: Core, turn: Turn, sourceId: number, goal?: string) {
  if (!["other", "feed"].includes(turn.from)) return;
  const one = currentOriginal(core, turn, sourceId), state = claimState(core, one);
  if (state.kind === "registered") return;
  const text = words(one.f), ways = `新的事用 update_matter 的 track（sourceId=${sourceId} 加 goal），补充资料用 supplement，只是知会用 ignore，再接着做`;
  if (state.kind === "explicit")
    throw new Refused(`E${sourceId} 还没登记，也看不出是来信人直接提的一件新事。先核对原话：${ways}`);
  if (state.kind === "related") throw new Refused(`同一会话还有在办的事，先分清 E${sourceId} 是补充还是另一件。${ways}。在办的：\n${state.related.join("\n")}`);
  updateMatter(core, turn, { operation: "track", sourceId, goal: (goal?.trim() || text).slice(0, 300), reason: "来信人直接提出的请求" });
  if (!turn.trackedSources?.has(sourceId)) throw new Refused(`E${sourceId} 接着原来的安排，先用 update_matter 核对它属于哪件事`);
}

/** 数据库撤回时，回合里记着的登记也要撤回，不能让后面的步骤以为已经认领。还没核清的标记照留。 */
export function keepTracked<T>(turn: Turn, work: () => T): T {
  const { trackedSources: sources, trackedObligations: obligations, unresolvedSources: open } = turn;
  const before = [sources && new Set(sources), obligations && new Map([...obligations].map(([id, set]) => [id, new Set(set)])), open && new Set(open)] as const;
  try { return work(); } catch (error) {
    turn.trackedSources = before[0];
    turn.trackedObligations = before[1];
    if (before[2] || turn.unresolvedSources) turn.unresolvedSources = new Set([...before[2] ?? [], ...turn.unresolvedSources ?? []]);
    throw error;
  }
}

/**
 * 来信人改自己那件待办之前，先看这一轮的原话和那件事是什么关系。漏填编号和填错编号一样处理。
 * 是那件事的原请求，照常。核实过的补充，只记进展。没有关系的不动。返回 true 表示按进展记，不再按原请求核对。
 */
export function progressOnly(core: Core, turn: Turn, id: number, patch: ProgressPatch & { sourceId?: number }): boolean {
  if (turn.from !== "other") return false;
  const db = core.store;
  const all = db.all(`select distinct s.id from source_inbox i join source_events s on s.id=i.source_id
    where s.kind='chat' and s.source!='inbox' and s.origin='other' and i.inbox_id in (select value from json_each(?))`, JSON.stringify(turn.mails.map(m => m.id)));
  if (!all.length && patch.sourceId === undefined) return false; // 渠道没有原件编号的旧信，身份已由调用方核对。
  const live = new Set(originalsOf(core, turn).map(one => one.id)), implied = patch.sourceId === undefined;
  const chosen = implied ? all.map(row => Number(row.id)) : [currentOriginal(core, turn, patch.sourceId!).id];
  const links = db.all(`select distinct e.source_id id,lower(hex(m.id)) mid,m.rev,o.id oid,
      exists(select 1 from matter_links l where l.matter_id=m.id and l.entity_type='supplement' and l.entity_id=cast(e.source_id as text)
        and l.from_rev=m.rev and l.to_rev is null) extra
    from matter_links t join matters m on m.id=t.matter_id and m.state='open' join matter_events e on e.matter_id=m.id
    left join matter_obligations o on o.matter_id=m.id and o.request_id=e.source_id
      and (not exists(select 1 from matter_links x where x.matter_id=m.id and x.entity_type='obligation_todo' and x.entity_id=t.entity_id and x.to_rev is null)
        or exists(select 1 from matter_links x where x.matter_id=m.id and x.entity_type='obligation_todo' and x.entity_id=t.entity_id and x.role=o.id and x.to_rev is null))
    where t.entity_type='todo' and t.role='owner' and t.to_rev is null and t.entity_id=? and e.source_id in (select value from json_each(?))
      and not exists(select 1 from matter_links a where a.matter_id=m.id and a.entity_type='${ACK}' and a.entity_id=cast(e.source_id as text))`,
    String(id), JSON.stringify(chosen));
  // 漏填编号时，和那件事有关的原件必须都还有效。撤回、改过的不能靠不提它来绕开。
  if (links.some(row => !live.has(Number(row.id)))) throw new Refused(`T${id} 没改。它的原件已撤回、改过或读不到，先核对最新的原话。${listOriginals(core, turn)}`);
  const requested = links.some(row => row.oid), mixed = implied && chosen.some(one => !links.some(row => Number(row.id) === one && row.oid));
  if (requested && !mixed) return false;
  if (!links.length) {
    if (chosen.some(one => db.get("select 1 from matter_links where entity_type=? and entity_id=?", ACK, String(one)))) throw new Refused(`T${id} 没改。对方只是应了一声，没有新内容，不用改`);
    const at = db.get(`select lower(hex(m.id)) mid,m.rev from matter_links t join matters m on m.id=t.matter_id
      where t.entity_type='todo' and t.role='owner' and t.to_rev is null and t.entity_id=?`, String(id));
    throw new Refused(`T${id} 没改。${chosen.map(one => "E" + one).join("、")} 还没核实和它有关。是补充资料，先用 update_matter 的 supplement` +
      `${at ? `（matterId=matter:v1:${at.mid}，rev=${at.rev}）` : ""}；是另一件事，不填 id 另建一件`);
  }
  const old = db.get("select * from todos where id=?", id)!;
  const settled = patch.state === "done" && !db.get(`select 1 from matter_obligations o join matter_links t on t.matter_id=o.matter_id
    where t.entity_type='todo' and t.role='owner' and t.to_rev is null and t.entity_id=? and o.progress in ('pending','responded','delivered')`, String(id));
  const same: Record<string, unknown> = { title: old.title, want: old.want, state: old.state, finish_when: old.finish_when, who: old.who };
  const free = new Set(["id", "sourceId", "known", "next", "next_step", "next_at", "look_first"]);
  const changed = Object.entries(patch).filter(([name, value]) => value !== undefined && !free.has(name) && value !== same[name] && !(name === "state" && settled)).map(([name]) => name);
  // 来信人自己改过期的，按登记的时间；只是补充资料的，不能把原来的复查往后推。
  const due = links.every(row => row.extra) ? undefined : db.get(`select max(o.due_at) at from matter_obligations o join matter_links t on t.matter_id=o.matter_id
    where t.entity_type='todo' and t.role='owner' and t.to_rev is null and t.entity_id=?`, String(id))?.at;
  const at = typeof patch.next_at === "string" ? parseLocal(patch.next_at, core.todos.zone) : undefined;
  if (patch.next_at === null && old.next_at !== null || at !== undefined && old.next_at !== null && !(at <= Math.max(old.next_at, due ?? 0))) changed.push("next_at");
  // 别人补一句话，不能把等着的事催成马上动手，也不能让正在做的停下来干等。
  if (patch.next && patch.next !== old.next_kind && (patch.next === "do_now" || old.next_kind === "do_now" && at === undefined)) changed.push("next");
  if (changed.length) throw new Refused(requested ? `这一轮还有别的话，不能确定是按哪句改 ${changed.join("、")}。是按 T${id} 的原请求改，填上它的 sourceId`
    : `补充资料只能给 T${id} 记进展，不能改 ${changed.join("、")}。只填 known、next_step，复查时间不往后推；要改目标、结单或延期，问主人`);
  return true;
}

/** 替主人回其中一条时，先定清是哪封信、哪项责任。编号对不上就不拟，不拿最后一封代替。 */
export function replyTarget(core: Core, turn: Turn, sourceId: number, obligationId?: string, obligationIds?: string[]) {
  const { f, mail } = currentOriginal(core, turn, sourceId);
  if (!fromSender(core, mail, f)) throw new Refused(`E${sourceId} 不是来信人直接对主人说的话，不能拿它拟回信`);
  const owed = core.store.all(`select o.id,o.deliverable from matter_obligations o join matters m on m.id=o.matter_id and m.state='open'
    join matter_events e on e.matter_id=m.id and e.source_id=o.request_id and e.status!='superseded' where o.request_id=? order by o.rowid`, sourceId);
  const asked = obligationIds ?? (obligationId ? [obligationId] : undefined);
  if (asked?.some(id => !owed.some(one => one.id === id))) throw new Refused(`责任编号不属于 E${sourceId}，请核对原件和责任`);
  if (owed.length > 1 && !asked) throw new Refused(`E${sourceId} 有几项责任，填 obligationId 指明回哪项：${owed.map(one => `${one.id} ${one.deliverable}`).join("；")}`);
  if (!owed.length) {
    const others = new Set(originalsOf(core, turn).filter(one => one.f.origin === "other").map(one => one.id));
    if (others.size > 1) throw new Refused(`这一轮有几条来信，E${sourceId} 还没登记。先用 update_matter 的 track 登记它，再拟回信`);
    return { mail };
  }
  return { mail, source: sourceId, obligationId: asked ? obligationId : owed[0].id as string };
}
