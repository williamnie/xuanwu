import { cleanString, type JsonObject, arrayValue, stringList, objectValue as recordValue, sortedUnique } from "../util/values.ts";
import type { ToolCallAuditContext } from "../pi/actions/toolCallAudit.ts";
import { createPiActionEvent } from "../db/repositories/pi.ts";
import type { RunnerDatabase } from "../db/database.ts";
import type { SkillMetadata } from "./registry.ts";
import type { WorkflowStage } from "../workflows/manifest.ts";
import { type AssistantToolRegistrySnapshot, loadAssistantToolRegistrySnapshot } from "../pi/tools/toolRegistrySnapshot.ts";
import type { EventBus } from "../events/bus.ts";
import type { ToolPermission } from "../pi/tools/toolProviderEnvelope.ts";
import { validateSchema, validateWorkflowBoundary, validateToolGrants, invokeGrantedTool } from "./runtimeTools.ts";
import { BUILTIN_DOMAIN_PROPOSAL_HANDLER, runBuiltinDomainProposalSkill } from "./builtinDomainProposal.ts";
import type { AttentionInboxItemRecord } from "../db/repositories/intakeRuns.ts";

export function recordRunEvent(
  db: RunnerDatabase,
  audit: ToolCallAuditContext,
  runID: string,
  eventType: string,
  status: string,
  payload: JsonObject,
  error = ""
): void {
  createPiActionEvent(db, {
    action_id: runID,
    actor: "skill_runtime",
    conversation_id: audit.conversationID,
    decision: status,
    error,
    event_type: eventType,
    issue_id: audit.issueID ?? 0,
    payload_json: JSON.stringify({ ...payload, status }),
    project_id: audit.projectID,
    reason: `skill runtime ${status}`
  });
}

export function auditContext(input: ExecuteSkillRuntimeInput): ToolCallAuditContext {
  return {
    conversationID: cleanString(input.auditContext?.conversationID),
    delegationID: cleanString(input.auditContext?.delegationID),
    heartbeatID: cleanString(input.auditContext?.heartbeatID),
    issueID: input.auditContext?.issueID,
    projectID: cleanString(input.auditContext?.projectID),
    source: cleanString(input.auditContext?.source) || "skill_runtime"
  };
}

export function normalizeFailure(error: unknown): { code: string; message: string; status: "failed" | "timeout" } {
  const code = error instanceof SkillRuntimeError ? error.code : "handler_failed";
  return {
    code,
    message: error instanceof Error ? error.message : String(error),
    status: code === "skill_timeout" ? "timeout" : "failed"
  };
}

export type SkillRuntimeHandlerContext = {
  abortSignal: AbortSignal;
  invokeTool: (grant: string, input?: JsonObject) => Promise<unknown>;
  skillID: string;
};

export type SkillRuntimeHandler = (
  input: Readonly<JsonObject>,
  context: SkillRuntimeHandlerContext
) => Promise<unknown> | unknown;

export type SkillRuntimeWorkflowContext = {
  manifest_ref: string;
  stage: WorkflowStage;
};

export type ExecuteSkillRuntimeInput = {
  auditContext?: Partial<ToolCallAuditContext>;
  bus?: EventBus;
  cliConnectorDirs?: string[];
  db: RunnerDatabase;
  env?: Record<string, string | undefined>;
  evidenceRefs?: string[];
  handlers?: Readonly<Record<string, SkillRuntimeHandler>>;
  input: JsonObject;
  runID: string;
  skill: SkillMetadata;
  toolSnapshot?: AssistantToolRegistrySnapshot;
  workflow?: SkillRuntimeWorkflowContext;
};

export type SkillRuntimeRun = {
  evidence_refs: string[];
  handler: string;
  run_id: string;
  sandbox: "capability";
  skill_id: string;
  status: "succeeded";
  timeout_ms: number;
  tool_grants: string[];
  workflow_ref: string;
  workflow_stage_id: string;
};

export type SkillRuntimeResult<TOutput = unknown> = {
  output: TOutput;
  run: SkillRuntimeRun;
};

export class SkillRuntimeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "SkillRuntimeError";
  }
}

export const SKILL_RUNTIME_STARTED_EVENT = "skill_runtime.started";

export const SKILL_RUNTIME_COMPLETED_EVENT = "skill_runtime.completed";

export function inputEvidenceRefs(input: Readonly<JsonObject>): string[] {
  const item = recordValue(input.inbox_item);
  if (Object.keys(item).length > 0) return stringList(item.evidence_refs);
  const bundle = recordValue(input.context_bundle);
  return stringList(bundle.evidence_refs);
}

export function actionCount(output: unknown): number {
  return arrayValue(recordValue(output).action_proposals).length;
}

export function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function safeID(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "run";
}

export function positiveInteger(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : 0;
}

export function validateEvidenceBinding(skill: SkillMetadata, input: Readonly<JsonObject>, output: unknown): void {
  if (skill.kind !== "domain") return;
  const allowed = new Set(inputEvidenceRefs(input));
  const actions = arrayValue(recordValue(output).action_proposals);
  for (const [index, action] of actions.entries()) {
    const refs = stringList(recordValue(action).evidence_refs);
    if (refs.length === 0) throw new SkillRuntimeError("evidence_missing", `action_proposals[${index}] has no evidence refs`);
    const foreign = refs.find((ref) => !allowed.has(ref));
    if (foreign) throw new SkillRuntimeError("evidence_out_of_scope", `action_proposals[${index}] references uncontrolled evidence: ${foreign}`);
  }
}

export const TOOL_PERMISSIONS: ToolPermission[] = ["read", "write", "dangerous"];

