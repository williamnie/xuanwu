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
/** 对方对着那句应了一声。只留作经过，不算补充资料：不能借它改待办，也不能再引用它接别的话进来。 */
export const ACK = "deferral_ack";
const split = (text: string) => text.split(/\n> 引用 /)[0].replace(/[@＠][^\s@＠，,]+[\s，,]*/gu, "").split(/[，,。；;！!~～\n]/)
  .map(part => part.replace(/[\s\p{Extended_Pictographic}\uFE0F]/gu, "").replace(/[哈呀啊哦啦喽咯吧]+$/u, "")).filter(Boolean);
const act = "(?:看|弄|修|处理|安排|说|做|改)(?:一?下)?(?:这个|它)?";
const ack = /^(?:好的?|行|可以|嗯+|收到|知道了|ok|不好意思|抱歉|辛苦了?)$/iu;
const thing = "(?:项目|事情?|活|需求|任务|工作|东西)";
const elsewhere = "(?:别的|其他的?|另一个|另外一个|另外的|新的|手头的?|手上的?)";
// 光说“我在做”可能就是在做这件事，要说明是别的事才算在忙。说别人在忙的不算。
const busy = new RegExp(`^我?(?:现在|目前|这会儿?|最近|手头|今天)?(?:正|还)?在?先?忙(?:着)?(?:${elsewhere}?${thing}?)$|^我(?:现在|目前|这会儿?|最近)?(?:正|还)?在(?:跑|做|弄|搞|赶|写|改|处理)(?:着)?${elsewhere}${thing}$|^我?(?:手头|手上)(?:上)?(?:还|正)?有(?:别的|其他的?|另外的)${thing}(?:在忙|要忙)?$`, "u");
// “我在跑……的”不认具体名字，只看短不短、有没有夹着交代，说的是不是这件事自己。
const doing = /^我(?:现在|目前|这会儿?)?(?:正|还)?在(?:跑|做|弄|搞|赶|忙|写|改|处理)(?:着)?(.{1,8})的$/u;
const loaded = /[这那本它她你您咱谁哪啥]|(?<!其)他|什么|同一|不|别(?!的|人)|没|先|再|让|叫|给|要|等|完|撤|停|换|取消|交给|按/u;
function elsewhereBusy(part: string, topic: string) {
  const what = doing.exec(part)?.[1];
  return !!what && !loaded.test(what) && ![...what].some((_, i, all) => i > 0 && topic.includes(all[i - 1] + all[i]));
}
const wait = /^(?:可能|估计|恐怕)?我?(?:得|要|需要)?再?(?:等一?等|等一?下|等等|稍等|缓一?缓)$/u;
// 主人说了具体哪天的，不在这里改成笼统的“晚点”，留给主脑照日子安排。
const soften = "(?:可能|估计|恐怕)?我?(?:得|要|需要)?", some = "(?:晚点|晚些|稍后|回头|改天|过几天|过两天|过阵子|有空|等?我?(?:先)?忙完(?:手头的?(?:事|活|项目)?|这个项目|这阵)?)";
const later = new RegExp(`^${soften}${some}我?(?:再|就)?(?:来)?(?:${act})?$`, "u");

/** 每个短句都得是推后、在忙或应声。只说“等一下”的太含糊，要连着说在忙。夹着别的话就不算。 */
function defers(text: string, topic: string) {
  if (/[?？]/.test(text) || protectedAction.test(text)) return false;
  const parts = split(text), known = [ack, wait, later], occupied = (part: string) => busy.test(part) || elsewhereBusy(part, topic);
  return parts.every(part => occupied(part) || known.some(one => one.test(part))) && (parts.some(part => later.test(part)) || parts.some(part => wait.test(part)) && parts.some(occupied));
}

