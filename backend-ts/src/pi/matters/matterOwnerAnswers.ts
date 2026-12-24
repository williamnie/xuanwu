/**
 * 事项会话这一回合看到的消息，主人是不是都已经自己回过了（ADR-XW-0104 §4）。回过的，再问主人、再改状态都是拿旧事实做的决定。
 *
 * 按主人那句话真正说出来的时间和对象算，不按记录的先后：旧回合晚到的重复草稿也会把同一句回复再记一次，不能因此算成答了更新的问题；
 * 群里写明回 Alice 的，不算回了 Bob。也不看事项现在的状态：之后可能又来了新消息，那是下一个回合的事。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { repliesToSomeoneElse } from "../inbox/selfReplyAddressee.ts";
import { DISPATCH_PROPOSED_EVENT, MATTER_ENTRUSTED_EVENT } from "./entrustedMatter.ts";
import { matterSession } from "./matterSessionStore.ts";
import { getMatter, resolveMatterId } from "./matterStore.ts";

/** 同事发来消息引起的待决事件；别的（主人的补充、执行结果……）是另外的活，主人回了对方也不算办完。 */
const MESSAGE_EVENT_KINDS = ["new_message", "waited_reply", MATTER_ENTRUSTED_EVENT];
const DISPATCHED_EVENT_KINDS = [DISPATCH_PROPOSED_EVENT, "owner_dispatched", "redispatched"];

type SeenEvent = { id: number; kind: string; event_id: number | null; refs: string | null; draft_id: string | null };
type Message = { chat: number; sender: string; actor: string; at: string; grouped: number };
type Answer = { proposal_id: string; evidence: string; chat: number | null; event_id: number; recorded_at: string; replied_at: string | null };

/** 看过更新的消息、主人没回的人、别的待决事件，或者手上还有别的活，就不算，照常办。 */
export function answeredByOwner(db: RunnerDatabase, matterId: number): boolean {
  const matter = getMatter(db, resolveMatterId(db, matterId));
  if (!matter) return false;
  const answers = ownerAnswers(db, matter.id);
  if (answers.length === 0) return false;
  const seen = db.sqlite.query<SeenEvent, [number, number]>(`
    select id, kind, json_extract(payload_json, '$.event_id') as event_id, json_extract(payload_json, '$.evidence_refs') as refs, json_extract(payload_json, '$.draft_id') as draft_id
    from matter_events where matter_id = ? and needs_decision = 1 and decision_outcome = 'pending' and id <= ?
  `).all(matter.id, matterSession(db, matter.id).seen_event_id);
  // 不是被消息叫醒的（比如到点跟进）：只有已经结了的事才不去翻。
  if (seen.length === 0) return matter.status === "done" || matter.status === "dropped";
  if (!seen.every((event) => settled(db, event, answers))) return false;
  // 同一句回复可能记了几次，从第一次记下时算起。
  const firstRecorded = (answer: Answer) => answers.filter((other) => other === answer || (other.replied_at !== null && other.replied_at === answer.replied_at))
    .map((other) => other.recorded_at).sort()[0]!;
  return !hasOtherWork(db, matter.id, answers.map(firstRecorded).sort().at(-1)!);
}

function ownerAnswers(db: RunnerDatabase, matterId: number): Answer[] {
  return db.sqlite.query<Answer, [number]>(`
    select p.id as proposal_id, p.evidence_refs_json as evidence, json_extract(p.actions_json, '$[0].payload.inbox_chat_id') as chat,
      min(e.id) as event_id, min(e.created_at) as recorded_at, max(json_extract(e.payload_json, '$.replied_at')) as replied_at
    from matter_events e
    join pi_action_proposals p on p.id = json_extract(e.payload_json, '$.entity_id') and json_extract(e.payload_json, '$.entity_type') = 'pi_action_proposal'
    where e.matter_id = ? and (e.kind = 'handled_elsewhere' or (e.kind = 'status_synced' and p.resolution = 'handled_by_user'))
    group by p.id
  `).all(matterId);
}

function settled(db: RunnerDatabase, event: SeenEvent, answers: Answer[]): boolean {
  if (event.kind === "draft_created") return answers.some((answer) => answer.proposal_id === event.draft_id);
  if (!MESSAGE_EVENT_KINDS.includes(event.kind)) return false;
  const refs = event.event_id ? JSON.stringify([`external_event:${event.event_id}`]) : event.refs ?? "[]";
  const messages = messagesOf(db, refs);
  return messages.length > 0 && messages.length === new Set(JSON.parse(refs) as unknown[]).size
    && messages.every((message) => answers.some((answer) => covers(db, answer, message, event.id)));
}

function messagesOf(db: RunnerDatabase, refs: string): Message[] {
  return db.sqlite.query<Message, [string]>(`
    select x.inbox_chat_id as chat, x.sender_key as sender, x.actor, x.occurred_at as at, c.chat_type = 'group' as grouped
    from external_events x join inbox_chats c on c.id = x.inbox_chat_id
    where x.id in (select cast(substr(value, 16) as integer) from json_each(?) where value like 'external_event:%')
  `).all(refs);
}

function covers(db: RunnerDatabase, answer: Answer, message: Message, eventId: number): boolean {
  if (answer.chat && answer.chat !== message.chat) return false;
  if (answer.replied_at) {
    if (!(Date.parse(answer.replied_at) > Date.parse(message.at))) return false;
    return !message.grouped || db.sqlite.query<{ content: string; actor: string }, [number, string]>(
      "select content, actor from external_events where inbox_chat_id = ? and is_self = 1 and julianday(occurred_at) = julianday(?)"
    ).all(message.chat, answer.replied_at).some((reply) => !repliesToSomeoneElse(reply, [message.actor]));
  }
  // 在卡片上点了「已处理」这类：没有那句回复可对，只算卡片依据的那个人、在这之前说的话。
  const evidence = messagesOf(db, answer.evidence);
  return answer.event_id > eventId && (evidence.length === 0 || evidence.some((item) => item.chat === message.chat && item.sender === message.sender));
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
