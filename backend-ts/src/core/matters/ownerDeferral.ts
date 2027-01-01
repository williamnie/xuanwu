import { DAY } from "../clock.ts";
import type { Core } from "../core.ts";
import { visibleHistory } from "../knowledge/visibility.ts";
import { answerContext, hasBoardQuestion } from "../ownerDecision.ts";
import { Refused, type Turn } from "../turn.ts";
import { protectedAction } from "./answeredQuestion.ts";
import type { ChatFact, Obligation } from "./contracts.ts";
import { evidence, readChat } from "./sources.ts";
import { linkMatter, matterKey } from "./store.ts";

/** 主人这句已核实为“这件事晚点再说”。只证明答过时间，不证明同意做。 */
export const DEFERRED = "owner_deferred";
const split = (text: string) => text.split(/\n> 引用 /)[0].replace(/[@＠][^\s@＠，,]+[\s，,]*/gu, "").split(/[，,。；;！!~～\n]/)
  .map(part => part.replace(/[\s\p{Extended_Pictographic}\uFE0F]/gu, "").replace(/[哈呀啊哦啦喽咯吧]+$/u, "")).filter(Boolean);
const act = "(?:看|弄|修|处理|安排|说|做|改)(?:一?下)?(?:这个|它)?";
const ack = /^(?:好的?|行|可以|嗯+|收到|知道了|ok|不好意思|抱歉|辛苦了?)$/iu;
const busy = /^我?(?:现在|目前|这会儿?|最近|手头|今天)?(?:正|还)?在?先?忙(?:着)?(?:(?:别的|其他|另一个|另外一个|手头)的?)?(?:项目|事情?|活|需求|任务|工作)?$/u;
const wait = /^(?:可能|估计|恐怕)?我?(?:得|要|需要)?再?(?:等一?等|等一?下|等等|稍等|缓一?缓)$/u;
const later = new RegExp(`^(?:可能|估计|恐怕)?我?(?:得|要|需要)?(?:晚点|晚些|稍后|回头|改天|过几天|过两天|过阵子|有空|明天|后天|下周|等?我?(?:先)?忙完(?:手头的?(?:事|活|项目)?|这个项目|这阵)?)我?(?:再|就)?(?:来)?(?:${act})?$`, "u");

/** 每个短句都得是推后、在忙或应声。只说“等一下”的太含糊，要连着说在忙。夹着别的话就不算。 */
function defers(text: string) {
  if (/[?？]/.test(text) || protectedAction.test(text)) return false;
  const parts = split(text), known = [ack, busy, wait, later];
  return parts.every(part => known.some(one => one.test(part))) && (parts.some(part => later.test(part)) || parts.some(part => wait.test(part)) && parts.some(part => busy.test(part)));
}

const soon = /^我?(?:现在|马上|立即|立刻|今天|尽快|这就|先)(?:就|开始|先)*(?:修|处理|做|看|查|排查|安排|改|弄)/u;
const postpone = /^先?(?:等|晚点|晚些|稍后|改天|忙完|有空|明天|后天|下周|之后|过几天|不急|先忙|往后|排后)/u;
/** 每个选项都只在说早做还是晚做。问范围、哪一个、给谁、要不要做的，不算时间问题。 */
function timingOnly(question: string, about: string, choices: string[]) {
  const all = [question, about, ...choices].join("\n");
  return !protectedAction.test(all) && !/哪(?!天)|范围|多少|谁|同意|不修|不做|不改|拒绝|不用|方案/u.test(all) && choices.length > 1 &&
    choices.every(one => one.length <= 30 && (soon.test(one) || postpone.test(one))) && choices.some(one => postpone.test(one));
}
const agrees = (text: string) => !/[?？]/.test(text) && split(text).every(part => ack.test(part) || /^(?:没事|不急|不着急|你先忙|按你(?:的)?(?:计划|安排|时间)来)$/u.test(part));

type Ask = { id: number; title: string; want: string; next_text: string; question_choices: string; question_rev: number; next_at: number | null; report_by: number | null };

/**
 * 主人直接引用这条请求、对着提出它的人说晚点再弄，就把问他时间的那道题收起来，到点再核对。
 * 和 respond 同一事务。不算同意动手，不改期限、范围和责任，也不结单。核对不出来就照常只记回应。
 */
