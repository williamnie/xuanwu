import { proposalActionRef } from "../../db/repositories/pi/proposalActionRef.ts";
import { isStaleProjectBindingSuggestion } from "../../pi/inbox/projectBindingSuggestion.ts";
import { jsonArray, stringList } from "../../db/repositories/intakeRunSupport.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import {
  getAttentionInboxItem,
  listAttentionInboxItems,
  listAttentionInboxProjectionItems,
  listRelatedAttentionInboxItems,
} from "../../db/repositories/intakeRuns.ts";
import {
  listActiveAttentionPiActions,
  listRecentAttentionPiActions,
  listPiApprovalRequests,
  listPiGuardianAlerts
} from "../../db/repositories/pi.ts";
import {
  applyAttentionCommand,
  attentionDedupeKey,
  consolidateAttentionCandidates,
  strongestCorrelation,
  type AttentionCommand,
  type AttentionRecord,
  type AttentionTransitionAudit,
  type AttentionTransitionResult
} from "./contracts.ts";
import {
  attentionFromApprovalRequest,
  attentionFromGuardianAlert,
  attentionFromInboxItem,
  attentionFromPiAction
} from "./legacyAdapters.ts";
import { parseDomainID } from "../../xuanwu/coreDomainContracts.ts";
import { cleanString } from "../../util/values.ts";

type AttentionCommandEvent = {
  action: AttentionCommand["action"];
  attention_id: string;
  audit: AttentionTransitionAudit;
  created_at: string;
  event_id: string;
  revision: number;
  snoozed_until?: string;
};

type PersistedAttentionOptions = { actionLimit?: number; now?: Date; unbounded?: boolean; visibleInboxOnly?: boolean; targetID?: string };
const ATTENTION_ACTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_ATTENTION_ACTION_LIMIT = 25;

// The command log only overlays user acknowledgement/snooze intent. It deliberately
// does not copy or mutate legacy business rows, so their existing authorities remain intact.
export function listPersistedAttention(
  db: RunnerDatabase,
  options: PersistedAttentionOptions = {}
): AttentionRecord[] {
  const records = consolidateAttentionCandidates(attentionCandidates(db, options));
  const activeIDs = records.filter((record) => record.status !== "resolved" && record.status !== "dismissed").map((record) => record.id);
  const grouped = new Map<string, StoredCommandEvent[]>();
  if (activeIDs.length) {
    const events = db.sqlite.query<StoredCommandEvent, [string]>(`select event_id, attention_id, revision, action, snoozed_until, audit_json, created_at
      from attention_command_events where attention_id in (select value from json_each(?))
      order by attention_id asc,revision asc`).all(JSON.stringify(activeIDs));
    for (const event of events) {
      if (!grouped.has(event.attention_id)) grouped.set(event.attention_id, []);
      grouped.get(event.attention_id)!.push(event);
    }
  }
  return records.map((record) => replayCommands(record, grouped.get(record.id) ?? []));
}

export function getPersistedAttention(db: RunnerDatabase, id: string): AttentionRecord | null {
  // Include the target carrier before consolidation so even a terminal target
  // retains its canonical identity and full related source/command projection.
  const current = listPersistedAttention(db, { unbounded: true, visibleInboxOnly: true, targetID: id })
    .find(record => record.id === id);
  if (current) return current;
  // Preserve historical and non-canonical lookup behavior through the old path.
  return listPersistedAttention(db, { unbounded: true }).find((record) => record.id === id) ?? null;
}

export function persistAttentionCommand(
  db: RunnerDatabase,
  id: string,
  command: AttentionCommand
): AttentionTransitionResult {
  const current = getPersistedAttention(db, id);
  if (!current) throw new Error(`Attention ${id} not found`);
  const result = applyAttentionCommand(current, command);
  db.sqlite.run(`insert into attention_command_events
    (event_id, attention_id, revision, action, snoozed_until, audit_json, created_at)
    values (?, ?, ?, ?, ?, ?, ?)`, [
    command.audit.event_id,
    current.id,
    result.attention.revision,
    command.action,
    command.snoozed_until ?? "",
    JSON.stringify(command.audit),
    command.audit.occurred_at
  ]);
  return result;
}

