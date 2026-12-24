/**
 * 同会话 & 跨会话未确认卡片合并/去重：
 * 1. 同会话：
 *    - 旧 `message.reply_draft` 提案在同一话题升级为 `triage_issue` / `run_skill` 时自动作废；
 *    - 同一人 30 分钟内连续追报同一主题（或同 Matter / 引用链相连）产生多张未确认的 `issue.create` 提案时，
 *      把旧提案内容并入最新提案并关闭旧提案，避免 App 连续弹出多张同类任务卡。
 * 2. 跨会话（同一个人在群里说完又私聊说一遍）：
 *    - 同一发送方在 4 小时内、其他会话里已有高度相似的未确认 `todo` 或 `issue.create` 提案时，
 *      自动替代旧 todo 或合并旧提案，确保同一件事只留 1 张活跃卡片。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import {
  getActionProposal,
  listActionProposals,
  rejectActionProposal,
  updateActionProposalActions,
  type ActionProposalRecord
} from "../../db/repositories/pi/actionProposals.ts";
import { updateAttentionInboxItemStatus } from "../../db/repositories/intakeRuns.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { isInboxProposal } from "../actions/inboxAutonomy.ts";
import { findLink, linkEntity, matterForEntity, resolveMatterId } from "../matters/matterStore.ts";
import { ownWords } from "../matters/matterTriage.ts";

export const DEDUP_ACTOR = "inbox_triage_dedup";

const WINDOW_MS = 4 * 60 * 60 * 1000;
const SAME_CHAT_CONTINUATION_MS = 30 * 60 * 1000;
const SAME_CHAT_REPLY_UPGRADE_MS = 15 * 60 * 1000;
const QUOTE = /\n?\s*> 引用 [^：\n]{1,60}：([\s\S]*)$/;
const QUOTE_PROBE = 20;

type EventRow = {
  id: number;
  inbox_chat_id: number;
  content: string;
  sender_key: string;
  is_self: number;
  occurred_at: string;
};

type OpenTodoRow = {
  id: number;
  title: string;
  summary: string;
  evidence_refs_json: string;
  schema_item_json: string;
  created_at: string;
};

export type ProposalDedupResult = {
  supersededProposalIds: string[];
  mergedProposalIds: string[];
  supersededCrossChatTodoIds: number[];
  suppressedNewProposal: boolean;
};

/** 新卡先挂到同一件事上再关旧卡：不然关掉的那一刻这件事一张卡也没有，会被当成不办了，新卡挂上去也不再打开。 */
function linkReplacement(db: RunnerDatabase, matterId: number, proposalId: string, now: Date): void {
  if (!findLink(db, "pi_action_proposal", proposalId)) linkEntity(db, { matterId, entityType: "pi_action_proposal", entityId: proposalId, role: "origin", now });
}

