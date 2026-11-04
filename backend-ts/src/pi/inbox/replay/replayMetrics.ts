import type { SourceEventLine } from "../sourceEvent.ts";
import { TRIAGE_CONCLUSIONS, type SegmentLabel } from "./labelSheet.ts";
import { cutReplaySegments, type ReplaySegment } from "./segments.ts";

/**
 * Replay evaluation metrics (ADR-XW-0098 TD-1 §10.3).
 *
 * Every variant — the new triage (c), the Zhuque baseline (a) — is first normalised into
 * `ReplayPredictions` (decisions keyed by the source event id from events.jsonl), then scored
 * here with one code path, so all columns of the report share the same definitions.
 */
export const REPLAY_PREDICTIONS_VERSION = "inbox.replay.predictions.v1";

/** The six model conclusions plus the two system ones (TD-1 §3.3). */
export type ReplayConclusion = (typeof TRIAGE_CONCLUSIONS)[number] | "needs_review" | "superseded";

export type ReplayDecision = {
  conclusion: ReplayConclusion;
  /** Source event ids (events.jsonl `id`) the decision covers. */
  event_ids: string[];
  /** Assigned project id; `null` when the variant has no project notion (metric reported as n/a). */
  project_id: string | null;
  /** The issue is waiting for the user to confirm its project (TD-1 §7.4), so a wrong guess is not an error. */
  project_confirmation_required: boolean;
  /** A reply draft whose delivery target is the user themself. */
  reply_target_self: boolean;
  /** When the decision was made (virtual clock for replays); used for the waiting time. */
  created_at: string;
  status: "active" | "superseded";
};

export type ReplayPredictions = {
  version: typeof REPLAY_PREDICTIONS_VERSION;
  /** Column name in the report, e.g. `xuanwu q120 w600` or `zhuque`. */
  variant: string;
  params: Record<string, string | number>;
  /** Other people's messages that were eligible for triage (tier `triage`); the coverage denominator. */
  triage_event_ids: string[];
  decisions: ReplayDecision[];
  /** Model usage; `null` when unknown. `calls` counts model requests, including schema retries. */
  usage: { calls: number; input_tokens: number; output_tokens: number; messages: number } | null;
  notes: string[];
};

export type ReplayMetrics = {
  variant: string;
  params: Record<string, string | number>;
  /** Gate 0: non-ignore decisions on the user's own messages, or reply drafts aimed at the user. */
  self_errors: number;
  /** Gate 0: triage_issue whose project differs from the label and is not waiting for confirmation; null = n/a. */
  project_errors: number | null;
  /** triage_issue decisions inside labelled segments that were checked for project. */
  project_checked: number;
  /** Extra active reply drafts / todos / issues for the same thing (same segment, same kind). */
  duplicates: number;
  /** Gate 100%: others' triage-eligible messages with a conclusion. */
  coverage: { covered: number; total: number; rate: number | null };
  /** Others' messages overall (tier context_only included), for reference. */
  others_total: number;
  accuracy: { correct: number; total: number; rate: number | null };
  /** Per label conclusion: predicted conclusion → count. */
  confusion: Record<string, Record<string, number>>;
  /** Labelled ignore segments that still got a reply draft. */
  reply_false_positives: number;
  /** TD-1 §5.5: accuracy on segments labelled ignore with note self_handled. */
  self_handled: { correct: number; total: number };
  usage: { calls_per_message: number | null; tokens_per_message: number | null; calls: number; input_tokens: number; output_tokens: number } | null;
  /** Seconds from a covered message to its decision. */
  wait_sec: { mean: number | null; p90: number | null; max: number | null };
  notes: string[];
};

/** Labels are one conclusion per segment; a segment's prediction is the strongest conclusion covering it. */
export const PREDICTION_PRIORITY: ReplayConclusion[] = ["triage_issue", "reply_draft", "todo", "reminder", "remember", "needs_review", "ignore"];
/** Kinds that produce something the user has to handle; two of the same for one segment is a duplicate. */
const DUPLICATE_KINDS = new Set<ReplayConclusion>(["reply_draft", "todo", "triage_issue"]);
/** Predicted value for a labelled segment none of whose messages was triage-eligible (context_only tier). */
export const NOT_TRIAGED = "not_triaged";
/** Predicted value for a labelled segment with eligible messages but no decision. */
export const NO_DECISION = "no_decision";