export function deferQuestion(core: Core, turn: Turn, f: ChatFact, sourceId: number, matterId: string, rev: number, ob: Obligation, check?: number): string | undefined {
  const db = core.store, mid = matterKey(matterId), now = core.clock.now();
  if (turn.job || turn.hand || !["feed", "other"].includes(turn.from) || !f.replyTo || !defers(f.text)) return;
  const same = (one: { source: string; accountKey: string; nativeId: string; revision: string }) => JSON.stringify([one.source, one.accountKey, one.nativeId, one.revision]);
  const row = db.get(`select s.* from source_events s join matter_events e on e.source_id=s.id and e.matter_id=? and e.status!='superseded'
    join matter_obligations o on o.matter_id=e.matter_id and o.request_id=s.id and o.id=? where s.kind='chat' and s.origin='other' and s.unavailable is null
      and not exists(select 1 from source_events n where n.source=s.source and n.account_key=s.account_key and n.kind=s.kind and n.native_id=s.native_id and n.id>s.id)`, mid, ob.id);
  const asked = row && readChat(core, row);
  if (!asked || asked.unavailable || same(f.replyTo) !== same(ob.request) || same(evidence(asked)) !== same(ob.request) || f.replyTo.segmentId && f.replyTo.segmentId !== ob.request.segmentId ||
    f.chatKey !== asked.chatKey || f.recipientKey !== asked.actorKey || asked.direction !== "incoming" || asked.recipientKey !== asked.accountKey || f.occurredAt <= asked.occurredAt) return;
  const packs = core.packages.filter(pack => pack.id === asked.source && pack.matterAudience);
  if (packs.length !== 1 || !["direct", "addressed"].includes(packs[0].matterAudience!(asked.source, asked.accountKey, asked.nativeId) ?? "")) return;
  // 两个人后来又说了别的，就不能拿这句当最后的意思。对方只是应一声的不算。
  const after = db.all(`select * from source_events where source=? and account_key=? and chat_key=? and kind='chat' and id<>? and unavailable is null
    and (occurred_at>? or (occurred_at=? and id>?)) and (actor_key=? or recipient_key=?) order by id limit 9`, f.source, f.accountKey, f.chatKey, sourceId, f.occurredAt, f.occurredAt, sourceId, asked.actorKey, asked.actorKey);
  if (after.length > 8 || after.some(one => one.origin !== "other" || !agrees(readChat(core, one).text)) || db.get("select 1 from matter_holds where matter_id=?", mid)) return;
  const asks = db.all<Ask>(`select distinct t.* from matter_links l join todos t on l.entity_type='todo' and l.entity_id=cast(t.id as text)
    where l.matter_id=? and l.role='owner' and l.from_rev=? and l.to_rev is null and t.state='open' and t.next_kind='ask_owner' and t.who='agent' and t.by_owner=0
      and t.session_task is null and t.watch_mode is null and t.owner_step is null
      and ((select count(*) from matter_obligations where matter_id=l.matter_id)=1 or exists(select 1 from matter_links x where x.matter_id=l.matter_id
        and x.entity_type='obligation_todo' and x.entity_id=l.entity_id and x.role=? and x.from_rev=l.from_rev and x.to_rev is null)) limit 2`, mid, rev, ob.id);
  const [ask] = asks;
  if (asks.length !== 1 || ask.want !== "主人挑好以后照着办完：" + ask.title || !visibleHistory(core, "todos", ask.id) || hasBoardQuestion(core, ask.id) ||
    db.get("select 1 from jobs where todo=? union all select 1 from grants where todo=?", ask.id, ask.id) || !timingOnly(ask.next_text, ask.title, JSON.parse(ask.question_choices))) return;
  try { if (!answerContext(core, ask as never)) return; } catch (error) { if (error instanceof Refused) return; throw error; }
  const at = Math.min(check ?? now + DAY, ...[ask.next_at, ask.report_by, ob.dueAt].filter((one): one is number => one != null));
  if (at <= now) return; // 期限已经到了，不能再悄悄往后放。
  core.todos.postpone(ask.id, ask.question_rev, at, "主人说晚点再安排，还没同意动手。到时核对进展，要他定时间再问一次");
  linkMatter(db, matterId, { type: DEFERRED, entityId: String(sourceId), role: ob.id, fromRev: rev });
  core.journal.add("mark", { text: `${DEFERRED}:T${ask.id}:${ask.question_rev}`, turn: turn.id, status: JSON.stringify({ sourceId, matterId, rev, obligationId: ob.id }) });
  return `。主人要晚点再安排，T${ask.id} 不再问他时间，到点再核对，这一项已收起，不用再 save_todo 或 resolve；还没同意动手`;
}
