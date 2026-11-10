import { prepareReplayCorrections, type ReplayCorrectionLabel } from "./replayCorrections.ts";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../../db/database.ts";
import { getActionProposal } from "../../../db/repositories/pi/actionProposals.ts";
import { ingestInboxEvent } from "../inboxIngest.ts";
import { createInboxScheduler } from "../inboxScheduler.ts";
import type { PluginDefaultTiers } from "../inboxTier.ts";
import type { SourceEventLine } from "../sourceEvent.ts";
import type { TriageSelfProfile } from "../triageContext.ts";
import { createInboxTriageHandler, type TriageModel } from "../triageRunner.ts";
import {
  mentionsAny, REPLAY_PREDICTIONS_VERSION, type ReplayConclusion, type ReplayDecision, type ReplayPredictions, type ReplayProject
} from "./replayMetrics.ts";

/**
 * Offline replay of the new triage path (ADR-XW-0098 TD-1 §10.3, variant c).
 *
 * events.jsonl is fed through `inboxIngest` into a fresh database under a virtual clock; the real
 * scheduler and triage runner run in between, at the exact `due_at` of each chat. Triage itself takes
 * no virtual time (model latency is not part of the quiet-window comparison). The model is injected:
 * the fake model for smoke runs and tests, or the PI triage model for a real evaluation.
 *
 * The jsonl-file plugin delivers lines through the same `ingestInboxEvent` (TD-2 P2 acceptance test);
 * the replay calls it directly because the plugin poll loop runs on wall-clock time.
 */
export const REPLAY_SOURCE = "jsonl-file";

export type ReplayRunOptions = {
  /** Directory for the replay database; created fresh, must not hold another database. */
  stateDir: string;
  quietSec: number;
  maxWaitSec: number;
  model: TriageModel;
  /** Shown in the report, e.g. `fake` or `openai/gpt-5-mini`. */
  modelLabel: string;
  variant?: string;
  source?: string;
  /** Extra self ids for the host's is_self check; self events in events.jsonl are trusted as-is. */
  selfIds?: string[];
  pluginDefaultTiers?: PluginDefaultTiers;
  /** Projects offered to the model for triage_issue (TD-1 §7.4). */
  projects?: ReplayProject[];
  rules?: { compiled: string; hash: string };
  self?: TriageSelfProfile;
  timeZone?: string;
  /** 显式提供标注才启用历史纠正。 */
  correctionLabels?: ReplayCorrectionLabel[];
  concurrency?: number;
  /** Safety valve for the virtual-clock loop. */
  maxSteps?: number;
};

export type ReplayRunResult = { predictions: ReplayPredictions; databasePath: string };

export async function runReplay(events: SourceEventLine[], options: ReplayRunOptions): Promise<ReplayRunResult> {
  const db = await openDatabase({ stateDir: options.stateDir });
  try {
    const predictions = await replayInto(db, events, options);
    return { predictions, databasePath: db.path };
  } finally {
    db.close();
  }
}

async function replayInto(db: RunnerDatabase, events: SourceEventLine[], options: ReplayRunOptions): Promise<ReplayPredictions> {
  if (countRows(db, "external_events") > 0) throw new Error(`replay database is not empty: ${db.path}`);
  seedProjects(db, options.projects ?? []);
  const source = options.source ?? REPLAY_SOURCE;
  const selfKeys = new Set([...(options.selfIds ?? []), ...events.filter((event) => event.is_self).map((event) => event.sender.key)]);
  const usage = { calls: 0, input_tokens: 0, output_tokens: 0 };
  const model: TriageModel = async (request) => {
    usage.calls++;
    const response = await options.model(request);
    usage.input_tokens += Math.max(0, response.inputTokens ?? 0);
    usage.output_tokens += Math.max(0, response.outputTokens ?? 0);
    return response;
  };

  let clockMs = 0;
  const errors: Error[] = [];
  const now = () => new Date(clockMs);
  const triage = createInboxTriageHandler(db, {
    model, now, rules: options.rules ?? { compiled: "", hash: "" }, self: options.self, timeZone: options.timeZone
  });
  const corrections = options.correctionLabels && prepareReplayCorrections(db, events, options.correctionLabels, options.projects ?? []);
  const scheduler = createInboxScheduler(db, {
    now,
    quietSec: options.quietSec,
    maxWaitSec: options.maxWaitSec,
    concurrency: options.concurrency ?? 4,
    onError: (error) => { errors.push(error instanceof Error ? error : new Error(String(error))); },
    triage: (job, signal) => {
      corrections?.(job);
      return triage(job, signal);
    }
  });

  const maxSteps = options.maxSteps ?? 100_000;
  let steps = 0;
  /** Runs every triage that falls due strictly before `limitMs` (or all of them). */
  const drain = async (limitMs: number) => {
    for (;;) {
      const due = nextDueMs(db);
      if (due === null || due >= limitMs) return;
      if (++steps > maxSteps) throw new Error(`replay did not settle after ${maxSteps} scheduler steps`);
      clockMs = Math.max(clockMs, due);
      if (scheduler.tick() === 0 && nextDueMs(db) === due) clockMs++;
      await scheduler.idle();
      if (errors.length > 0) throw errors[0]!;
    }
  };

  const ordered = [...events].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id.localeCompare(b.id));
  const triageEventIds: string[] = [];
  for (const event of ordered) {
    const at = Date.parse(event.occurred_at);
    await drain(at);
    clockMs = Math.max(clockMs, at);
    const result = ingestInboxEvent(db, event, {
      source, selfIds: options.selfIds, pluginDefaultTiers: options.pluginDefaultTiers,
      quietSec: options.quietSec, maxWaitSec: options.maxWaitSec, now: now()
    });
    if (result.status === "stored" && result.inboxStatus === "pending") triageEventIds.push(event.id);
  }
  await drain(Number.POSITIVE_INFINITY);

  const notes: string[] = [];
  const failed = db.sqlite.query<{ n: number }, []>("select count(*) as n from inbox_chats where state='failed'").get()!.n;
  if (failed > 0) notes.push(`${failed} chat(s) ended in state failed`);
  const pending = db.sqlite.query<{ n: number }, []>("select count(*) as n from external_events where inbox_status='pending'").get()!.n;
  if (pending > 0) notes.push(`${pending} message(s) still pending after replay`);

  return {
    version: REPLAY_PREDICTIONS_VERSION,
    variant: options.variant ?? `xuanwu q${options.quietSec} w${options.maxWaitSec}${corrections ? " + corrections" : ""}`,
    params: { quiet_sec: options.quietSec, max_wait_sec: options.maxWaitSec, model: options.modelLabel, ...(corrections ? { with_corrections: true } : {}) },
    triage_event_ids: triageEventIds,
    decisions: collectDecisions(db, selfKeys),
    usage: { ...usage, messages: triageEventIds.length },
    notes
  };
}

