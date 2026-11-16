import { runtimeMemoryTask } from "./runtimeMemoryTask.ts";
import { neutralize } from "../inbox/triageContext.ts";
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import type { RuntimeSessionInput } from "../../http/pi/piRuntime.ts";
import { retrievePiMemoryContext } from "../memory/memoryContext.ts";
import { listIssueRuns } from "../../db/repositories/issues.ts";
import { projectRunMemoryContext, RUN_MEMORY_RULES } from "../memory/runMemoryContext.ts";
import { cleanString, errorMessage, positiveInteger } from "../../util/values.ts";

const PI_RUNTIME_CONTEXT_SCHEMA_VERSION = "xw.pi-runtime-context.v1" as const;

export type PiRuntimeContextEnvelope = ReturnType<typeof buildPiRuntimeContextEnvelope>;

export function buildPiRuntimeContextEnvelope(db: RunnerDatabase, input: RuntimeSessionInput) {
  const project = input.toolProject ?? input.project;
  const runMemory = ["acceptance", "recovery"].includes(input.promptProfile) && input.issueID && project
    ? projectRunMemoryContext(db, input.issueID, input.issueRunID ?? listIssueRuns(db, input.issueID).at(-1)?.id ?? "", project.id)
    : null;
  const memory = runMemory?.memory ?? retrievePiMemoryContext(db, {
    conversationID: input.conversationID,
    issueID: input.issueID,
    taskDescription: runtimeMemoryTask(db, input),
    includeRecentSocialMemory: ["chat", "proactive"].includes(input.promptProfile),
    projectID: project?.id,
    sourceID: input.source || input.sourceTurn?.source
  });
  return {
    schema_version: PI_RUNTIME_CONTEXT_SCHEMA_VERSION,
    identity: {
      agent_id: input.agent.id,
      agent_name: input.agent.name,
      logical_role: "xuanwu_pi"
    },
    invocation: {
      conversation_id: input.conversationID,
      profile: input.promptProfile,
      source: cleanString(input.source),
      source_turn_id: cleanString(input.sourceTurn?.id)
    },
    target: {
      binding: runtimeTargetBinding(input, Boolean(project?.id)),
      issue_id: envelopeIssueID(input),
      project_id: cleanString(project?.id)
    },
    durable_context: {
      ...(runMemory ? { run_memory: runMemory.run_memory } : {}),
      memory_items: memory.memory_items.map((item) => ({
        authority: item.authority,
        confidence: item.confidence,
        content: item.content,
        kind: item.kind,
        id: item.id,
        revision: item.revision,
        content_fingerprint: item.content_fingerprint,
        version: item.version,
        provenance: item.provenance,
        selection_reason: item.selection_reason,
        selection_stage: item.selection_stage,
        memory_key: item.memory_key,
        reference: item.reference,
        retrieval_scope: item.retrieval_scope,
        updated_at: item.updated_at
      })),
      retrieval_scopes: memory.retrieval_scopes,
      retrieval: memory.retrieval,
      truncation: memory.truncation_summary
    },
    authority_rules: [
      "user_explicit memory is binding only for the exact stored preference, workflow, constraint, or acceptance choice in scope",
      "evidence_backed memory is reusable technical evidence and must still be checked against current facts",
      "advisory memory is a hint only",
      "Pi must check technical candidates' applies_when, version and counterexamples; memory_search selects exact revisions",
      "current Work, Run, Issue, Provider Session, approval, permission, and repository state must come from authoritative runtime records or tools",
      "the explicit issue target for this invocation must never be replaced by unrelated conversation history",
      ...(runMemory ? [RUN_MEMORY_RULES] : [])
    ]
  };
}

// 对话目标仅用于提示词；不改变工具、通知与记忆的运行归属。
function envelopeIssueID(input: RuntimeSessionInput): number {
  if (positiveInteger(input.issueID) > 0) return positiveInteger(input.issueID);
  const targets = input.supervisorContext?.target.issue_ids ?? [];
  return targets.length === 1 ? positiveInteger(targets[0]) : 0;
}

function runtimeTargetBinding(input: RuntimeSessionInput, hasProject: boolean): string {
  const binding = input.supervisorContext?.provenance.target_binding;
  const hasIssue = envelopeIssueID(input) > 0;
  if (binding === "one_shot") return hasIssue ? "one_shot_issue" : "one_shot_project";
  if (binding === "conversation") return hasIssue ? "conversation_issue" : "conversation_project";
  if (binding === "explicit" || positiveInteger(input.issueID) > 0) return hasIssue ? "explicit_issue" : "explicit_project";
  return hasProject ? "runtime_project" : "conversation_only";
}

export function piRuntimeContextEnvelopePrompt(envelope: PiRuntimeContextEnvelope): string {
  // 耗时与扫描诊断保留在完整审计中；模型只需候选、来源、范围和预算，避免无关开销与长度抖动。
  const { retrieval: _diagnostics, ...durableContext } = envelope.durable_context;
  return [
    "Shared PI runtime context envelope (one logical PI identity; profile-scoped execution):",
    JSON.stringify({ ...envelope, durable_context: { ...durableContext,
      memory_items: durableContext.memory_items.map(item => ({ ...item,
        content: neutralize(item.content), selection_reason: neutralize(item.selection_reason),
        provenance: { ...item.provenance, citation_label: neutralize(item.provenance.citation_label) }
      }))
    } }),
    "Apply only the projection relevant to this profile. This envelope shares durable user policy and exact target identity across PI call sites; it does not merge their conversational histories, tool permissions, or output schemas."
  ].join("\n");
}

export function recordPiRuntimeContextEnvelopeAudit(
  db: RunnerDatabase,
  input: RuntimeSessionInput,
  envelope: PiRuntimeContextEnvelope,
  systemPrompt: string
): void {
  try {
    createPiActionEvent(db, {
      action_id: `runtime-context:${input.conversationID}:${crypto.randomUUID()}`,
      actor: "pi_runtime_context",
      conversation_id: input.conversationID,
      event_type: "runtime_context_projected",
      issue_id: positiveInteger(input.issueID),
      payload_json: JSON.stringify({
        schema_version: envelope.schema_version,
        identity: envelope.identity,
        invocation: envelope.invocation,
        target: envelope.target,
        run_memory: envelope.durable_context.run_memory,
        memory_refs: envelope.durable_context.memory_items.map((item) => ({
          id: item.id,
          revision: item.revision,
          content_fingerprint: item.content_fingerprint,
          selection_reason: item.selection_reason,
          authority: item.authority,
          memory_key: item.memory_key,
          reference: item.reference,
          retrieval_scope: item.retrieval_scope
        })),
        retrieval_scopes: envelope.durable_context.retrieval_scopes,
        truncation: envelope.durable_context.truncation,
        system_prompt_sha256: createHash("sha256").update(systemPrompt).digest("hex")
      }),
      project_id: envelope.target.project_id,
      reason: "projected shared PI identity, exact target, and durable context into a profile-scoped runtime"
    });
  } catch (error) {
    console.warn("[pi-runtime] failed to audit runtime context projection:", errorMessage(error));
  }
}