export function deduplicateInboxProposals(
  db: RunnerDatabase,
  input: {
    chatId: number;
    eventIds: number[];
    matterId: number | null;
    newConclusion: "triage_issue" | "run_skill" | "reminder";
    newProposalId: string;
    projectId?: string;
    title?: string;
    now?: Date;
  }
): ProposalDedupResult {
  const result: ProposalDedupResult = {
    supersededProposalIds: [],
    mergedProposalIds: [],
    supersededCrossChatTodoIds: [],
    suppressedNewProposal: false
  };
  if (!input.newProposalId) return result;

  const now = input.now ?? new Date();
  const sinceMs = now.getTime() - WINDOW_MS;
  const sinceIso = new Date(sinceMs).toISOString();
  const newEvents = loadEvents(db, input.eventIds);
  const newSenderKeys = new Set(newEvents.filter((e) => e.is_self === 0 && e.sender_key).map((e) => e.sender_key));
  const targetMatter = input.matterId ? resolveMatterId(db, input.matterId) : null;

  const recentSameChatEvents = db.sqlite.query<EventRow, [number, string]>(`
    select id, inbox_chat_id, content, sender_key, is_self, occurred_at
    from external_events
    where inbox_chat_id = ? and occurred_at >= ?
    order by id desc
    limit 40
  `).all(input.chatId, sinceIso);
  const reachableEventIds = collectQuoteChainIds(newEvents, recentSameChatEvents, 2);

  const newProposal = getActionProposal(db, input.newProposalId);
  const newTitle = (input.title || newProposal?.summary || "").trim();
  const newProject = (input.projectId || extractProjectId(newProposal)).trim();

  const mergedNotes: string[] = [];

  for (const old of listActionProposals(db, { status: "proposed" })) {
    if (old.id === input.newProposalId || !isInboxProposal(old) || old.actions.length !== 1) continue;
    const oldCreatedMs = Date.parse(old.created_at);
    if (!Number.isFinite(oldCreatedMs) || oldCreatedMs < sinceMs) continue;

    const oldAction = old.actions[0]!;
    const oldChatId = Number(oldAction.payload?.inbox_chat_id ?? 0);
    const oldEventIds = parseEvidenceEventIds(old.evidence_refs);
    const oldEvents = loadEvents(db, oldEventIds);
    const oldSenderKeys = new Set(oldEvents.filter((e) => e.is_self === 0 && e.sender_key).map((e) => e.sender_key));
    const sameSender = [...newSenderKeys].some((k) => oldSenderKeys.has(k));
    const sameChat = oldChatId > 0 && oldChatId === input.chatId;

    // 1. 同会话：未确认的 reply_draft 升级成任务卡时作废旧草稿
    if (sameChat && oldAction.type === "message.reply_draft") {
      const sameMatter = targetMatter !== null && hasSameMatter(db, oldEventIds, targetMatter);
      const quoteLinked = oldEventIds.some((eid) => reachableEventIds.has(eid));
      const recentSameSender = sameSender && now.getTime() - oldCreatedMs <= SAME_CHAT_REPLY_UPGRADE_MS;
      if (sameMatter || quoteLinked || recentSameSender) {
        if (sameMatter) linkReplacement(db, targetMatter, input.newProposalId, now);
        rejectActionProposal(db, old.id, DEDUP_ACTOR, "superseded_by_task", now);
        recordDedupAudit(db, `proposal:${old.id}`, "inbox.proposal_superseded_by_task", {
          old_proposal_id: old.id,
          new_proposal_id: input.newProposalId,
          matched_by: sameMatter ? "matter" : quoteLinked ? "quote_chain" : "recent_same_sender"
        }, now);
        result.supersededProposalIds.push(old.id);
      }
      continue;
    }

    // 2. 同会话或跨会话：未确认的 issue.create 连续追报 / 重复提同一件事 → 合并进最新任务卡
    if (input.newConclusion === "triage_issue" && oldAction.type === "issue.create") {
      // 模型已指认是同一件事（matter）或引用链连着时，以它为准：同一件事两次分拣猜的项目可能不同
      // （12-14 许威洋定价页：movo-website 0.8 / movo-web 0.94），不能因此留下两张卡。
      const sameMatter = sameChat && targetMatter !== null && hasSameMatter(db, oldEventIds, targetMatter);
      const quoteLinked = sameChat && oldEventIds.some((eid) => reachableEventIds.has(eid));
      const oldProject = extractProjectId(old);
      if (!sameMatter && !quoteLinked && newProject && oldProject && newProject !== oldProject) continue;

      const oldTitle = String(oldAction.payload?.title || old.summary || "").trim();
      const sim = topicSimilarity(newTitle, oldTitle);
      let matchedBy = "";

      if (sameChat) {
        const sameSenderContinuation =
          sameSender &&
          now.getTime() - oldCreatedMs <= SAME_CHAT_CONTINUATION_MS &&
          sim >= 0.22;
        if (sameMatter) matchedBy = "matter";
        else if (quoteLinked) matchedBy = "quote_chain";
        else if (sameSenderContinuation) matchedBy = "same_chat_continuation";
      } else if (sameSender && sim >= 0.35) {
        matchedBy = "cross_chat_same_sender";
      }

      if (!matchedBy) continue;

      const oldBody = String(oldAction.payload?.body || "").trim();
      if (oldTitle) {
        const snippet = oldBody.split(/\n{2,}来源/)[0]?.trim() || oldTitle;
        mergedNotes.push(`- ${oldTitle}${snippet && snippet !== oldTitle ? `：${snippet.slice(0, 220)}` : ""}`);
      }
      if (sameMatter) linkReplacement(db, targetMatter, input.newProposalId, now);
      rejectActionProposal(db, old.id, DEDUP_ACTOR, "merged_into_newer_proposal", now);
      recordDedupAudit(db, `proposal:${old.id}`, "inbox.proposal_merged_into_newer", {
        old_proposal_id: old.id,
        new_proposal_id: input.newProposalId,
        old_chat_id: oldChatId,
        new_chat_id: input.chatId,
        similarity: Number(sim.toFixed(3)),
        matched_by: matchedBy
      }, now);
      result.mergedProposalIds.push(old.id);
    }
  }

  // 把合并过来的旧提案要点补到新提案正文里，确保信息不丢
  if (mergedNotes.length > 0 && newProposal && newProposal.actions.length === 1) {
    const action = newProposal.actions[0]!;
    const currentBody = String(action.payload?.body || "");
    const mergedSection = `\n\n合并同主题待确认事项：\n${mergedNotes.join("\n")}`;
    const updatedActions = [{
      ...action,
      payload: { ...action.payload, body: `${currentBody}${mergedSection}`.trim() }
    }];
    updateActionProposalActions(db, newProposal.id, updatedActions, now);
  }

  // 3. 跨会话：同一个人在其他会话里刚建过高度相似的未处理 todo，升级为任务后顺手关闭
  if (newSenderKeys.size > 0 && newTitle) {
    const crossTodos = db.sqlite.query<OpenTodoRow, [number, string]>(`
      select id, title, summary, evidence_refs_json, schema_item_json, created_at
      from attention_inbox_items
      where kind = 'todo'
        and status = 'new'
        and json_valid(schema_item_json)
        and cast(json_extract(schema_item_json, '$.inbox_chat_id') as integer) != ?
        and created_at >= ?
      order by id desc
      limit 30
    `).all(input.chatId, sinceIso);

    for (const todo of crossTodos) {
      const todoEventIds = parseEvidenceEventIds(parseJsonArray(todo.evidence_refs_json));
      const todoEvents = loadEvents(db, todoEventIds);
      const sameSender = todoEvents.some((e) => e.sender_key && newSenderKeys.has(e.sender_key));
      if (!sameSender) continue;
      const sim = Math.max(topicSimilarity(newTitle, todo.title), topicSimilarity(newTitle, todo.summary));
      if (sim < 0.35) continue;

      updateAttentionInboxItemStatus(db, todo.id, "ignored", now);
      recordDedupAudit(db, `todo:${todo.id}`, "inbox.todo_superseded_cross_chat", {
        attention_item_id: todo.id,
        new_proposal_id: input.newProposalId,
        new_chat_id: input.chatId,
        similarity: Number(sim.toFixed(3))
      }, now);
      result.supersededCrossChatTodoIds.push(todo.id);
    }
  }

  // 4. 同会话近期（30 分钟内）刚被用户取消工单或点不用管/已自行处理的同类任务卡，不再重复弹出
  if (input.newConclusion === "triage_issue" && newTitle && result.mergedProposalIds.length === 0) {
    const dismissedSinceIso = new Date(now.getTime() - SAME_CHAT_CONTINUATION_MS).toISOString();
    const recentClosed = db.sqlite.query<{
      id: string; status: string; resolution: string; decision_reason: string; summary: string; actions_json: string; created_at: string;
    }, [string, string]>(`
      select id, status, resolution, decision_reason, summary, actions_json, created_at
      from pi_action_proposals
      where origin = 'inbox'
        and id != ?
        and status in ('approved', 'rejected')
        and created_at >= ?
      order by created_at desc
      limit 30
    `).all(input.newProposalId, dismissedSinceIso);

    for (const old of recentClosed) {
      let actions: Array<{ type?: string; payload?: Record<string, unknown>; result?: { id?: unknown } }> = [];
      try { actions = JSON.parse(old.actions_json || "[]"); } catch { continue; }
      if (!Array.isArray(actions) || actions.length !== 1) continue;
      const oldAction = actions[0]!;
      if (oldAction.type !== "issue.create") continue;
      const oldChatId = Number(oldAction.payload?.inbox_chat_id ?? 0);
      if (oldChatId !== input.chatId) continue;

      let dismissedKind = "";
      if (old.status === "approved") {
        const issueId = Number(oldAction.result?.id ?? 0);
        if (Number.isSafeInteger(issueId) && issueId > 0) {
          const issueStatus = db.sqlite.query<{ status: string }, [number]>("select status from issues where id = ?").get(issueId)?.status ?? "";
          if (issueStatus === "cancelled") dismissedKind = "cancelled_issue";
        }
      } else if (old.status === "rejected") {
        const reason = old.decision_reason.trim();
        if (old.resolution === "handled_by_user" || /^user_(?:ignore|handled)\b/.test(reason)) {
          dismissedKind = "user_dismissed_proposal";
        }
      }
      if (!dismissedKind) continue;

      const oldProject = typeof oldAction.payload?.project_id === "string" ? oldAction.payload.project_id.trim() : "";
      if (newProject && oldProject && newProject !== oldProject) continue;

      const oldTitle = String(oldAction.payload?.title || old.summary || "").trim();
      const sim = topicSimilarity(newTitle, oldTitle);
      if (sim < 0.55) continue;

      rejectActionProposal(db, input.newProposalId, DEDUP_ACTOR, "suppressed_recently_dismissed");
      recordDedupAudit(db, `proposal:${input.newProposalId}`, "inbox.proposal_suppressed_recently_dismissed", {
        old_proposal_id: old.id,
        new_proposal_id: input.newProposalId,
        chat_id: input.chatId,
        dismissed_kind: dismissedKind,
        similarity: Number(sim.toFixed(3))
      }, now);
      result.suppressedNewProposal = true;
      break;
    }
  }

  return result;
}

