import type { RunnerDatabase } from "../database.ts";
import { jsonArray, jsonObject, objectArray, objectValue, positiveInteger, requiredString, requiredStringList, runStatus, stringList } from "./intakeRunSupport.ts";
import type { JsonObject } from "../../util/values.ts";
import { cleanString, numberValue as confidence } from "../../util/values.ts";
import type { SQLValue } from "../sql.ts";
import { integerRow as integerValue } from "./imReplyOutboxSupport.ts";
import { requiredJsonString as jsonText } from "./contextBundles.ts";

export type IntakeRunStatus = "running" | "succeeded" | "failed";

export type IntakeRunInput = {
  bundle_id: number;
  error?: string;
  ignored_groups?: JsonObject[];
  input_summary?: JsonObject;
  model?: string;
  model_policy_id?: string;
  schema_output?: JsonObject;
  skill_id: string;
  status?: IntakeRunStatus;
};

export type IntakeRunRecord = Required<IntakeRunInput> & {
  created_at: string;
  error: string;
  id: number;
  ignored_groups_json: string;
  input_summary_json: string;
  schema_output_json: string;
  updated_at: string;
};

export type IntakeRunPatch = Partial<Omit<IntakeRunInput, "bundle_id" | "skill_id">>;

export type IntakeRunFilter = { bundleId?: number; limit?: number; status?: IntakeRunStatus };

/** TD-1 3.4：`todo` 是用户本人的待办，复用 attention_inbox_items。 */
export type AttentionInboxItemKind = "attention" | "todo";

export type AttentionInboxItemInput = {
  actor_refs?: string[];
  kind?: AttentionInboxItemKind;
  bundle_id: number;
  confidence: number;
  evidence_refs: string[];
  intake_run_id: number;
  primary_intent: string;
  schema_item?: JsonObject;
  secondary_intents?: string[];
  source: string;
  status?: string;
  suggested_actions: string[];
  summary: string;
  target_hints?: JsonObject[];
  title: string;
  urgency?: string;
};

export type AttentionInboxItemRecord = Required<AttentionInboxItemInput> & {
  actor_refs_json: string;
  created_at: string;
  evidence_refs_json: string;
  id: number;
  schema_item_json: string;
  secondary_intents_json: string;
  suggested_actions_json: string;
  target_hints_json: string;
  updated_at: string;
};

export type AttentionInboxItemStatus = "new" | "triaged" | "proposal_created" | "actioned" | "ignored" | "failed";

export type AttentionInboxItemFilter = {
  intakeRunId?: number;
  limit?: number;
  source?: string;
  status?: string;
  statuses?: AttentionInboxItemStatus[];
};

export const RUN_COLUMNS = `id, bundle_id, skill_id, model_policy_id, model,
  input_summary_json, schema_output_json, ignored_groups_json, error, status,
  created_at, updated_at`;

export const ITEM_COLUMNS = `id, source, bundle_id, intake_run_id, title, summary, kind,
  primary_intent, secondary_intents_json, suggested_actions_json, confidence,
  urgency, evidence_refs_json, actor_refs_json, target_hints_json,
  schema_item_json, status, created_at, updated_at`;

export function getIntakeRun(db: RunnerDatabase, id: number): IntakeRunRecord | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db.sqlite.query<Record<string, unknown>, [number]>(
    `select ${RUN_COLUMNS} from intake_runs where id=?`
  ).get(id);
  return row ? mapRun(row) : null;
}

export function getAttentionInboxItem(db: RunnerDatabase, id: number): AttentionInboxItemRecord | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db.sqlite.query<Record<string, unknown>, [number]>(
    `select ${ITEM_COLUMNS} from attention_inbox_items where id=?`
  ).get(id);
  return row ? mapItem(row) : null;
}

export function normalizeRun(input: IntakeRunInput, timestamp: Date): IntakeRunRecord {
  const bundleID = positiveInteger(input.bundle_id, "bundle_id");
  const skillID = requiredString(input.skill_id, "skill_id");
  const ignored = objectArray(input.ignored_groups);
  const output = objectValue(input.schema_output);
  return {
    id: 0, bundle_id: bundleID, skill_id: skillID,
    model_policy_id: cleanString(input.model_policy_id), model: cleanString(input.model),
    input_summary: objectValue(input.input_summary), schema_output: output,
    ignored_groups: ignored, error: cleanString(input.error),
    status: runStatus(input.status), input_summary_json: JSON.stringify(objectValue(input.input_summary)),
    schema_output_json: JSON.stringify(output), ignored_groups_json: JSON.stringify(ignored),
    created_at: timestamp.toISOString(), updated_at: timestamp.toISOString()
  };
}

