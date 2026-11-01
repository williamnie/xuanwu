import type { SourceEventLine } from "../sourceEvent.ts";
import { mentionsAny, REPLAY_PREDICTIONS_VERSION, type ReplayDecision, type ReplayPredictions } from "./replayMetrics.ts";

/**
 * Baseline (a) of ADR-XW-0098 TD-1 §10.3: Zhuque's own results, taken from its data export
 * (`zhuque-tables/*.jsonl`), normalised into `ReplayPredictions` so they are scored exactly like the
 * new triage. The export directory is a command-line argument and never enters the repository.
 *
 * Mapping (Zhuque has no per-message conclusion, so it is reconstructed):
 * - task kind=reply                       → reply_draft
 * - task kind=work, assignee=codex        → triage_issue (no project notion: project metric is n/a)
 * - task kind=work, other assignee        → todo
 * - action message.send with payload.eventId and no task → reply_draft (sent directly)
 * - action user.notify / room.post linked to a task → part of that task, no extra conclusion
 * - any triaged event not referenced above → implicit ignore at its batch's finish time
 * Zhuque memories carry no event reference, so `remember` cannot be observed and shows up as ignore.
 *
 * Tasks reference Zhuque's `source_events.id`; events are joined to events.jsonl through `external_id`
 * (the converter keeps it as the event id).
 */
export type ZhuqueEventRow = { id: number; external_id: string; batch_id: number | null; status?: string };
export type ZhuqueTaskRow = { id: number; kind: string; assignee: string; status: string; event_ids: string; batch_id: number | null; created_at: string };
export type ZhuqueActionRow = { id: number; kind: string; task_id: number | null; payload: string; status: string; created_at: string };
export type ZhuqueBatchRow = { id: number; finished_at: string };
export type ZhuqueDebugEntryRow = { batch_id: number; kind: string; data: unknown };

export type ZhuqueBaselineInput = {
  sourceEvents: ZhuqueEventRow[];
  tasks: ZhuqueTaskRow[];
  actions: ZhuqueActionRow[];
  batches?: ZhuqueBatchRow[];
  /** `triage_debug_entries` for model calls and tokens; usage is null without it. */
  debugEntries?: ZhuqueDebugEntryRow[];
};

export function zhuqueBaselinePredictions(
  input: ZhuqueBaselineInput, events: SourceEventLine[], options: { selfIds?: string[] } = {}
): ReplayPredictions {
  const notes: string[] = [];
  const replayIds = new Set(events.map((event) => event.id));
  const selfKeys = new Set([...(options.selfIds ?? []), ...events.filter((event) => event.is_self).map((event) => event.sender.key)]);
  const externalOf = new Map<number, string>();
  const batchOfEvent = new Map<string, number>();
  for (const row of input.sourceEvents) {
    const id = String(row.external_id ?? "").trim();
    if (id === "" || !replayIds.has(id)) continue;
    externalOf.set(row.id, id);
    if (typeof row.batch_id === "number") batchOfEvent.set(id, row.batch_id);
  }
  const finishedAt = new Map((input.batches ?? []).map((batch) => [batch.id, batch.finished_at]));
  const known = new Set(externalOf.values());
  const missing = events.filter((event) => !known.has(event.id));
  if (missing.length > 0) notes.push(`${missing.length} replay event(s) not found in the Zhuque export`);

  const decisions: ReplayDecision[] = [];
  const referenced = new Set<string>();
  let dropped = 0;
  for (const task of input.tasks) {
    const ids = parseIdList(task.event_ids).map((id) => externalOf.get(id)).filter((id): id is string => id !== undefined);
    if (ids.length === 0) { dropped++; continue; }
    ids.forEach((id) => referenced.add(id));
    const work = task.kind === "work";
    const conclusion = task.kind === "reply" ? "reply_draft" : work && task.assignee.trim() === "codex" ? "triage_issue" : "todo";
    if (task.kind !== "reply" && !work) notes.push(`task ${task.id}: unknown kind ${task.kind}; counted as todo`);
    decisions.push({
      conclusion, event_ids: ids, project_id: conclusion === "triage_issue" ? null : "", project_confirmation_required: false,
      reply_target_self: false, created_at: task.created_at, status: "active"
    });
  }
  for (const action of input.actions) {
    if (action.kind !== "message.send" || action.task_id !== null) continue;
    const payload = parseObject(action.payload);
    const eventId = typeof payload.eventId === "number" ? externalOf.get(payload.eventId) : undefined;
    if (!eventId) { dropped++; continue; }
    referenced.add(eventId);
    decisions.push({
      conclusion: "reply_draft", event_ids: [eventId], project_id: "", project_confirmation_required: false,
      reply_target_self: mentionsAny(payload.to, selfKeys), created_at: action.created_at, status: "active"
    });
  }
  if (dropped > 0) notes.push(`${dropped} task/action row(s) reference no replay event; dropped`);

  for (const id of externalOf.values()) {
    if (referenced.has(id)) continue;
    const batch = batchOfEvent.get(id);
    decisions.push({
      conclusion: "ignore", event_ids: [id], project_id: "", project_confirmation_required: false, reply_target_self: false,
      created_at: (batch !== undefined ? finishedAt.get(batch) : undefined) ?? "", status: "active"
    });
  }
  notes.push("Zhuque: ignore is implicit (no task or reply); remember is not observable");

  const selfEvents = new Set(events.filter((event) => event.is_self).map((event) => event.id));
  return {
    version: REPLAY_PREDICTIONS_VERSION,
    variant: "zhuque",
    params: { source: "zhuque export" },
    triage_event_ids: [...externalOf.values()].filter((id) => !selfEvents.has(id)),
    decisions,
    usage: input.debugEntries ? zhuqueUsage(input.debugEntries, batchOfEvent, notes) : null,
    notes
  };
}

/**
 * Model requests and assistant-message tokens of the traced batches that contain replay events.
 * Zhuque triaged every event (its own included), so the denominator is all replay events in those batches.
 */
function zhuqueUsage(
  entries: ZhuqueDebugEntryRow[], batchOfEvent: Map<string, number>, notes: string[]
): NonNullable<ReplayPredictions["usage"]> {
  const batches = new Set(batchOfEvent.values());
  const traced = new Set<number>();
  const usage = { calls: 0, input_tokens: 0, output_tokens: 0, messages: 0 };
  for (const entry of entries) {
    if (!batches.has(entry.batch_id)) continue;
    if (entry.kind === "request") { usage.calls++; traced.add(entry.batch_id); continue; }
    if (entry.kind !== "message") continue;
    const data = typeof entry.data === "string" ? parseObject(entry.data) : (entry.data ?? {}) as Record<string, unknown>;
    if (data.role !== "assistant") continue;
    const tokens = (data.usage ?? {}) as Record<string, unknown>;
    usage.input_tokens += finite(tokens.input);
    usage.output_tokens += finite(tokens.output);
  }
  for (const batch of batchOfEvent.values()) if (traced.has(batch)) usage.messages++;
  const untraced = [...batches].filter((batch) => !traced.has(batch)).length;
  if (untraced > 0) notes.push(`${untraced} Zhuque batch(es) have no debug trace; excluded from calls and tokens`);
  return usage;
}

function parseIdList(value: string): number[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isSafeInteger) : [];
  } catch {
    return [];
  }
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
