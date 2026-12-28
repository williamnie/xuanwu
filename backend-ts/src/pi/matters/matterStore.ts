/**
 * v0.4.0 M1 T1（docs/v0.4.0-m1-design.md D1）：Matter 的读写。
 * 只依赖数据库和几个叶子模块。归并规则（D2）、主 Pi 运行时（D3）建在它上面。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { restoreExactRefs } from "../inbox/exactRefs.ts";
import { openActions, unreturnedActions } from "../actions/actionReturns.ts";
import { settleClosedMatter } from "./matterClose.ts";
import { OWNER_STOPPED_SQL } from "./matterEventKinds.ts";
import { matterConversationId, matterSession } from "./matterSessionStore.ts";
import { abortMatterTurns, activeMatterTurns, markTurnClosedOwnMatter } from "./matterTurns.ts";

export { OWNER_STOPPED_SQL };
export const MATTER_STATUSES = ["open", "in_progress", "waiting_user", "waiting_others", "done", "dropped"] as const;
export type MatterStatus = typeof MATTER_STATUSES[number];
export const MATTER_LINK_ROLES = ["origin", "context", "execution", "draft", "evidence"] as const;
export type MatterLinkRole = typeof MATTER_LINK_ROLES[number];
/** 这几类事件说明事实变了：挂着的草稿在同一事务里标为过期（D6）。 */
export const STALING_EVENT_KINDS = ["issue_accepted", "issue_failed", "fact_changed", "new_message"] as const;

export type Matter = {
  id: number; title: string; project_id: string; status: MatterStatus; origin_kind: string; origin_ref: string;
  waiting_person_key: string; waiting_topic: string; follow_up_after: string;
  redispatch_count: number; merged_into: number; created_at: string; updated_at: string; closed_at: string;
};
export type MatterIntent = {
  id: number; matter_id: number; kind: "original" | "owner_amendment"; requester: string; raw_quote: string;
  done_criteria: string[]; source_ref: string; created_at: string;
};
export type MatterLink = {
  id: number; matter_id: number; entity_type: string; entity_id: string; role: MatterLinkRole;
  stale_at: string; stale_reason: string; created_at: string;
};
export type MatterEvent = {
  id: number; matter_id: number; kind: string; dedupe_key: string; payload: Record<string, unknown>;
  needs_decision: boolean; decision_outcome: "pending" | "decided" | "fallback" | "none"; decided_at: string; created_at: string;
};
export type MatterView = Matter & { intents: MatterIntent[]; links: MatterLink[]; events: MatterEvent[] };

export class MatterError extends Error {}

const nowIso = (now?: Date) => (now ?? new Date()).toISOString();
export const isClosedStatus = (status: MatterStatus | undefined): boolean => status === "done" || status === "dropped";

export function createMatter(db: RunnerDatabase, input: {
  title: string; originKind: string; originRef?: string; projectId?: string; status?: MatterStatus; now?: Date;
}): Matter {
  const title = restoreExactRefs(db, input.title.trim());
  if (!title) throw new MatterError("matter title is required");
  const at = nowIso(input.now);
  const row = db.sqlite.query<{ id: number }, [string, string, string, string, string, string, string]>(
    `insert into matters (title, project_id, status, origin_kind, origin_ref, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?) returning id`
  ).get(title, input.projectId ?? "", input.status ?? "open", input.originKind, input.originRef ?? "", at, at);
  return getMatter(db, row!.id)!;
}

export function getMatter(db: RunnerDatabase, id: number): Matter | null {
  return db.sqlite.query<Matter, [number]>("select * from matters where id = ?").get(id) ?? null;
}

/** 主人叫停后，只有主人明确追加要求才能恢复。普通的 dropped 不等于主人叫停。 */
export function ownerStopped(db: RunnerDatabase, id: number): boolean {
  const matterId = resolveMatterId(db, id);
  return Boolean(db.sqlite.query("select 1 from matters m where m.id=? and " + OWNER_STOPPED_SQL).get(matterId));
}

