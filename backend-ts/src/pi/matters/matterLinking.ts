/**
 * v0.4.0 M1 T2（docs/v0.4.0-m1-design.md D2）：按确定的派生关系把现有实体挂到 Matter 上，不调模型。
 *
 * 真实数据里的链条：
 * - 收件箱提案（origin=inbox）的 `issue.create` 动作执行后，`actions[].result.id` 就是建出来的 issue；
 * - 「做完了」回复草稿的提案 id 是 `inbox-completion-reply:issue:<issue id>`；
 * - 它们的 evidence_refs 都指向同一条原始消息 `external_event:<id>`：一条消息就是一件事。
 *
 * 幂等：每轮只处理窗口内还没挂靠的实体，已经挂上的原样跳过。上线时的回填就是第一轮。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import {
  addMatterIntent, appendMatterEvent, createMatter, getMatter, linkEntity, matterForEntity, mergeMatters, resolveMatterId,
  type Matter, type MatterLinkRole, type MatterStatus
} from "./matterStore.ts";

import { syncMatterStatus } from "./matterStatusSync.ts";

export const MATTER_LINK_WINDOW_DAYS = 14;
const COMPLETION_REPLY = /^inbox-completion-reply:issue:(\d+)$/;
const QUOTE_LIMIT = 2000;

type ProposalRow = { id: string; status: string; summary: string; actions_json: string; evidence_refs_json: string; target_hints_json: string; created_at: string };
type ProposalAction = {
  type?: string;
  execution_status?: string;
  result?: { id?: unknown; issues?: Array<{ issue_id?: unknown; project?: unknown }> } | null;
  payload?: { issues_preview?: Array<{ project?: unknown }> } | null;
  evidence_refs?: unknown;
};
type IssueRow = { id: number; title: string; project_id: string; status: string; created_at: string };
type EventRow = { id: number; source: string; content: string; sender_key: string; is_self: number };

export type MatterLinkSummary = { created: number; linked: number };

export function syncMatterLinks(db: RunnerDatabase, options: { now?: Date; windowDays?: number } = {}): MatterLinkSummary {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - (options.windowDays ?? MATTER_LINK_WINDOW_DAYS) * 86_400_000).toISOString();
  const summary: MatterLinkSummary = { created: 0, linked: 0 };
  db.sqlite.transaction(() => {
    linkInboxProposals(db, since, now, summary);
    linkProposalIssues(db, since, summary);
    linkLooseIssues(db, since, now, summary);
    linkCompletionReplies(db, since, summary);
    linkImReplyDrafts(db, since, summary);
    linkCommitments(db, since, now, summary);
    const active = db.sqlite.query<{ id: number }, []>(
      "select id from matters where merged_into = 0 and status not in ('done', 'dropped')"
    ).all();
    for (const matter of active) syncMatterStatus(db, matter.id, now);
  })();
  return summary;
}

/** 只给这几件事挂靠：别的事照同样的顺序认出该归谁，只记在 elsewhere 里，不写库。 */
type LinkScope = { only: Set<number>; elsewhere: Map<string, number> };
/** 每轮同步会为它新建的事项，合并时还不存在。 */
const NOT_CREATED_YET = -1;

/**
 * 合并两件事都走这里。先把两边本来就是自己的、还没轮到同步挂上的补挂上，免得合并之后才挂过来，分不清是谁的；
 * from 再按它自己对齐一次状态，看它是不是还在办。into 先不对齐：它马上要接 from 还没办完的活，这时单独看会把它作废。
 * 只写这两件，不做全量同步。
 */
export function mergeSettledMatter(db: RunnerDatabase, fromId: number, intoId: number, now = new Date()): Matter {
  return db.sqlite.transaction(() => {
    const from = resolveMatterId(db, fromId);
    const scope: LinkScope = { only: new Set([from, resolveMatterId(db, intoId)]), elsewhere: new Map() };
    const since = new Date(now.getTime() - MATTER_LINK_WINDOW_DAYS * 86_400_000).toISOString();
    const summary: MatterLinkSummary = { created: 0, linked: 0 };
    linkInboxProposals(db, since, now, summary, scope);
    linkProposalIssues(db, since, summary, scope);
    linkCompletionReplies(db, since, summary, scope);
    syncMatterStatus(db, from, now);
    return mergeMatters(db, from, intoId, now);
  })();
}