/**
 * 同会话未处理的 attention 卡片（todo / own_session_link）去重：
 * - 同一会话 30 分钟内针对同一主题连出多张 new 状态的 attention 卡片时，自动将旧卡标记为 ignored，只保留最新一张；
 * - 同一会话 2 小时内若已有主题相似且未确认的 reminder 提案，升级为 todo 时一并作废旧提案。
 */
export function deduplicateSameChatAttentionItems(
  db: RunnerDatabase,
  input: {
    chatId: number;
    newAttentionId: number;
    title: string;
    now?: Date;
  }
): { supersededAttentionIds: number[]; supersededProposalIds: string[] } {
  const result = { supersededAttentionIds: [] as number[], supersededProposalIds: [] as string[] };
  const newTitle = input.title.trim();
  if (!input.newAttentionId || !input.chatId || !newTitle) return result;
  const now = input.now ?? new Date();
  const attentionSince = new Date(now.getTime() - SAME_CHAT_CONTINUATION_MS).toISOString();
  const proposalSince = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();

  const olderItems = db.sqlite.query<{ id: number; title: string; summary: string }, [number, number, string]>(`
    select id, title, summary
    from attention_inbox_items
    where id != ?
      and status = 'new'
      and primary_intent in ('todo', 'own_session_link')
      and json_valid(schema_item_json)
      and cast(json_extract(schema_item_json, '$.inbox_chat_id') as integer) = ?
      and created_at >= ?
    order by id desc
    limit 20
  `).all(input.newAttentionId, input.chatId, attentionSince);

  for (const old of olderItems) {
    const sim = Math.max(topicSimilarity(newTitle, old.title), topicSimilarity(newTitle, old.summary));
    if (sim < 0.5) continue;
    updateAttentionInboxItemStatus(db, old.id, "ignored", now);
    recordDedupAudit(db, `attention:${old.id}`, "inbox.attention_superseded_same_chat", {
      old_attention_id: old.id,
      new_attention_id: input.newAttentionId,
      chat_id: input.chatId,
      similarity: Number(sim.toFixed(3))
    }, now);
    result.supersededAttentionIds.push(old.id);
  }

  for (const old of listActionProposals(db, { status: "proposed" })) {
    if (!isInboxProposal(old) || old.actions.length !== 1) continue;
    if (old.created_at < proposalSince) continue;
    const oldAction = old.actions[0]!;
    if (oldAction.type !== "reminder.create") continue;
    const oldChatId = Number(oldAction.payload?.inbox_chat_id ?? 0);
    if (oldChatId !== input.chatId) continue;
    const oldTitle = String(oldAction.payload?.title || old.summary || "").trim();
    const sim = topicSimilarity(newTitle, oldTitle);
    if (sim < 0.5) continue;
    rejectActionProposal(db, old.id, DEDUP_ACTOR, "superseded_by_attention_card", now);
    recordDedupAudit(db, `proposal:${old.id}`, "inbox.proposal_superseded_by_attention", {
      old_proposal_id: old.id,
      new_attention_id: input.newAttentionId,
      chat_id: input.chatId,
      similarity: Number(sim.toFixed(3))
    }, now);
    result.supersededProposalIds.push(old.id);
  }

  return result;
}