export function effectiveMaxPermission(skill: SkillMetadata, workflow: SkillRuntimeWorkflowContext | undefined): ToolPermission {
  const skillMax = skillMaxPermission(skill);
  if (!workflow) return skillMax;
  return permissionRank(workflow.stage.permissions.max_tool_permission) < permissionRank(skillMax)
    ? workflow.stage.permissions.max_tool_permission
    : skillMax;
}

export function skillMaxPermission(skill: SkillMetadata): ToolPermission {
  const value = skill.permissions?.max_tool_permission;
  return typeof value === "string" && TOOL_PERMISSIONS.includes(value as ToolPermission)
    ? value as ToolPermission
    : "read";
}

export function permissionRank(permission: ToolPermission): number {
  return TOOL_PERMISSIONS.indexOf(permission);
}

export const BUILTIN_HANDLERS: Readonly<Record<string, SkillRuntimeHandler>> = {
  [BUILTIN_DOMAIN_PROPOSAL_HANDLER]: (input, context) => runBuiltinDomainProposalSkill(
    recordValue(input.inbox_item) as unknown as AttentionInboxItemRecord,
    context.skillID
  )
};

export function hasBuiltinSkillHandler(handler: string): boolean {
  return Object.hasOwn(BUILTIN_HANDLERS, handler);
}

export async function executeSkillRuntime<TOutput = unknown>(
  input: ExecuteSkillRuntimeInput
): Promise<SkillRuntimeResult<TOutput>> {
  const startedAt = new Date();
  const execution = input.skill.execution;
  const audit = auditContext(input);
  const evidenceRefs = sortedUnique(input.evidenceRefs ?? inputEvidenceRefs(input.input));
  const inputItem = recordValue(input.input.inbox_item);
  const base = {
    contract: "xw.skill-run.v1",
    evidence_refs: evidenceRefs,
    handler: execution?.handler ?? "",
    input_object: input.skill.input_object ?? "",
    item_id: positiveInteger(inputItem.id),
    kind: input.skill.kind ?? "",
    manifest_path: input.skill.runtime_manifest_path ?? "",
    run_id: input.runID,
    sandbox: execution?.sandbox ?? "",
    skill_id: input.skill.id,
    primary_intent: cleanString(inputItem.primary_intent),
    timeout_ms: execution?.timeout_ms ?? 0,
    tool_grants: [...input.skill.required_tools],
    workflow_ref: input.workflow?.manifest_ref ?? "",
    workflow_stage_id: input.workflow?.stage.id ?? ""
  };
  recordRunEvent(input.db, audit, input.runID, SKILL_RUNTIME_STARTED_EVENT, "running", {
    ...base,
    input_validation: "pending",
    output_validation: "pending"
  });

  const controller = new AbortController();
  let active = true;
  try {
    if (!execution) throw new SkillRuntimeError("runtime_not_executable", `skill ${input.skill.id} has no executable runtime`);
    const handler = BUILTIN_HANDLERS[execution.handler] ?? input.handlers?.[execution.handler];
    if (!handler) throw new SkillRuntimeError("handler_not_allowed", `skill handler is not allowlisted: ${execution.handler}`);
    validateWorkflowBoundary(input.skill, input.workflow);
    validateSchema(input.skill.input_schema, input.input, "input");
    const snapshot = input.toolSnapshot ?? loadAssistantToolRegistrySnapshot(input.db, {
      cliConnectorDirs: input.cliConnectorDirs ?? [],
      env: input.env
    });
    validateToolGrants(input.skill, snapshot, input.workflow);
    const frozenInput = deepFreeze(structuredClone(input.input));
    const output = await withTimeout(
      () => handler(frozenInput, {
        abortSignal: controller.signal,
        invokeTool: (grant, params = {}) => invokeGrantedTool(input, snapshot, audit, grant, params, () => active),
        skillID: input.skill.id
      }),
      execution.timeout_ms,
      controller
    );
    validateSchema(input.skill.output_schema, output, "output");
    validateEvidenceBinding(input.skill, frozenInput, output);
    const run: SkillRuntimeRun = {
      evidence_refs: evidenceRefs,
      handler: execution.handler,
      run_id: input.runID,
      sandbox: execution.sandbox,
      skill_id: input.skill.id,
      status: "succeeded",
      timeout_ms: execution.timeout_ms,
      tool_grants: [...input.skill.required_tools],
      workflow_ref: input.workflow?.manifest_ref ?? "",
      workflow_stage_id: input.workflow?.stage.id ?? ""
    };
    recordRunEvent(input.db, audit, input.runID, SKILL_RUNTIME_COMPLETED_EVENT, "succeeded", {
      ...base,
      action_count: actionCount(output),
      duration_ms: Math.max(0, Date.now() - startedAt.getTime()),
      evidence_validation: "passed",
      input_validation: "passed",
      output_validation: "passed"
    });
    return { output: output as TOutput, run };
  } catch (error) {
    const failure = normalizeFailure(error);
    recordRunEvent(input.db, audit, input.runID, SKILL_RUNTIME_COMPLETED_EVENT, failure.status, {
      ...base,
      duration_ms: Math.max(0, Date.now() - startedAt.getTime()),
      error_code: failure.code,
      input_validation: failure.code === "input_schema_invalid" ? "failed" : "unknown",
      output_validation: failure.code === "output_schema_invalid" ? "failed" : "unknown"
    }, failure.message);
    throw error instanceof SkillRuntimeError ? error : new SkillRuntimeError(failure.code, failure.message);
  } finally {
    active = false;
    controller.abort();
  }
}

export async function withTimeout(
  run: () => Promise<unknown> | unknown,
  timeoutMs: number,
  controller: AbortController
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new SkillRuntimeError("skill_timeout", `skill runtime timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