/** 收件箱提案：按原始消息归到一件事；建出来的 issue 挂为执行。 */
function linkInboxProposals(db: RunnerDatabase, since: string, now: Date, summary: MatterLinkSummary, scope?: LinkScope): void {
  const rows = db.sqlite.query<ProposalRow, [string]>(
    `select p.id, p.status, p.summary, p.actions_json, p.evidence_refs_json, p.target_hints_json, p.created_at
     from pi_action_proposals p
     left join matter_links l on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
     where p.origin = 'inbox' and p.created_at >= ? and l.id is null and p.id not like 'inbox-completion-reply:%'
     order by p.created_at, p.id`
  ).all(since);
  for (const proposal of rows) {
    const actions = parseList<ProposalAction>(proposal.actions_json);
    const eventIds = externalEventIds([...parseList<string>(proposal.evidence_refs_json), ...actions.flatMap((action) => listOf(action.evidence_refs))]);
    const issueIds = createdIssueIds(actions);
    const replyOnly = issueIds.length === 0 && actions.some((action) => action.type?.startsWith("message.reply"));
    let matterId = eventIds.map((id) => ownerOf(db, "external_event", id, scope)).find((id) => id !== null)
      ?? issueIds.map((id) => ownerOf(db, "issue", id, scope)).find((id) => id !== null) ?? null;
    if (matterId === null && ["rejected", "handled"].includes(proposal.status)) continue;
    if (matterId === null && scope) matterId = NOT_CREATED_YET;
    if (matterId === null) {
      const matter = createMatter(db, {
        title: proposal.summary || `收件箱提案 ${proposal.id}`, originKind: "inbox_proposal", originRef: proposal.id,
        projectId: projectHint(proposal.target_hints_json) || actionProjectHint(actions), status: proposalStatus(db, proposal.status, issueIds, replyOnly), now
      });
      matterId = matter.id;
      summary.created += 1;
      recordOriginalIntent(db, matterId, eventIds);
      appendMatterEvent(db, { matterId, kind: "created", dedupeKey: `matter:created:pi_action_proposal:${proposal.id}`, now });
    }
    link(db, summary, matterId, "pi_action_proposal", proposal.id, replyOnly ? "draft" : "origin", scope);
    for (const id of eventIds) link(db, summary, matterId, "external_event", id, "context", scope);
    for (const id of issueIds) link(db, summary, matterId, "issue", id, "execution", scope);
  }
}

/** 已挂靠的收件箱提案后来批准建出 issue 时，把 issue 继挂到同一件事上，避免落进 linkLooseIssues 重复建 Matter。 */
function linkProposalIssues(db: RunnerDatabase, since: string, summary: MatterLinkSummary, scope?: LinkScope): void {
  const rows = db.sqlite.query<{ id: string; actions_json: string; matter_id: number }, [string]>(
    `select p.id, p.actions_json, l.matter_id
     from pi_action_proposals p
     join matter_links l on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
     where p.origin = 'inbox' and p.status = 'approved' and p.created_at >= ? and p.id not like 'inbox-completion-reply:%'`
  ).all(since);
  for (const row of rows) {
    const actions = parseList<ProposalAction>(row.actions_json);
    const issueIds = createdIssueIds(actions);
    for (const id of issueIds) link(db, summary, row.matter_id, "issue", id, "execution", scope);
  }
}

/** 不是从收件箱来的 issue（小北在对话里交代、App 计划、定时任务）：一个 issue 一件事。 */
function linkLooseIssues(db: RunnerDatabase, since: string, now: Date, summary: MatterLinkSummary): void {
  const rows = db.sqlite.query<IssueRow, [string]>(
    `select i.id, i.title, i.project_id, i.status, i.created_at from issues i
     left join matter_links l on l.entity_type = 'issue' and l.entity_id = cast(i.id as text)
     where i.created_at >= ? and l.id is null and i.status <> 'cancelled' order by i.id`
  ).all(since);
  for (const issue of rows) createIssueMatter(db, issue, now, summary);
}