/** 跟着 merged_into 走到最终那件事。 */
export function resolveMatterId(db: RunnerDatabase, id: number): number {
  const seen = new Set<number>();
  let current = id;
  for (;;) {
    if (seen.has(current)) throw new MatterError(`matter merge cycle at ${current}`);
    seen.add(current);
    const next = db.sqlite.query<{ merged_into: number }, [number]>("select merged_into from matters where id = ?").get(current);
    if (!next) throw new MatterError(`matter ${current} not found`);
    if (next.merged_into === 0) return current;
    current = next.merged_into;
  }
}

/** 回合仍由原编号收尾。调度、合并时按合并后的编号判断占用。 */
export function runningMatterIds(db: RunnerDatabase): Set<number> {
  return new Set([...activeMatterTurns(db).keys()].map(id => resolveMatterId(db, id)));
}

/**
 * 写入意图。原话必须能在来源消息里逐字找到，找不到返回 null（不写，好过写一句模型改写过的话）。
 * 小北本人的纠正（owner_amendment）会把补派计数清零：新意图、新额度（D5）。
 */
export function addMatterIntent(db: RunnerDatabase, input: {
  matterId: number; kind: "original" | "owner_amendment"; requester: string; rawQuote: string; sourceText: string;
  doneCriteria?: string[]; sourceRef?: string; now?: Date;
}): MatterIntent | null {
  const quote = input.rawQuote.trim();
  if (!quote || !input.sourceText.includes(quote)) return null;
  if (input.kind === "owner_amendment" && input.requester !== "owner") throw new MatterError("only the owner can amend an intent");
  const matterId = resolveMatterId(db, input.matterId);
  const at = nowIso(input.now);
  const criteria = (input.doneCriteria ?? []).map((item) => item.trim()).filter(Boolean);
  return db.sqlite.transaction(() => {
    const row = db.sqlite.query<{ id: number }, [number, string, string, string, string, string, string]>(
      `insert into matter_intents (matter_id, kind, requester, raw_quote, done_criteria_json, source_ref, created_at)
       values (?, ?, ?, ?, ?, ?, ?) returning id`
    ).get(matterId, input.kind, input.requester, quote, JSON.stringify(criteria), input.sourceRef ?? "", at);
    if (input.kind === "owner_amendment") {
      db.sqlite.run("update matters set redispatch_count = 0, updated_at = ? where id = ?", [at, matterId]);
    }
    return intentRow(db.sqlite.query<IntentRow, [number]>("select * from matter_intents where id = ?").get(row!.id)!);
  })();
}

/**
 * 挂靠一个实体。实体已属于同一件事时原样返回；属于别的事时报错（合并请用 mergeMatters）。
 */
export function linkEntity(db: RunnerDatabase, input: {
  matterId: number; entityType: string; entityId: string | number; role: MatterLinkRole; now?: Date;
}): MatterLink {
  const matterId = resolveMatterId(db, input.matterId);
  const entityId = String(input.entityId);
  const existing = findLink(db, input.entityType, entityId);
  if (existing) {
    if (existing.matter_id !== matterId) throw new MatterError(`${input.entityType}:${entityId} already belongs to matter ${existing.matter_id}`);
    return existing;
  }
  const at = nowIso(input.now);
  db.sqlite.run("insert into matter_links (matter_id, entity_type, entity_id, role, created_at) values (?, ?, ?, ?, ?)",
    [matterId, input.entityType, entityId, input.role, at]);
  db.sqlite.run("update matters set updated_at = ? where id = ?", [at, matterId]);
  return findLink(db, input.entityType, entityId)!;
}

export function findLink(db: RunnerDatabase, entityType: string, entityId: string | number): MatterLink | null {
  return db.sqlite.query<MatterLink, [string, string]>("select * from matter_links where entity_type = ? and entity_id = ?")
    .get(entityType, String(entityId)) ?? null;
}

/** 实体属于哪件事（顺着合并走到最终那件）；不属于任何事返回 null。 */
export function matterForEntity(db: RunnerDatabase, entityType: string, entityId: string | number): number | null {
  const link = findLink(db, entityType, entityId);
  return link ? resolveMatterId(db, link.matter_id) : null;
}

