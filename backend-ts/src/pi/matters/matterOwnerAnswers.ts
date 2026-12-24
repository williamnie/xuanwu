/**
 * 事项会话这一回合看到的消息，主人是不是都已经自己回过了（ADR-XW-0104 §4）。回过的，再问主人、再改状态都是拿旧事实做的决定。
 *
 * 按主人那句话真正说出来的时间和对象算，不按记录的先后：旧回合晚到的重复草稿也会把同一句回复再记一次，不能因此算成答了更新的问题；
 * 群里写明回 Alice 的，不算回了 Bob。合并之前的答复只算给当时那件事的消息：另一件事里的问题，主人那时并没有答。也不看事项现在的状态：之后可能又来了新消息，那是下一个回合的事。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { repliesToSomeoneElse } from "../inbox/selfReplyAddressee.ts";
import { DISPATCH_PROPOSED_EVENT, MATTER_ENTRUSTED_EVENT } from "./matterEventKinds.ts";
import { matterSession } from "./matterSessionStore.ts";
import { DRAFT_CLOSED_EVENT, getMatter, MERGED_HISTORY_EVENT, resolveMatterId } from "./matterStore.ts";

/** 同事发来消息引起的待决事件；别的（主人的补充、执行结果……）是另外的活，主人回了对方也不算办完。 */
const MESSAGE_EVENT_KINDS = ["new_message", "waited_reply", MATTER_ENTRUSTED_EVENT];
const CARD_REF = "pi_action_proposal:";
const DISPATCHED_EVENT_KINDS = [DISPATCH_PROPOSED_EVENT, "owner_dispatched", "redispatched"];

type SeenEvent = { id: number; kind: string; created_at: string; event_id: number | null; refs: string | null; draft_id: string | null };
type Message = { id: number; chat: number; sender: string; actor: string; at: string; grouped: number };
/**
 * event_id 是答复那一刻的事件。合并时已经关了的卡，closed_by 是最早那次合并：同步补记的状态事件说不清卡是几时关的，只认关卡时记的
 * draft_closed；没有的（当时还没挂上，或不是草稿）event_id 为 null，按关卡时间 recorded_at 算。
 */
type Answer = { proposal_id: string; evidence: string; chat: number | null; event_id: number | null; recorded_at: string; replied_at: string | null; closed_by: number | null };
/** past、kept 见 matterStore.ts 的 MERGED_HISTORY_EVENT。 */
type Merge = { id: number; past: Set<string>; kept: Set<string> };

/** 看过更新的消息、主人没回的人、别的待决事件，或者手上还有别的活，就不算，照常办。 */
export function answeredByOwner(db: RunnerDatabase, matterId: number): boolean {
  const matter = getMatter(db, resolveMatterId(db, matterId));
  if (!matter) return false;
  const merges = mergesInto(db, matter.id);
  const recorded = ownerAnswers(db, matter.id, merges);
  if (recorded.length === 0) return false;
  const seen = pendingEvents(db, matter.id, matterSession(db, matter.id).seen_event_id);
  // 不是被消息叫醒的（比如到点跟进）：只有已经结了的事才不去翻。
  if (seen.length === 0) return matter.status === "done" || matter.status === "dropped";
  const answers = recorded.filter((answer) => seen.some((event) => togetherThen(merges, answer, event)));
  if (!seen.every((event) => settled(db, event, answers.filter((answer) => togetherThen(merges, answer, event))))) return false;
  // 同一句回复可能记了几次，从第一次记下时算起。
  const firstRecorded = (answer: Answer) => answers.filter((other) => other === answer || (other.replied_at !== null && other.replied_at === answer.replied_at))
    .map((other) => other.recorded_at).sort()[0]!;
  return !hasOtherWork(db, matter.id, answers.map(firstRecorded).sort().at(-1)!);
}