function nextDueMs(db: RunnerDatabase): number | null {
  const row = db.sqlite.query<{ due: string | null }, []>(
    "select min(due_at) as due from inbox_chats where state in ('collecting','waiting_model') and due_at<>''"
  ).get();
  if (!row?.due) return null;
  const parsed = Date.parse(row.due);
  return Number.isFinite(parsed) ? parsed : null;
}

type DecisionRow = { conclusion: string; event_ids_json: string; project_id: string; proposal_id: string; status: string; created_at: string };

function collectDecisions(db: RunnerDatabase, selfKeys: Set<string>): ReplayDecision[] {
  const external = new Map<number, { external_id: string; is_self: number }>();
  for (const row of db.sqlite.query<{ id: number; external_id: string; is_self: number }, []>(
    "select id, external_id, is_self from external_events"
  ).all()) external.set(row.id, row);
  const rows = db.sqlite.query<DecisionRow, []>(
    "select conclusion, event_ids_json, project_id, proposal_id, status, created_at from inbox_decisions order by id"
  ).all();
  return rows.map((row) => {
    const ids = parseIds(row.event_ids_json);
    const payload = row.proposal_id ? getActionProposal(db, row.proposal_id)?.actions[0]?.payload ?? {} : {};
    const target = typeof payload.external_event_id === "number" ? external.get(payload.external_event_id) : undefined;
    return {
      conclusion: row.conclusion as ReplayConclusion,
      event_ids: ids.map((id) => external.get(id)?.external_id ?? `db:${id}`),
      project_id: row.conclusion === "triage_issue" ? String(payload.project_id ?? row.project_id ?? "") : row.project_id,
      project_confirmation_required: payload.project_confirmation_required === true,
      reply_target_self: row.conclusion === "reply_draft" && (target?.is_self === 1 || mentionsAny(payload.reply_target, selfKeys)),
      created_at: row.created_at,
      status: row.status === "superseded" ? "superseded" : "active"
    };
  });
}

/** Inserts the offered projects directly: the replay must not validate cwd paths or start supervisors. */
function seedProjects(db: RunnerDatabase, projects: ReplayProject[]): void {
  const at = new Date(0).toISOString();
  projects.forEach((project, index) => {
    db.sqlite.run(
      "insert or ignore into projects (id, name, cwd, sort_order, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
      [project.id, project.name || project.id, `/replay/projects/${project.id}`, index + 1, at, at]
    );
  });
}

function parseIds(json: string): number[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((item): item is number => typeof item === "number") : [];
  } catch {
    return [];
  }
}

function countRows(db: RunnerDatabase, table: string): number {
  return db.sqlite.query<{ n: number }, []>(`select count(*) as n from ${table}`).get()!.n;
}

/** Path of the replay database inside a run directory. */
export function replayStateDir(runDir: string): string {
  return join(runDir, "state");
}

const SEGMENT_LINE = /^\[e(\d+)\] [^\n]*?：(.*)$/gm;
const QUESTION = /[?？]|吗|能不能|可以.*吗|麻烦|帮忙|请/;

/**
 * Deterministic stand-in for the triage model (smoke runs, tests): a segment that asks something
 * gets one reply draft covering all its messages, anything else is ignored. It is not a baseline.
 */
export function createFakeTriageModel(): TriageModel {
  return async (request) => {
    // Only messages to triage carry `e<id>` refs; context and prior messages use `c<id>`.
    const refs: string[] = [];
    let asks = false;
    for (const match of request.userPrompt.matchAll(SEGMENT_LINE)) {
      refs.push(`e${match[1]}`);
      if (QUESTION.test(match[2] ?? "")) asks = true;
    }
    const decisions = refs.length === 0 ? [] : [asks
      ? { event_refs: refs, conclusion: "reply_draft", reason: "fake: question", purpose: "回应对方的问题", draft: "收到，我看一下再回复你。", risk: "low", confidence: 0.5 }
      : { event_refs: refs, conclusion: "ignore", reason: "fake: no question", risk: "low", confidence: 0.5 }];
    return {
      output: { decisions, summary: "fake" },
      model: "fake/replay",
      inputTokens: Math.ceil(request.userPrompt.length / 2),
      outputTokens: 40
    };
  };
}