/**
 * v0.4.0 M2.8：每个 issue 都要在某件事里，验收结果才都交给大脑（大纲 §5「acceptance 降为取证员，结论交主 Pi」）。
 * 回填窗口之外的老 issue 到了验收时还没有事项，就按 linkLooseIssues 的同一规则单独建一件。
 */
export function ensureIssueMatter(db: RunnerDatabase, issue: IssueRow, now = new Date()): number {
  syncMatterLinks(db, { now });
  const existing = matterForEntity(db, "issue", issue.id);
  if (existing !== null) return existing;
  return db.sqlite.transaction(() => matterForEntity(db, "issue", issue.id) ?? createIssueMatter(db, issue, now, { created: 0, linked: 0 }))();
}

function createIssueMatter(db: RunnerDatabase, issue: IssueRow, now: Date, summary: MatterLinkSummary): number {
  const matter = createMatter(db, {
    title: issue.title, originKind: "issue", originRef: String(issue.id), projectId: issue.project_id, status: issueStatus(issue.status), now
  });
  summary.created += 1;
  link(db, summary, matter.id, "issue", issue.id, "execution");
  appendMatterEvent(db, { matterId: matter.id, kind: "created", dedupeKey: `matter:created:issue:${issue.id}`, now });
  return matter.id;
}

/** 「做完了」草稿挂到对应 issue 那件事上，事实一变就会被标为过期。 */
function linkCompletionReplies(db: RunnerDatabase, since: string, summary: MatterLinkSummary, scope?: LinkScope): void {
  const rows = db.sqlite.query<{ id: string }, [string]>(
    `select p.id from pi_action_proposals p
     left join matter_links l on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
     where p.id like 'inbox-completion-reply:issue:%' and p.created_at >= ? and l.id is null`
  ).all(since);
  for (const row of rows) {
    const issueId = Number(COMPLETION_REPLY.exec(row.id)?.[1] ?? 0);
    const matterId = issueId > 0 ? ownerOf(db, "issue", issueId, scope) : null;
    if (matterId !== null) link(db, summary, matterId, "pi_action_proposal", row.id, "draft", scope);
  }
}

/** im_reply_drafts：若派生自已挂靠的 issue 或外部消息，挂为该 Matter 的草稿。 */
function linkImReplyDrafts(db: RunnerDatabase, since: string, summary: MatterLinkSummary): void {
  const rows = db.sqlite.query<{ id: number; issue_id: number; external_event_id: number }, [string]>(
    `select d.id, d.issue_id, d.external_event_id
     from im_reply_drafts d
     left join matter_links l on l.entity_type = 'im_reply_draft' and l.entity_id = cast(d.id as text)
     where d.created_at >= ? and l.id is null and (d.issue_id > 0 or d.external_event_id > 0)`
  ).all(since);
  for (const row of rows) {
    const matterId = (row.issue_id > 0 ? matterForEntity(db, "issue", row.issue_id) : null)
      ?? (row.external_event_id > 0 ? matterForEntity(db, "external_event", row.external_event_id) : null);
    if (matterId !== null) link(db, summary, matterId, "im_reply_draft", row.id, "draft");
  }
}

type Commitment = { id: string; content: string; citation_id: string; citation_type: string; matter_id: number | null };

function commitmentEvidence(db: RunnerDatabase, row: Commitment) {
  const [chat, refs] = row.citation_id.split("#", 2);
  if (row.citation_type !== "inbox_chat" || !/^\d+$/.test(chat) || !refs) return [];
  return externalEventIds(refs.split(",").map((ref) => ref.replace(/^e(\d+)$/, "external_event:$1"))).flatMap((id) => {
    const event = db.sqlite.query<EventRow, [number, number]>(
      "select id, source, content, sender_key, is_self from external_events where id = ? and inbox_chat_id = ?"
    ).get(id, Number(chat));
    return event && !event.is_self ? [event] : [];
  });
}