/** 名下的待决事件（看没看过都算）是不是都已经由主人自己答了。没有待决事件也算。程序对齐状态时用它决定能不能结案。 */
export function pendingAnsweredByOwner(db: RunnerDatabase, matterId: number): boolean {
  const pending = pendingEvents(db, matterId, Number.MAX_SAFE_INTEGER);
  if (pending.length === 0) return true;
  const merges = mergesInto(db, matterId);
  // 主人刚在卡片上点了「已处理」：这时还没来得及记进事项，直接看挂在这件事上的卡。
  const handled = db.sqlite.query<{ id: string }, [number]>(`
    select p.id from matter_links l join pi_action_proposals p on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
    where l.matter_id = ? and p.resolution = 'handled_by_user'
  `).all(matterId).map((row) => row.id);
  const answers = ownerAnswers(db, matterId, merges, handled);
  return pending.every((event) => settled(db, event, answers.filter((answer) => togetherThen(merges, answer, event))));
}

function pendingEvents(db: RunnerDatabase, matterId: number, upTo: number): SeenEvent[] {
  return db.sqlite.query<SeenEvent, [number, number]>(`
    select id, kind, created_at, json_extract(payload_json, '$.event_id') as event_id, json_extract(payload_json, '$.evidence_refs') as refs, json_extract(payload_json, '$.draft_id') as draft_id
    from matter_events where matter_id = ? and needs_decision = 1 and decision_outcome = 'pending' and id <= ?
  `).all(matterId, upTo);
}

function mergesInto(db: RunnerDatabase, matterId: number): Merge[] {
  return db.sqlite.query<{ id: number; past: string; kept: string }, [number, string]>(
    "select id, json_extract(payload_json, '$.past') as past, json_extract(payload_json, '$.kept') as kept from matter_events where matter_id = ? and kind = ? order by id"
  ).all(matterId, MERGED_HISTORY_EVENT).map((row) => ({ id: row.id, past: new Set(JSON.parse(row.past) as string[]), kept: new Set(JSON.parse(row.kept) as string[]) }));
}

/** 答复和消息都在某次合并之前的，要当时就在同一件事里；合并之后的答复，两边的消息都算。合并时已经关了的卡，答不了合并之后才来的消息。 */
function togetherThen(merges: Merge[], answer: Answer, event: SeenEvent): boolean {
  if (answer.closed_by !== null && event.id > answer.closed_by) return false;
  const card = CARD_REF + answer.proposal_id;
  return merges.every(({ id, past, kept }) => {
    const fromSource = past.has(card) || (answer.event_id !== null && past.has(`matter_event:${answer.event_id}`));
    const before = fromSource || kept.has(card) || (answer.event_id !== null && answer.event_id < id);
    return !before || event.id > id || fromSource === past.has(`matter_event:${event.id}`);
  });
}

function ownerAnswers(db: RunnerDatabase, matterId: number, merges: Merge[], handled: string[] = []): Answer[] {
  const cards = [...handled, ...merges.flatMap((merge) => [...merge.past, ...merge.kept]).filter((ref) => ref.startsWith(CARD_REF)).map((ref) => ref.slice(CARD_REF.length))];
  return db.sqlite.query<Answer & { closed_at: string; closed_event: number | null }, [number, string, string]>(`
    with said as (
      select json_extract(payload_json, '$.entity_id') as card, kind, id, created_at, json_extract(payload_json, '$.replied_at') as replied_at
      from matter_events where matter_id = ? and kind in ('handled_elsewhere', 'status_synced') and json_extract(payload_json, '$.entity_type') = 'pi_action_proposal'
    )
    select p.id as proposal_id, p.evidence_refs_json as evidence, json_extract(p.actions_json, '$[0].payload.inbox_chat_id') as chat, p.updated_at as closed_at,
      (select c.id from matter_events c where c.dedupe_key = ? || ':' || p.id) as closed_event, min(said.id) as event_id, coalesce(min(said.created_at), p.updated_at) as recorded_at, max(said.replied_at) as replied_at, null as closed_by
    from pi_action_proposals p left join said on said.card = p.id and (said.kind = 'handled_elsewhere' or p.resolution = 'handled_by_user')
    where said.id is not null or (p.resolution = 'handled_by_user' and p.id in (select value from json_each(?)))
    group by p.id
  `).all(matterId, DRAFT_CLOSED_EVENT, JSON.stringify(cards)).map(({ closed_at, closed_event, ...answer }) => {
    const closedBy = merges.find((merge) => merge.past.has(CARD_REF + answer.proposal_id) || merge.kept.has(CARD_REF + answer.proposal_id))?.id;
    // 刚关的卡还没记进事项：先后按关卡时记的编号算，同一毫秒里记的时间分不出先后。
    if (closedBy === undefined || answer.replied_at !== null) return { ...answer, event_id: answer.event_id ?? closed_event };
    return { ...answer, event_id: closed_event, recorded_at: closed_at, closed_by: closedBy };
  });
}