/** 轻量中英文双字/词组重合度（Dice/Overlap 折中），对中文短标题如「排查 iOS 回放画面频闪」vs「排查 iOS 回放链接不显示图片」表现稳定。 */
export function topicSimilarity(a: string, b: string): number {
  const gramsA = extractTopicTokens(a);
  const gramsB = extractTopicTokens(b);
  if (gramsA.size === 0 || gramsB.size === 0) return 0;
  let overlap = 0;
  for (const token of gramsA) {
    if (gramsB.has(token)) overlap++;
  }
  const minSize = Math.min(gramsA.size, gramsB.size);
  const dice = (2 * overlap) / (gramsA.size + gramsB.size);
  const containment = overlap / minSize;
  return Math.max(dice, containment * 0.85);
}

const GENERIC_PREFIXES = /^(?:排查|修复|检查并修复|检查|处理|解决|核实|确认|评估|在\s*dev\s*做|做|把|将)/gi;

function extractTopicTokens(raw: string): Set<string> {
  const cleaned = raw
    .toLowerCase()
    .replace(GENERIC_PREFIXES, "")
    .replace(/[\s，。、；：！？,.!?:;()（）【】[\]「」"'`~\-_/]+/g, " ")
    .trim();
  const tokens = new Set<string>();
  // 英文单词（>=2 字符，如 ios / movo / skill / apple / dev / play）
  for (const word of cleaned.match(/[a-z0-9]{2,}/g) ?? []) {
    tokens.add(word);
  }
  // 中文字符 bigram（跳过空格）
  const hanRuns = cleaned.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of hanRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function extractProjectId(proposal: ActionProposalRecord | null): string {
  const pid = proposal?.actions[0]?.payload?.project_id;
  return typeof pid === "string" ? pid.trim() : "";
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function parseEvidenceEventIds(refs: string[]): number[] {
  return refs
    .map((ref) => Number(/^external_event:(\d+)$/.exec(String(ref))?.[1] ?? 0))
    .filter((id) => id > 0);
}

function loadEvents(db: RunnerDatabase, ids: number[]): EventRow[] {
  if (ids.length === 0) return [];
  return db.sqlite.query<EventRow, number[]>(
    `select id, inbox_chat_id, content, sender_key, is_self, occurred_at from external_events where id in (${ids.map(() => "?").join(",")})`
  ).all(...ids);
}

function hasSameMatter(db: RunnerDatabase, eventIds: number[], targetMatter: number): boolean {
  return eventIds.some((eid) => {
    const mid = matterForEntity(db, "external_event", eid);
    return mid !== null && resolveMatterId(db, mid) === targetMatter;
  });
}

function extractQuoteProbe(content: string): string {
  const quoted = QUOTE.exec(content)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  if (quoted.length < 4) return "";
  return quoted.slice(0, QUOTE_PROBE);
}

function collectQuoteChainIds(seeds: EventRow[], pool: EventRow[], maxDepth: number): Set<number> {
  const visited = new Set<number>(seeds.map((e) => e.id));
  let frontier = [...seeds];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const next: EventRow[] = [];
    for (const current of frontier) {
      const probe = extractQuoteProbe(current.content);
      if (!probe) continue;
      for (const candidate of pool) {
        if (candidate.id >= current.id || visited.has(candidate.id)) continue;
        const candidateText = ownWords(candidate.content).replace(/\s+/g, " ");
        if (candidateText.startsWith(probe) || candidateText.includes(probe)) {
          visited.add(candidate.id);
          next.push(candidate);
        }
      }
    }
    frontier = next;
  }
  return visited;
}

function recordDedupAudit(
  db: RunnerDatabase,
  actionId: string,
  eventType: string,
  payload: Record<string, unknown>,
  now: Date
): void {
  createPiActionEvent(db, {
    action_id: actionId,
    actor: DEDUP_ACTOR,
    event_type: eventType,
    decision: "dismiss",
    reason: eventType,
    payload_json: JSON.stringify(payload)
  }, now);
}