function sameCommitment(a: string, b: string): boolean {
  const primaryDate = a.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  if (!primaryDate || primaryDate !== b.match(/\d{4}-\d{2}-\d{2}/)?.[0]) return false;
  const words = (text: string) => new Set(
    text.toLowerCase().replace(/\d{4}-\d{2}-\d{2}/g, " ").match(/[a-z][a-z0-9-]{2,}|[\p{Script=Han}]{2}/gu) ?? []
  );
  const first = words(a);
  const second = words(b);
  return [...first].filter((word) => second.has(word)).length >= 2;
}

/** 已有承诺也可补回证据。存量模式不限时间窗口。 */
function linkCommitments(db: RunnerDatabase, since: string, now: Date, summary: MatterLinkSummary, repair = false): void {
  const rows = db.sqlite.query<Commitment, [string, number]>(
    `select m.id, m.content, m.citation_id, m.citation_type, l.matter_id from pi_memory_items m
     left join matter_links l on l.entity_type = 'pi_memory_item' and l.entity_id = m.id
     where m.kind = 'commitment' and (l.id is not null or (m.disabled = 0 and m.created_at >= ? and ? = 0))
     order by l.id is null, l.matter_id, m.created_at, m.id`
  ).all(since, Number(repair));
  const waiting = new Map<string, { text: string; matterId: number }[]>();
  for (const row of rows) {
    const evidence = commitmentEvidence(db, row);
    const senders = [...new Set(evidence.map((event) => `${event.source}:${event.sender_key}`))];
    const sender = senders.length === 1 ? senders[0] : "";
    const candidates = waiting.get(sender) ?? [];
    const duplicate = sender ? candidates.find((candidate) => sameCommitment(candidate.text, row.content)) : undefined;
    let matterId = row.matter_id;
    if (matterId !== null && repair && duplicate && duplicate.matterId !== matterId
        && getMatter(db, matterId)?.status === "waiting_others") {
      matterId = mergeSettledMatter(db, matterId, duplicate.matterId, now).id;
    }
    if (matterId === null) {
      matterId = duplicate?.matterId ?? null;
      if (matterId === null) {
        matterId = createMatter(db, { title: row.content.slice(0, 120), originKind: "commitment",
          originRef: row.id, status: "waiting_others", now }).id;
        summary.created += 1;
      }
      link(db, summary, matterId, "pi_memory_item", row.id, "origin");
      appendMatterEvent(db, { matterId, kind: duplicate ? "commitment_linked" : "created",
        dedupeKey: `matter:commitment:pi_memory_item:${row.id}`, now, payload: { memory_id: row.id } });
    }
    const eventIds = evidence.map((event) => event.id);
    for (const id of eventIds) link(db, summary, matterId, "external_event", id, "context");
    if (!db.sqlite.query("select 1 from matter_intents where matter_id = ? and kind = 'original' limit 1").get(matterId)) {
      recordOriginalIntent(db, matterId, eventIds);
    }
    if (sender && getMatter(db, matterId)?.status === "waiting_others") {
      db.sqlite.run("update matters set waiting_person_key = ?, waiting_topic = ? where id = ? and waiting_person_key = ''",
        [sender, row.content.slice(0, 300), matterId]);
      candidates.push({ text: row.content, matterId });
      waiting.set(sender, candidates);
    }
  }
}

export function repairExistingMatters(db: RunnerDatabase, now = new Date()): MatterLinkSummary {
  const summary = { created: 0, linked: 0 };
  db.sqlite.transaction(() => {
    linkCommitments(db, "", now, summary, true);
    for (const row of db.sqlite.query<{ id: number }, []>("select id from matters where merged_into = 0").all()) {
      syncMatterStatus(db, row.id, now);
    }
  })();
  return summary;
}