/**
 * 追加事件。dedupe_key 已存在时不重复写，返回 inserted=false（验收重试、重放不会反复唤醒主 Pi）。
 * 事实变化类事件在同一事务里把挂着的草稿标为过期：主 Pi 还没来得及重写时，发送也会被拦下。
 * 结掉的事收到还要人看的变化（派出去的任务交了结果、对方又来了消息）时明确重新打开，记下原来的状态（reopened_from）；
 * 主人叫停的不打开，只留记录。所以结掉的事名下不会有待决事件（只有还在跑的回合手上那几条，等它自己收尾）。
 */
export function appendMatterEvent(db: RunnerDatabase, input: {
  matterId: number; kind: string; dedupeKey: string; payload?: Record<string, unknown>; needsDecision?: boolean; now?: Date;
}): { event: MatterEvent; inserted: boolean; staled: number } {
  const dedupeKey = input.dedupeKey.trim();
  if (!dedupeKey) throw new MatterError("matter event dedupe_key is required");
  return db.sqlite.transaction(() => {
    const existing = db.sqlite.query<EventRow, [string]>("select * from matter_events where dedupe_key = ?").get(dedupeKey);
    if (existing) return { event: eventRow(existing), inserted: false, staled: 0 };
    const matterId = resolveMatterId(db, input.matterId);
    const at = nowIso(input.now);
    const needs = input.needsDecision === true && (input.kind === "owner_amended" || !ownerStopped(db, matterId));
    const before = getMatter(db, matterId)!.status;
    const reopens = needs && isClosedStatus(before);
    const payload = reopens ? { ...input.payload, reopened_from: before } : input.payload ?? {};
    const row = db.sqlite.query<{ id: number }, [number, string, string, string, number, string, string]>(
      `insert into matter_events (matter_id, kind, dedupe_key, payload_json, needs_decision, decision_outcome, created_at)
       values (?, ?, ?, ?, ?, ?, ?) returning id`
    ).get(matterId, input.kind, dedupeKey, JSON.stringify(payload), needs ? 1 : 0, needs ? "pending" : "none", at);
    if (reopens) db.sqlite.run("update matters set status = 'open', closed_at = '' where id = ?", [matterId]);
    let staled = 0;
    if ((STALING_EVENT_KINDS as readonly string[]).includes(input.kind)) {
      staled = db.sqlite.run(
        "update matter_links set stale_at = ?, stale_reason = ? where matter_id = ? and role = 'draft' and stale_at = ''",
        [at, input.kind, matterId]
      ).changes;
    }
    db.sqlite.run("update matters set updated_at = ? where id = ?", [at, matterId]);
    return { event: eventRow(db.sqlite.query<EventRow, [number]>("select * from matter_events where id = ?").get(row!.id)!), inserted: true, staled };
  })();
}

/** 待主 Pi 决定的事件，按先后。 */
export function pendingMatterEvents(db: RunnerDatabase, limit = 50): MatterEvent[] {
  return db.sqlite.query<EventRow, [number]>(
    "select * from matter_events where needs_decision = 1 and decision_outcome = 'pending' order by id limit ?"
  ).all(limit).map(eventRow);
}

/** 记下事件的处理结果：decided = 主 Pi 实际调了工具；fallback = 代码按保守默认收尾。 */
export function settleMatterEvent(db: RunnerDatabase, eventId: number, outcome: "decided" | "fallback", now?: Date): boolean {
  return db.sqlite.run(
    "update matter_events set decision_outcome = ?, decided_at = ? where id = ? and decision_outcome = 'pending'",
    [outcome, nowIso(now), eventId]
  ).changes > 0;
}