const now = new RegExp(`^我?(?:现在|马上|立即|立刻|尽快|这就)(?:就|开始|先)*(?:${act})$`, "u");
const notNow = new RegExp(`^(?:先)?(?:${some}|不急|先忙(?:手头|别)的?)(?:我)?(?:再|就)?(?:来)?(?:${act})?$`, "u");
const dated = /今[天晚早]|明[天早晚后]|后天|[上下本这]周|周[一二三四五六日天末]|星期|月底|年底|[\d一二三四五六七八九十]+\s*[点号日月天]|\d+[:：/-]\d+/u;
/**
 * 正好两个选项，一个是现在做，一个是晚点做，都不带对象和日子。问先做哪一处、哪一天、范围、给谁、要不要做的，都不算时间问题。
 */
function timingOnly(question: string, about: string, choices: string[]) {
  const all = [question, about, ...choices].join("\n"), plain = choices.map(one => one.replace(/[\s。.！!]/gu, ""));
  if (protectedAction.test(all) || dated.test(all) || /哪(?!天)|范围|多少|谁|同意|不修|不做|不改|拒绝|不用|方案/u.test(all)) return false;
  // 题目里有“还是”，两边也得正好是现在和晚点。
  const sides = question.split(/还是|或者/u);
  if (sides.length > 2 || sides.length === 2 && !(/现在|马上|立即|立刻|尽快/u.test(sides[0]) && /晚点|晚些|稍后|改天|过几天|有空|忙完|不急/u.test(sides[1]))) return false;
  return plain.length === 2 && plain.filter(one => now.test(one)).length === 1 && plain.filter(one => notNow.test(one)).length === 1;
}
export const agrees = (text: string) => !/[?？]/.test(text) && split(text).every(part => ack.test(part) || /^(?:没事|不急|不着急|你先忙|按你(?:的)?(?:计划|安排|时间)来)$/u.test(part));

type Ask = { id: number; title: string; want: string; next_text: string; question_choices: string; question_rev: number; next_at: number | null; report_by: number | null };

/**
 * 主人直接引用这条请求、对着提出它的人说晚点再弄，就把问他时间的那道题收起来，到点再核对。
 * 和 respond 同一事务。不算同意动手，不改期限、范围和责任，也不结单。核对不出来就照常只记回应。
 */
export function deferQuestion(core: Core, turn: Turn, f: ChatFact, sourceId: number, matterId: string, rev: number, ob: Obligation, check?: number): string | undefined {
  const db = core.store, mid = matterKey(matterId), now = core.clock.now();
  if (turn.job || turn.hand || !["feed", "other"].includes(turn.from) || !f.replyTo || !defers(f.text, "")) return;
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
    db.get("select 1 from jobs where todo=? union all select 1 from grants where todo=?", ask.id, ask.id) || !timingOnly(ask.next_text, ask.title, JSON.parse(ask.question_choices)) ||
    !defers(f.text, [asked.text, ask.next_text, ask.title, ob.deliverable].join("\n"))) return;
  try { if (!answerContext(core, ask as never)) return; } catch (error) { if (error instanceof Refused) return; throw error; }
  const at = Math.min(check ?? now + DAY, ...[ask.next_at, ask.report_by, ob.dueAt].filter((one): one is number => one != null));
  if (at <= now) return; // 期限已经到了，不能再悄悄往后放。
  core.todos.postpone(ask.id, ask.question_rev, at, "主人说晚点再安排，还没同意动手。到时核对进展，要他定时间再问一次");
  linkMatter(db, matterId, { type: DEFERRED, entityId: String(sourceId), role: ob.id, fromRev: rev });
  core.journal.add("mark", { text: `${DEFERRED}:T${ask.id}:${ask.question_rev}`, turn: turn.id, status: JSON.stringify({ sourceId, matterId, rev, obligationId: ob.id }) });
  return `。主人要晚点再安排，T${ask.id} 不再问他时间，到点再核对，这一项已收起，不用再 save_todo 或 resolve；还没同意动手`;
}