/** 原始意图：第一条别人发来的消息原文（小北自己发的记为 owner）。 */
function recordOriginalIntent(db: RunnerDatabase, matterId: number, eventIds: number[]): void {
  for (const id of eventIds) {
    const event = db.sqlite.query<EventRow, [number]>("select id, source, content, sender_key, is_self from external_events where id = ?").get(id);
    const text = event?.content.trim() ?? "";
    if (!event || !text) continue;
    addMatterIntent(db, {
      matterId, kind: "original", requester: event.is_self === 1 ? "owner" : `${event.source}:${event.sender_key}`,
      rawQuote: text.slice(0, QUOTE_LIMIT), sourceText: text, sourceRef: `external_event:${event.id}`
    });
    return;
  }
}

function ownerOf(db: RunnerDatabase, entityType: string, entityId: string | number, scope?: LinkScope): number | null {
  return scope?.elsewhere.get(`${entityType}:${entityId}`) ?? matterForEntity(db, entityType, entityId);
}

function link(db: RunnerDatabase, summary: MatterLinkSummary, matterId: number, entityType: string, entityId: string | number, role: MatterLinkRole, scope?: LinkScope): void {
  if (ownerOf(db, entityType, entityId, scope) !== null) return;
  if (scope && !scope.only.has(matterId)) {
    scope.elsewhere.set(`${entityType}:${entityId}`, matterId);
    return;
  }
  linkEntity(db, { matterId, entityType, entityId, role });
  summary.linked += 1;
}

function proposalStatus(db: RunnerDatabase, status: string, issueIds: number[], replyOnly: boolean): MatterStatus {
  if (status === "proposed") return "waiting_user";
  if (status === "rejected") return "dropped";
  const issue = issueIds.length > 0
    ? db.sqlite.query<{ status: string }, [number]>("select status from issues where id = ?").get(issueIds[0])
    : null;
  if (issue) return ["done", "cancelled"].includes(issue.status) ? "open" : issueStatus(issue.status);
  return replyOnly ? "done" : "open";
}

function issueStatus(status: string): MatterStatus {
  if (status === "done") return "done";
  if (status === "cancelled") return "dropped";
  if (status === "needs_user") return "waiting_user";
  if (status === "failed" || status === "triage") return "open";
  return "in_progress";
}

function externalEventIds(refs: unknown[]): number[] {
  const ids = refs.map((ref) => /^external_event:(\d+)$/.exec(String(ref))?.[1]).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
  return [...new Set(ids)];
}

/** 提取提案执行后建出的全部工单 ID：同时兼容 issue.create 与 skill.run。 */
function createdIssueIds(actions: ProposalAction[]): number[] {
  const ids: number[] = [];
  for (const action of actions) {
    if (action.execution_status !== "completed") continue;
    if (action.type === "issue.create") {
      const id = Number(action.result?.id);
      if (Number.isSafeInteger(id) && id > 0) ids.push(id);
    } else if (action.type === "skill.run" && Array.isArray(action.result?.issues)) {
      for (const item of action.result.issues) {
        const id = Number(item?.issue_id);
        if (Number.isSafeInteger(id) && id > 0) ids.push(id);
      }
    }
  }
  return [...new Set(ids)];
}

function actionProjectHint(actions: ProposalAction[]): string {
  for (const action of actions) {
    if (action.type !== "skill.run") continue;
    const fromResult = Array.isArray(action.result?.issues)
      ? action.result.issues.find((item) => typeof item?.project === "string" && item.project.trim() !== "")?.project
      : undefined;
    if (typeof fromResult === "string" && fromResult.trim()) return fromResult.trim();
    const fromPreview = Array.isArray(action.payload?.issues_preview)
      ? action.payload.issues_preview.find((item) => typeof item?.project === "string" && item.project.trim() !== "")?.project
      : undefined;
    if (typeof fromPreview === "string" && fromPreview.trim()) return fromPreview.trim();
  }
  return "";
}

function projectHint(json: string): string {
  const hint = parseList<{ kind?: string; id?: string }>(json).find((item) => item.kind === "project" && typeof item.id === "string");
  return hint?.id ?? "";
}

function listOf(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function parseList<T>(json: string): T[] {
  try { const value = JSON.parse(json) as unknown; return Array.isArray(value) ? value as T[] : []; } catch { return []; }
}