/** 草稿已被主人批准发送或拒绝作废时，结掉还在等后台回合的 draft_created 待决事件，避免延迟提醒“待确认发送”。 */
export function settleDraftCreatedEvents(db: RunnerDatabase, draftId: string | number, now?: Date): number {
  const id = String(draftId).trim();
  if (!id) return 0;
  return db.sqlite.run(
    "update matter_events set decision_outcome = 'decided', decided_at = ? where kind = 'draft_created' and dedupe_key = ? and needs_decision = 1 and decision_outcome = 'pending'",
    [nowIso(now), `draft_created:${id}`]
  ).changes;
}

/**
 * 回复草稿被关掉时在事项里记一条：和之后的提问、状态、消息谁先谁后，按事件编号比，同一毫秒也分得清。
 * 一份草稿只记第一次。还没挂到事项上的不记，那时只能比时间。
 */
export const DRAFT_CLOSED_EVENT = "draft_closed";
export function recordDraftClosed(db: RunnerDatabase, draftId: string): void {
  const link = findLink(db, "pi_action_proposal", draftId);
  if (link?.role !== "draft") return;
  appendMatterEvent(db, { matterId: link.matter_id, kind: DRAFT_CLOSED_EVENT, dedupeKey: `${DRAFT_CLOSED_EVENT}:${draftId}`, payload: { entity_type: "pi_action_proposal", entity_id: draftId } });
}

/** 草稿的过期标记：发送前检查用。 */
export function draftStaleness(db: RunnerDatabase, entityType: string, entityId: string | number): { stale: boolean; reason: string } {
  const link = findLink(db, entityType, entityId);
  return link && link.role === "draft" && link.stale_at !== "" ? { stale: true, reason: link.stale_reason } : { stale: false, reason: "" };
}

/** 草稿重写后清掉过期标记。 */
export function clearDraftStale(db: RunnerDatabase, entityType: string, entityId: string | number): boolean {
  return db.sqlite.run("update matter_links set stale_at = '', stale_reason = '' where entity_type = ? and entity_id = ? and role = 'draft'",
    [entityType, String(entityId)]).changes > 0;
}

export type StatusChange = {
  /** 明确要把结掉的事重新打开。不带就不行：后台回合拿着旧事实做的决定不能顺手把它翻出来。 */
  reopen?: boolean;
  /**
   * 结掉时正在跑的回合怎么办。默认停下；self = 就是这个回合自己结的，让它把话说完，但不能再动手做别的；
   * keep = 按事实对齐的状态（主人自己回了对方），手上没做完的活照旧。
   */
  turn?: "self" | "keep";
};

/** 改状态只走这里。结掉时把待决事件、没点的授权、问主人的卡一起收尾（matterClose.ts）。 */
export function setMatterStatus(db: RunnerDatabase, id: number, status: MatterStatus, now?: Date, change: StatusChange = {}): Matter {
  const matterId = resolveMatterId(db, id);
  const at = nowIso(now);
  if (status !== "dropped" && ownerStopped(db, matterId)) throw new MatterError("owner stopped this matter");
  const closing = isClosedStatus(status);
  if (!closing && !change.reopen && isClosedStatus(getMatter(db, matterId)?.status)) {
    throw new MatterError("this matter is already closed; only the owner or a new change can reopen it");
  }
  db.sqlite.transaction(() => {
    db.sqlite.run("update matters set status = ?, closed_at = ?, updated_at = ? where id = ?", [status, closing ? at : "", at, matterId]);
    if (!closing) return;
    const family = mergedFamily(db, matterId);
    const running = change.turn ? family.filter((member) => activeMatterTurns(db).has(member)) : [];
    settleClosedMatter(db, family, new Date(at), Math.max(0, ...running.map((member) => matterSession(db, member).seen_event_id)));
    if (change.turn === "self") markTurnClosedOwnMatter(db, family);
    else if (change.turn !== "keep") abortMatterTurns(db, family, () => isClosedStatus(getMatter(db, matterId)?.status));
  })();
  return getMatter(db, matterId)!;
}