export function normalizeItem(input: AttentionInboxItemInput, timestamp: Date): AttentionInboxItemRecord {
  const schemaItem = objectValue(input.schema_item);
  return {
    id: 0, source: requiredString(input.source, "source"),
    bundle_id: positiveInteger(input.bundle_id, "bundle_id"),
    intake_run_id: positiveInteger(input.intake_run_id, "intake_run_id"),
    title: requiredString(input.title, "title"), summary: requiredString(input.summary, "summary"),
    kind: input.kind === "todo" ? "todo" : "attention", primary_intent: requiredString(input.primary_intent, "primary_intent"),
    secondary_intents: stringList(input.secondary_intents), suggested_actions: stringList(input.suggested_actions),
    confidence: confidence(input.confidence), urgency: cleanString(input.urgency),
    evidence_refs: requiredStringList(input.evidence_refs, "evidence_refs"),
    actor_refs: stringList(input.actor_refs), target_hints: objectArray(input.target_hints),
    schema_item: schemaItem, status: itemStatus(input.status),
    secondary_intents_json: JSON.stringify(stringList(input.secondary_intents)),
    suggested_actions_json: JSON.stringify(stringList(input.suggested_actions)),
    evidence_refs_json: JSON.stringify(requiredStringList(input.evidence_refs, "evidence_refs")),
    actor_refs_json: JSON.stringify(stringList(input.actor_refs)),
    target_hints_json: JSON.stringify(objectArray(input.target_hints)),
    schema_item_json: JSON.stringify(schemaItem),
    created_at: timestamp.toISOString(), updated_at: timestamp.toISOString()
  };
}

export function mapRun(row: Record<string, unknown>): IntakeRunRecord {
  return {
    id: integerValue(row.id, "intake_runs.id"),
    bundle_id: integerValue(row.bundle_id, "intake_runs.bundle_id"),
    skill_id: requiredString(row.skill_id, "intake_runs.skill_id"),
    model_policy_id: cleanString(row.model_policy_id), model: cleanString(row.model),
    input_summary: jsonObject(row.input_summary_json), schema_output: jsonObject(row.schema_output_json),
    ignored_groups: objectArray(jsonArray(row.ignored_groups_json)), error: cleanString(row.error),
    status: runStatus(row.status), input_summary_json: jsonText(row.input_summary_json, "{}"),
    schema_output_json: jsonText(row.schema_output_json, "{}"),
    ignored_groups_json: jsonText(row.ignored_groups_json, "[]"),
    created_at: requiredString(row.created_at, "intake_runs.created_at"),
    updated_at: requiredString(row.updated_at, "intake_runs.updated_at")
  };
}

export function mapItem(row: Record<string, unknown>): AttentionInboxItemRecord {
  return {
    id: integerValue(row.id, "attention_inbox_items.id"), source: requiredString(row.source, "source"),
    bundle_id: integerValue(row.bundle_id, "bundle_id"),
    intake_run_id: integerValue(row.intake_run_id, "intake_run_id"),
    title: requiredString(row.title, "title"), summary: requiredString(row.summary, "summary"),
    kind: row.kind === "todo" ? "todo" : "attention", primary_intent: requiredString(row.primary_intent, "primary_intent"),
    secondary_intents: stringList(jsonArray(row.secondary_intents_json)),
    suggested_actions: stringList(jsonArray(row.suggested_actions_json)),
    confidence: confidence(row.confidence), urgency: cleanString(row.urgency),
    evidence_refs: stringList(jsonArray(row.evidence_refs_json)), actor_refs: stringList(jsonArray(row.actor_refs_json)),
    target_hints: objectArray(jsonArray(row.target_hints_json)), schema_item: jsonObject(row.schema_item_json),
    status: itemStatus(row.status), secondary_intents_json: jsonText(row.secondary_intents_json, "[]"),
    suggested_actions_json: jsonText(row.suggested_actions_json, "[]"),
    evidence_refs_json: jsonText(row.evidence_refs_json, "[]"), actor_refs_json: jsonText(row.actor_refs_json, "[]"),
    target_hints_json: jsonText(row.target_hints_json, "[]"), schema_item_json: jsonText(row.schema_item_json, "{}"),
    created_at: requiredString(row.created_at, "created_at"), updated_at: requiredString(row.updated_at, "updated_at")
  };
}