function attentionCandidates(db: RunnerDatabase, options: PersistedAttentionOptions) {
  const proposalRefs = proposalRefsByInboxID(db);
  const inboxItems = options.unbounded
    ? listAttentionInboxProjectionItems(db, options.visibleInboxOnly)
    : listAttentionInboxItems(db);
  const target = parseDomainID(options.targetID ?? "");
  if (options.visibleInboxOnly && target?.kind === "attention" && target.authority === "attention_inbox_items") {
    const carrier = getAttentionInboxItem(db, Number(target.local_id));
    if (carrier && !inboxItems.some(item => item.id === carrier.id)) inboxItems.push(carrier);
  }
  const inboxCandidate = (item: typeof inboxItems[number]) => {
    const candidate = attentionFromInboxItem(item);
    return {
      ...candidate,
      related_refs: [...(candidate.related_refs ?? []), ...(proposalRefs.get(item.id) ?? [])]
    };
  };
  const inbox = inboxItems.filter(item => !isStaleProjectBindingSuggestion(db, item)).map(inboxCandidate);
  const guardian = listPiGuardianAlerts(db).map(attentionFromGuardianAlert);
  const approvals = listPiApprovalRequests(db).map(attentionFromApprovalRequest);
  const now = options.now ?? new Date();
  const actions = (options.unbounded ? listActiveAttentionPiActions(db) : listRecentAttentionPiActions(db, {
    limit: options.actionLimit ?? DEFAULT_ATTENTION_ACTION_LIMIT,
    updatedAfter: new Date(now.getTime() - ATTENTION_ACTION_WINDOW_MS).toISOString()
  }))
    .map((action) => attentionFromPiAction(action, proposalRefsFromAction(db, action)));
  const candidates = [...inbox, ...guardian, ...approvals, ...actions];
  if (options.visibleInboxOnly) {
    const active = candidates.filter(item => item.source_ref.resolution === "active"
      || item.source_ref.authority === "attention_inbox_items"
      || (target?.kind === "attention" && item.source_ref.authority === target.authority && item.source_ref.local_id === target.local_id));
    const keys = new Set(active.map(attentionDedupeKey));
    const correlations = [...new Set(active.map(item => strongestCorrelation(item.source_ref.correlation_refs)).filter(Boolean))];
    const seedIDs = new Set(inboxItems.map(item => item.id));
    const related = listRelatedAttentionInboxItems(db, correlations).filter(item => !seedIDs.has(item.id) && !isStaleProjectBindingSuggestion(db, item)).map(inboxCandidate)
      .filter(item => keys.has(attentionDedupeKey(item)));
    candidates.push(...related);
  }
  return candidates;
}

function proposalRefsByInboxID(db: RunnerDatabase): Map<number, string[]> {
  const refs = new Map<number, string[]>();
  const proposals = db.sqlite.query<{ id: string; source_item_ids_json: string }, []>(
    "select id,source_item_ids_json from pi_action_proposals order by created_at desc,id desc"
  ).all();
  for (const proposal of proposals) {
    for (const source of stringList(jsonArray(proposal.source_item_ids_json))) {
      const id = inboxItemID(source);
      if (id <= 0) continue;
      refs.set(id, [...new Set([...(refs.get(id) ?? []), `proposal:${proposal.id}`])]);
    }
  }
  return refs;
}

function proposalRefsFromAction(db: RunnerDatabase, action: { id: string; idempotency_key: string; payload_json: string }): string[] {
  const refs = new Set<string>();
  const payload = parseObject(action.payload_json);
  const proposalID = cleanString(payload.proposal_id);
  if (proposalID) refs.add(`proposal:${proposalID}`);
  const ref = proposalActionRef(db, action);
  if (ref) refs.add(`proposal:${ref.proposalId}`);
  return [...refs];
}

function inboxItemID(value: string): number {
  const match = /^(?:attention_inbox_item:)?(\d+)$/.exec(value.trim());
  const id = Number(match?.[1] ?? 0);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

type StoredCommandEvent = {
  action: string; attention_id: string; audit_json: string; created_at: string;
  event_id: string; revision: number; snoozed_until: string;
};
function replayCommands(initial: AttentionRecord, events: StoredCommandEvent[]): AttentionRecord {
  if (initial.status === "resolved" || initial.status === "dismissed") return initial;
  return events.reduce((record, event) => applyAttentionCommand(record, commandEvent({
    ...event,
    audit: parseAudit(event.audit_json)
  })).attention, initial);
}

function commandEvent(event: Omit<AttentionCommandEvent, "action"> & { action: string }): AttentionCommand {
  const audit = event.audit;
  return {
    action: attentionCommandAction(event.action),
    audit,
    expected_revision: event.revision - 1,
    ...(event.snoozed_until ? { snoozed_until: event.snoozed_until } : {})
  };
}

function attentionCommandAction(value: string): AttentionCommand["action"] {
  if (["acknowledge", "snooze", "resolve", "dismiss", "escalate"].includes(value)) {
    return value as AttentionCommand["action"];
  }
  throw new Error(`unsupported persisted Attention action ${value}`);
}

function parseAudit(value: string): AttentionTransitionAudit {
  return JSON.parse(value) as AttentionTransitionAudit;
}