export type ReplayProject = { id: string; name: string };

export type ScoreOptions = {
  /** Projects known to the run, so a label may name either the id or the display name. */
  projects?: ReplayProject[];
  /** Segment gap used for the duplicate metric; the label sheet uses 10 minutes. */
  gapMinutes?: number;
};

export function scoreReplay(
  predictions: ReplayPredictions, events: SourceEventLine[], labels: SegmentLabel[], options: ScoreOptions = {}
): ReplayMetrics {
  const byId = new Map(events.map((event) => [event.id, event]));
  const selfIds = new Set(events.filter((event) => event.is_self).map((event) => event.id));
  const others = events.filter((event) => !event.is_self);
  const active = predictions.decisions.filter((decision) => decision.status === "active" && decision.conclusion !== "superseded");
  const notes = [...predictions.notes];
  const unknown = new Set(active.flatMap((decision) => decision.event_ids).filter((id) => !byId.has(id)));
  if (unknown.size > 0) notes.push(`${unknown.size} decision event id(s) not found in events.jsonl; ignored`);

  const self_errors = active.filter((decision) =>
    decision.reply_target_self || (decision.conclusion !== "ignore" && decision.event_ids.some((id) => selfIds.has(id)))
  ).length;

  const eligible = new Set(predictions.triage_event_ids.filter((id) => byId.has(id) && !selfIds.has(id)));
  const coveredIds = new Set(active.flatMap((decision) => decision.event_ids).filter((id) => eligible.has(id)));
  const coverage = { covered: coveredIds.size, total: eligible.size, rate: ratio(coveredIds.size, eligible.size) };

  const decisionsOf = new Map<string, ReplayDecision[]>();
  for (const decision of active) {
    for (const id of new Set(decision.event_ids)) decisionsOf.set(id, [...(decisionsOf.get(id) ?? []), decision]);
  }

  const segments = cutReplaySegments(events, { gapMinutes: options.gapMinutes ?? 10 });
  const duplicates = countDuplicates(active, segments);

  const confusion: ReplayMetrics["confusion"] = {};
  let correct = 0;
  let replyFalsePositives = 0;
  const selfHandled = { correct: 0, total: 0 };
  const segmentOf = new Map<string, SegmentLabel>();
  for (const label of labels) {
    for (const id of label.event_ids) segmentOf.set(id, label);
    const covering = uniqueDecisions(label.event_ids.flatMap((id) => decisionsOf.get(id) ?? []));
    const predicted = segmentPrediction(label, covering, eligible);
    if (predicted === label.conclusion) correct++;
    const row = confusion[label.conclusion] ??= {};
    row[predicted] = (row[predicted] ?? 0) + 1;
    if (label.conclusion === "ignore" && covering.some((decision) => decision.conclusion === "reply_draft")) replyFalsePositives++;
    if (label.conclusion === "ignore" && label.note.trim().toLowerCase() === "self_handled") {
      selfHandled.total++;
      if (predicted === "ignore") selfHandled.correct++;
    }
  }

  const project = projectErrors(active, segmentOf, options.projects ?? []);
  if (project.unlabelled > 0) notes.push(`${project.unlabelled} triage_issue decision(s) outside labelled segments; project not checked`);

  const usage = predictions.usage
    ? {
      calls: predictions.usage.calls,
      input_tokens: predictions.usage.input_tokens,
      output_tokens: predictions.usage.output_tokens,
      calls_per_message: ratio(predictions.usage.calls, predictions.usage.messages),
      tokens_per_message: ratio(predictions.usage.input_tokens + predictions.usage.output_tokens, predictions.usage.messages)
    }
    : null;

  return {
    variant: predictions.variant,
    params: predictions.params,
    self_errors,
    project_errors: project.errors,
    project_checked: project.checked,
    duplicates,
    coverage,
    others_total: others.length,
    accuracy: { correct, total: labels.length, rate: ratio(correct, labels.length) },
    confusion,
    reply_false_positives: replyFalsePositives,
    self_handled: selfHandled,
    usage,
    wait_sec: waitStats(active, byId, eligible),
    notes
  };
}