export function itemListQuery(filter: AttentionInboxItemFilter): { args: SQLValue[]; where: string } {
  const query = itemWhere(filter);
  return { args: [...query.args, listLimit(filter.limit, 100)], where: query.where };
}

function itemWhere(filter: Omit<AttentionInboxItemFilter, "limit">): { args: SQLValue[]; where: string } {
  const clauses: string[] = [];
  const args: SQLValue[] = [];
  if (filter.intakeRunId) addClause(clauses, args, "intake_run_id=?", filter.intakeRunId);
  if (cleanString(filter.source) !== "") addClause(clauses, args, "source=?", cleanString(filter.source));
  const statuses = [...new Set([
    cleanString(filter.status),
    ...(filter.statuses ?? [])
  ].filter(Boolean))];
  if (statuses.length > 0) {
    clauses.push(`status in (${statuses.map(() => "?").join(", ")})`);
    args.push(...statuses);
  }
  return { args, where: clauses.length > 0 ? ` where ${clauses.join(" and ")}` : "" };
}

export function runListQuery(filter: IntakeRunFilter): { args: SQLValue[]; where: string } {
  const clauses: string[] = [];
  const args: SQLValue[] = [];
  if (filter.bundleId) addClause(clauses, args, "bundle_id=?", filter.bundleId);
  if (filter.status) addClause(clauses, args, "status=?", runStatus(filter.status));
  args.push(listLimit(filter.limit, 100));
  return { args, where: clauses.length > 0 ? ` where ${clauses.join(" and ")}` : "" };
}

function listLimit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? Math.min(value, 500) : fallback;
}

export function itemStatus(value: unknown): AttentionInboxItemStatus {
  const status = cleanString(value);
  return isAttentionInboxItemStatus(status) ? status : "new";
}

function isAttentionInboxItemStatus(value: string): value is AttentionInboxItemStatus {
  return ["new", "triaged", "proposal_created", "actioned", "ignored", "failed"].includes(value);
}

export function runInsertColumns(): string {
  return `bundle_id, skill_id, model_policy_id, model, input_summary_json,
    schema_output_json, ignored_groups_json, error, status, created_at, updated_at`;
}

export function itemInsertColumns(): string {
  return `source, bundle_id, intake_run_id, title, summary, kind, primary_intent,
    secondary_intents_json, suggested_actions_json, confidence, urgency,
    evidence_refs_json, actor_refs_json, target_hints_json, schema_item_json,
    status, created_at, updated_at`;
}

export function runInsertValues(record: IntakeRunRecord): SQLValue[] {
  return [record.bundle_id, record.skill_id, record.model_policy_id, record.model,
    record.input_summary_json, record.schema_output_json, record.ignored_groups_json,
    record.error, record.status, record.created_at, record.updated_at];
}

export function itemValues(record: AttentionInboxItemRecord): SQLValue[] {
  return [record.source, record.bundle_id, record.intake_run_id, record.title, record.summary,
    record.kind, record.primary_intent, record.secondary_intents_json, record.suggested_actions_json,
    record.confidence, record.urgency, record.evidence_refs_json, record.actor_refs_json,
    record.target_hints_json, record.schema_item_json, record.status, record.created_at, record.updated_at];
}

export function requireIntakeRun(db: RunnerDatabase, id: number): IntakeRunRecord {
  const run = getIntakeRun(db, id);
  if (!run) throw new Error(`intake run not found: ${id}`);
  return run;
}

export function requireAttentionInboxItem(db: RunnerDatabase, id: number): AttentionInboxItemRecord {
  const item = getAttentionInboxItem(db, id);
  if (!item) throw new Error(`attention inbox item not found: ${id}`);
  return item;
}

function addClause(clauses: string[], args: SQLValue[], clause: string, value: SQLValue): void {
  clauses.push(clause);
  args.push(value);
}