function settled(db: RunnerDatabase, event: SeenEvent, answers: Answer[]): boolean {
  if (event.kind === "draft_created") return answers.some((answer) => answer.proposal_id === event.draft_id);
  if (!MESSAGE_EVENT_KINDS.includes(event.kind)) return false;
  const refs = event.event_id ? JSON.stringify([`external_event:${event.event_id}`]) : event.refs ?? "[]";
  const messages = messagesOf(db, refs);
  return messages.length > 0 && messages.length === new Set(JSON.parse(refs) as unknown[]).size
    && messages.every((message) => answers.some((answer) => covers(db, answer, message, event)));
}

function messagesOf(db: RunnerDatabase, refs: string): Message[] {
  return db.sqlite.query<Message, [string]>(`
    select x.id, x.inbox_chat_id as chat, x.sender_key as sender, x.actor, x.occurred_at as at, c.chat_type = 'group' as grouped
    from external_events x join inbox_chats c on c.id = x.inbox_chat_id
    where x.id in (select cast(substr(value, 16) as integer) from json_each(?) where value like 'external_event:%')
  `).all(refs);
}

function covers(db: RunnerDatabase, answer: Answer, message: Message, event: SeenEvent): boolean {
  if (answer.chat && answer.chat !== message.chat) return false;
  if (answer.replied_at) {
    if (!(Date.parse(answer.replied_at) > Date.parse(message.at))) return false;
    return !message.grouped || db.sqlite.query<{ content: string; actor: string }, [number, string]>(
      "select content, actor from external_events where inbox_chat_id = ? and is_self = 1 and julianday(occurred_at) = julianday(?)"
    ).all(message.chat, answer.replied_at).some((reply) => !repliesToSomeoneElse(reply, [message.actor]));
  }
  // 在卡片上点了「已处理」这类：没有那句回复可对，只算卡片依据的那个人、在这之前说的话。
  const evidence = messagesOf(db, answer.evidence);
  // 没有事件可比先后的：卡片依据的那几条算答了，别的要在主人关卡之前就记下的才算。
  if (answer.event_id === null && evidence.some((item) => item.id === message.id)) return true;
  const earlier = answer.event_id === null ? Date.parse(event.created_at) < Date.parse(answer.recorded_at) : answer.event_id > event.id;
  return earlier && (evidence.length === 0 || evidence.some((item) => item.chat === message.chat && item.sender === message.sender));
}

/** 主人回话之前就在跑的任务、等着点的任务卡，或这段会话自己派出去的：这些活主人回了话也没完。之后别人新引出来的不算。 */
function hasOtherWork(db: RunnerDatabase, matterId: number, answeredAt: string): boolean {
  return Boolean(db.sqlite.query<unknown, Array<string | number>>(`
    select 1 from matter_links l
    left join issues i on l.entity_type = 'issue' and l.entity_id = cast(i.id as text)
    left join pi_action_proposals p on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
    where l.matter_id = ? and l.role <> 'draft' and (i.status not in ('done', 'cancelled') or p.status = 'proposed')
      and (julianday(l.created_at) <= julianday(?) or exists (
        select 1 from matter_events e where e.matter_id = l.matter_id and e.kind in (${DISPATCHED_EVENT_KINDS.map(() => "?").join(",")})
          and l.entity_id in (json_extract(e.payload_json, '$.proposal_id'), cast(json_extract(e.payload_json, '$.issue_id') as text))
      )) limit 1
  `).get(matterId, answeredAt, ...DISPATCHED_EVENT_KINDS));
}