/** 这件事自己的会话还没看到的待决事件。回合要结案时先看有没有，不能把没看过的消息一起结掉。 */
export function unseenMatterEvents(db: RunnerDatabase, id: number): number[] {
  const matterId = resolveMatterId(db, id);
  return db.sqlite.query<{ id: number }, [number, number]>(
    "select id from matter_events where matter_id = ? and needs_decision = 1 and decision_outcome = 'pending' and id > ? order by id"
  ).all(matterId, matterSession(db, matterId).seen_event_id).map((row) => row.id);
}

/** 补派一次，计数加一；已到上限（D5：1 次）时拒绝，只能问小北。 */
export const MATTER_REDISPATCH_LIMIT = 1;
export function claimRedispatch(db: RunnerDatabase, id: number, now?: Date): boolean {
  const matterId = resolveMatterId(db, id);
  return db.sqlite.run("update matters set redispatch_count = redispatch_count + 1, updated_at = ? where id = ? and redispatch_count < ?",
    [nowIso(now), matterId, MATTER_REDISPATCH_LIMIT]).changes > 0;
}

/**
 * 合并时记下两边当时各自的账。past 是被并的那件的：做完或取消的任务、关掉的卡，它的提问、状态和主人的答复，还有没处理完的事件；
 * kept 是留下的这件已经有了下落的任务和卡；from_live 是被并的那件当时还在办。
 */
export const MERGED_HISTORY_EVENT = "merged_history";
const STATUS_WORD_KINDS = ["asked_user", "waited_reply", "status_set", "status_synced", "owner_status", "dispatch_proposed", "closed", "handled_elsewhere"];

/**
 * 把 from 并进 into：links 和事件迁过去，意图留在原处（只增不改），读视图时顺着 merged_into 带上。
 * into 的状态不变：from 在合并之前的下落只作记录，不替 into 结案或作废，之后发生的才算；from 还在办的，into 之前的下落
 * 也不能替它结案或作废（matterStatusSync.ts）。
 * 例外：into 已经结了，from 却还有会话没看过的变化或没回来的动作：重新打开，不然那些活就没有人接着办了。
 * 合并前主人的答复也只算给当时那件事的消息（matterOwnerAnswers.ts）。业务代码走 matterLinking.ts 的 mergeSettledMatter。
 */
export function mergeMatters(db: RunnerDatabase, fromId: number, intoId: number, now?: Date): Matter {
  const from = resolveMatterId(db, fromId);
  const into = resolveMatterId(db, intoId);
  if (from === into) throw new MatterError("cannot merge a matter into itself");
  const running = runningMatterIds(db);
  if (running.has(from) && running.has(into)) throw new MatterError("两件事都在办，等其中一件停下来再合并");
  const at = nowIso(now);
  db.sqlite.transaction(() => {
    const endedRefs = db.sqlite.query<{ ref: string }, [number, string, number]>(`
      select l.entity_type || ':' || l.entity_id as ref from matter_links l
      left join issues i on l.entity_type = 'issue' and l.entity_id = cast(i.id as text)
      left join pi_action_proposals p on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
      where l.matter_id = ?1 and (i.status in ('done', 'cancelled') or p.status = 'rejected')
      union all select 'matter_event:' || id from matter_events where matter_id = ?1
        and (kind in (select value from json_each(?2)) or (?3 = 1 and needs_decision = 1 and decision_outcome = 'pending'))
    `);
    const past = endedRefs.all(from, JSON.stringify(STATUS_WORD_KINDS), 1).map((row) => row.ref);
    const kept = endedRefs.all(into, JSON.stringify(["handled_elsewhere"]), 0).map((row) => row.ref);
    const fromLive = !isClosedStatus(getMatter(db, from)!.status);
    const leftOver = unseenMatterEvents(db, from).length > 0 || mergedFamily(db, from).some((member) => {
      const conversationId = matterConversationId(member);
      return openActions(db, conversationId).length > 0 || unreturnedActions(db, { conversationId, now }).length > 0;
    });
    db.sqlite.run("update matter_links set matter_id = ? where matter_id = ?", [into, from]);
    db.sqlite.run("update matter_events set matter_id = ? where matter_id = ?", [into, from]);
    db.sqlite.run("update matters set merged_into = ?, updated_at = ? where id = ?", [into, at, from]);
    db.sqlite.run(`update matters set redispatch_count = max(redispatch_count, (select redispatch_count from matters where id = ?)),
      updated_at = ? where id = ?`, [from, at, into]);
    if (isClosedStatus(getMatter(db, into)!.status)) {
      if (leftOver && !ownerStopped(db, into)) db.sqlite.run("update matters set status = 'open', closed_at = '' where id = ?", [into]);
      else settleClosedMatter(db, mergedFamily(db, into), new Date(at));
    }
    if (past.length + kept.length === 0) return;
    const issueEventId = db.sqlite.query<{ id: number }, []>("select coalesce(max(id), 0) as id from issue_events").get()!.id;
    appendMatterEvent(db, { matterId: into, kind: MERGED_HISTORY_EVENT, dedupeKey: `${MERGED_HISTORY_EVENT}:${from}`,
      payload: { from, from_live: fromLive, past, kept, issue_event_id: issueEventId }, now });
  })();
  return getMatter(db, into)!;
}