/** True when any string inside the reply target equals one of the user's own ids. */
export function mentionsAny(value: unknown, keys: Set<string>): boolean {
  if (keys.size === 0) return false;
  if (typeof value === "string") return keys.has(value.trim());
  if (Array.isArray(value)) return value.some((item) => mentionsAny(item, keys));
  if (value && typeof value === "object") return Object.values(value).some((item) => mentionsAny(item, keys));
  return false;
}

function segmentPrediction(label: SegmentLabel, covering: ReplayDecision[], eligible: Set<string>): string {
  if (covering.length === 0) return label.event_ids.some((id) => eligible.has(id)) ? NO_DECISION : NOT_TRIAGED;
  for (const conclusion of PREDICTION_PRIORITY) {
    if (covering.some((decision) => decision.conclusion === conclusion)) return conclusion;
  }
  return covering[0]!.conclusion;
}

/**
 * "Same thing in the same chat" is approximated by the replay segment (same chat, gaps ≤ 10 min):
 * a decision belongs to the segment of the latest message it covers; per segment and kind every
 * active reply draft / todo / issue beyond the first is a duplicate.
 */
function countDuplicates(active: ReplayDecision[], segments: ReplaySegment[]): number {
  const segmentOfEvent = new Map<string, string>();
  const order = new Map<string, number>();
  for (const segment of segments) {
    segment.messages.forEach((message) => {
      segmentOfEvent.set(message.id, segment.id);
      order.set(message.id, Date.parse(message.occurred_at));
    });
  }
  const counts = new Map<string, number>();
  for (const decision of active) {
    if (!DUPLICATE_KINDS.has(decision.conclusion)) continue;
    const known = decision.event_ids.filter((id) => segmentOfEvent.has(id));
    if (known.length === 0) continue;
    const last = known.reduce((best, id) => (order.get(id)! > order.get(best)! ? id : best));
    const key = `${segmentOfEvent.get(last)}\u0000${decision.conclusion}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let duplicates = 0;
  for (const count of counts.values()) duplicates += Math.max(0, count - 1);
  return duplicates;
}

function projectErrors(
  active: ReplayDecision[], segmentOf: Map<string, SegmentLabel>, projects: ReplayProject[]
): { errors: number | null; checked: number; unlabelled: number } {
  const issues = active.filter((decision) => decision.conclusion === "triage_issue");
  if (issues.some((decision) => decision.project_id === null)) return { errors: null, checked: 0, unlabelled: 0 };
  const canonical = projectCanonicalizer(projects);
  let errors = 0;
  let checked = 0;
  let unlabelled = 0;
  for (const decision of issues) {
    const label = decision.event_ids.map((id) => segmentOf.get(id)).find((item) => item !== undefined);
    if (!label) { unlabelled++; continue; }
    checked++;
    if (decision.project_confirmation_required) continue;
    if (canonical(decision.project_id ?? "") !== canonical(label.project)) errors++;
  }
  return { errors, checked, unlabelled };
}

/** Labels hold whatever the user typed: project id or name, any case. */
export function projectCanonicalizer(projects: ReplayProject[]): (value: string) => string {
  const map = new Map<string, string>();
  for (const project of projects) {
    map.set(normalize(project.id), normalize(project.id));
    if (project.name.trim() !== "") map.set(normalize(project.name), normalize(project.id));
  }
  return (value) => map.get(normalize(value)) ?? normalize(value);
}

function waitStats(active: ReplayDecision[], byId: Map<string, SourceEventLine>, eligible: Set<string>): ReplayMetrics["wait_sec"] {
  const first = new Map<string, number>();
  for (const decision of active) {
    const at = Date.parse(decision.created_at);
    if (!Number.isFinite(at)) continue;
    for (const id of decision.event_ids) {
      if (!eligible.has(id)) continue;
      const previous = first.get(id);
      if (previous === undefined || at < previous) first.set(id, at);
    }
  }
  const waits = [...first].map(([id, at]) => Math.max(0, (at - Date.parse(byId.get(id)!.occurred_at)) / 1000)).sort((a, b) => a - b);
  if (waits.length === 0) return { mean: null, p90: null, max: null };
  const mean = waits.reduce((sum, value) => sum + value, 0) / waits.length;
  return { mean: round(mean), p90: round(waits[Math.min(waits.length - 1, Math.ceil(waits.length * 0.9) - 1)]!), max: round(waits[waits.length - 1]!) };
}

function uniqueDecisions(decisions: ReplayDecision[]): ReplayDecision[] {
  return [...new Set(decisions)];
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? round(numerator / denominator, 4) : null;
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

/** Markdown report: one column per variant, rows in the order of the §10.3 table. */
export function renderReplayReport(metrics: ReplayMetrics[]): string {
  const header = `| 指标 | 门禁 | ${metrics.map((item) => item.variant).join(" | ")} |`;
  const divider = `| --- | --- | ${metrics.map(() => "---").join(" | ")} |`;
  const row = (name: string, gate: string, cell: (item: ReplayMetrics) => string) =>
    `| ${name} | ${gate} | ${metrics.map(cell).join(" | ")} |`;
  const pct = (value: number | null) => value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
  const num = (value: number | null | undefined, digits = 2) => value === null || value === undefined ? "n/a" : String(Number(value.toFixed(digits)));
  const lines = [
    "# 分拣回放评测（TD-1 10.3）",
    "",
    "门禁列只是 10.3 的目标值，是否通过由人工 Issue 判定。",
    "",
    header,
    divider,
    row("针对本人的错误结论", "0", (item) => String(item.self_errors)),
    row("项目归属错误", "0", (item) => item.project_errors === null ? "n/a" : `${item.project_errors}（查 ${item.project_checked}）`),
    row("重复结论", "低于朱雀，目标 0", (item) => String(item.duplicates)),
    row("覆盖率", "100%", (item) => `${pct(item.coverage.rate)}（${item.coverage.covered}/${item.coverage.total}）`),
    row("结论准确率", "记录", (item) => `${pct(item.accuracy.rate)}（${item.accuracy.correct}/${item.accuracy.total}）`),
    row("回复误报", "记录", (item) => String(item.reply_false_positives)),
    row("本人已处理（self_handled）判 ignore", "记录", (item) => `${item.self_handled.correct}/${item.self_handled.total}`),
    row("每条消息模型调用", "记录（朱雀每批 2.2）", (item) => num(item.usage?.calls_per_message)),
    row("每条消息 token", "记录", (item) => num(item.usage?.tokens_per_message, 0)),
    row("平均等待（秒）", "记录", (item) => num(item.wait_sec.mean, 1)),
    row("P90 等待（秒）", "记录", (item) => num(item.wait_sec.p90, 1)),
    "",
    "## 混淆矩阵（行：标注；列：预测）",
    ""
  ];
  for (const item of metrics) {
    const predicted = [...new Set(Object.values(item.confusion).flatMap((rowValue) => Object.keys(rowValue)))].sort();
    lines.push(`### ${item.variant}`, "");
    if (predicted.length === 0) { lines.push("（无标注）", ""); continue; }
    lines.push(`| 标注 \\ 预测 | ${predicted.join(" | ")} |`, `| --- | ${predicted.map(() => "---").join(" | ")} |`);
    for (const [label, values] of Object.entries(item.confusion).sort()) {
      lines.push(`| ${label} | ${predicted.map((key) => String(values[key] ?? 0)).join(" | ")} |`);
    }
    lines.push("");
  }
  const notes = metrics.filter((item) => item.notes.length > 0);
  if (notes.length > 0) {
    lines.push("## 说明", "");
    for (const item of notes) for (const note of item.notes) lines.push(`- ${item.variant}：${note}`);
    lines.push("");
  }
  return lines.join("\n");
}