/** 一件事的全貌：意图（含被并入的那些事的意图）、挂靠实体、最近的事件。 */
export function readMatterView(db: RunnerDatabase, id: number, eventLimit = 50): MatterView | null {
  const matterId = resolveMatterId(db, id);
  const matter = getMatter(db, matterId);
  if (!matter) return null;
  const ids = mergedFamily(db, matterId);
  const marks = ids.map(() => "?").join(",");
  const intents = db.sqlite.query<IntentRow, number[]>(`select * from matter_intents where matter_id in (${marks}) order by id`).all(...ids).map(intentRow);
  const links = db.sqlite.query<MatterLink, [number]>("select * from matter_links where matter_id = ? order by id").all(matterId);
  const events = db.sqlite.query<EventRow, [number, number]>("select * from matter_events where matter_id = ? order by id desc limit ?")
    .all(matterId, eventLimit).map(eventRow).reverse();
  return { ...matter, intents, links, events };
}

/** 未结的事（不含已被合并的），最近更新在前。 */
export function listMatters(db: RunnerDatabase, input: { open?: boolean; limit?: number; projectId?: string } = {}): Matter[] {
  const where = ["merged_into = 0"];
  const args: Array<string | number> = [];
  if (input.open !== false) where.push("status not in ('done', 'dropped')");
  if (input.projectId !== undefined) { where.push("project_id = ?"); args.push(input.projectId); }
  args.push(Math.min(Math.max(input.limit ?? 50, 1), 500));
  return db.sqlite.query<Matter, Array<string | number>>(`select * from matters where ${where.join(" and ")} order by updated_at desc, id desc limit ?`).all(...args);
}

/** 这件事和一层层并进来的那些事。 */
export function mergedFamily(db: RunnerDatabase, rootId: number): number[] {
  const ids = [rootId];
  for (let index = 0; index < ids.length; index += 1) {
    for (const row of db.sqlite.query<{ id: number }, [number]>("select id from matters where merged_into = ?").all(ids[index])) {
      if (!ids.includes(row.id)) ids.push(row.id);
    }
  }
  return ids;
}

type IntentRow = Omit<MatterIntent, "done_criteria"> & { done_criteria_json: string };
type EventRow = Omit<MatterEvent, "payload" | "needs_decision"> & { payload_json: string; needs_decision: number };

function intentRow(row: IntentRow): MatterIntent {
  const { done_criteria_json, ...rest } = row;
  return { ...rest, done_criteria: parseArray(done_criteria_json) };
}
function eventRow(row: EventRow): MatterEvent {
  const { payload_json, needs_decision, ...rest } = row;
  return { ...rest, needs_decision: needs_decision === 1, payload: parseObject(payload_json) };
}
function parseArray(text: string): string[] {
  try { const value = JSON.parse(text) as unknown; return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }
  catch { return []; }
}
function parseObject(text: string): Record<string, unknown> {
  try { const value = JSON.parse(text) as unknown; return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
  catch { return {}; }
}
