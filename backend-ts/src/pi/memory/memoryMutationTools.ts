import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiMemoryItem, updatePiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { createPendingPiAction, executeSafePiAction, type PiActionContext } from "../actions/actionEngine.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { containsSensitiveMemoryContent } from "./memoryPolicy.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

type MemoryMutationContext = PiActionContext & { projectID?: string };
type Operation = "update" | "forget";
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: "\\S" });
const common = { id: text(200), reason: text(1000) };
const updateParams = Type.Object({ ...common, content: text(16000) }, { additionalProperties: false });
const forgetParams = Type.Object(common, { additionalProperties: false });

export function createMemoryMutationTools(db: RunnerDatabase, context: MemoryMutationContext): ToolDefinition[] {
  return (["update", "forget"] as const).map(operation => ({
    name: `memory_${operation}`,
    label: operation === "update" ? bt("b.pi.memory.memoryMutationTools.1") : bt("b.pi.memory.memoryMutationTools.2"),
    description: bt("b.pi.memory.memoryMutationTools.5", { value: operation === "update" ? bt("b.pi.memory.memoryMutationTools.3") : bt("b.pi.memory.memoryMutationTools.4") }),
    parameters: operation === "update" ? updateParams : forgetParams,
    async execute(_id: string, params: { id: string; content?: string; reason: string }) {
      let details: unknown;
      try { details = await proposeMutation(db, context, operation, params); }
      catch (error) { details = { rejected: true, reason: error instanceof Error ? error.message : "memory mutation failed" }; }
      return { content: [{ type: "text" as const, text: formatModelVisibleToolOutput(details, { source: "memory" }) }], details };
    }
  })) as ToolDefinition[];
}

function requireMemory(db: RunnerDatabase, id: string) {
  const item = getPiMemoryItem(db, id);
  if (!item) throw new Error("memory not found");
  if (item.managed_by) throw new Error(bt("b.pi.memory.memoryMutationTools.6", { managed_by: item.managed_by }));
  return item;
}

function validate(operation: Operation, payload: Record<string, unknown>) {
  const id = cleanString(payload.id);
  const reason = cleanString(payload.reason);
  const content = cleanString(payload.content);
  if (!id || id.length > 200 || !reason || reason.length > 1000) throw new Error("memory id and reason are required");
  if (operation === "update" && (!content || content.length > 16000)) throw new Error("memory content must be 1–16000 characters");
  if (containsSensitiveMemoryContent(JSON.stringify({ content, reason }))) throw new Error("memory content contains sensitive data");
  return { id, reason, ...(operation === "update" ? { content } : {}) };
}

function proposeMutation(db: RunnerDatabase, context: MemoryMutationContext, operation: Operation, input: Record<string, unknown>) {
  const params = validate(operation, input);
  const item = requireMemory(db, params.id);
  const projectID = item.scope === "project" ? item.scope_id : context.projectID;
  if (projectID && context.projectID && projectID !== context.projectID) throw new Error("memory project scope mismatch");
  const payload = { ...params, expected_revision: item.revision, previous_content: item.content,
    title: bt("b.pi.memory.memoryMutationTools.9", { value: operation === "update" ? bt("b.pi.memory.memoryMutationTools.7") : bt("b.pi.memory.memoryMutationTools.8"), id: item.id }) };
  const rationale = bt("b.pi.memory.memoryMutationTools.12", { title: payload.title, content: item.content, value: operation === "update" ? bt("b.pi.memory.memoryMutationTools.10", { content: params.content }) : bt("b.pi.memory.memoryMutationTools.11"), reason: params.reason });
  const request = { actionType: `memory.${operation}`, payload, rationale, projectID };
  if (item.authority === "user_explicit") return createPendingPiAction(db, context, request);
  return executeSafePiAction(db, context, {
    ...request, riskOverride: { riskLevel: "low", requiresConfirmation: false },
    execute: () => executeMemoryMutation(db, operation, payload, false)
  });
}

/** Dispatch only calls this after a one-time Gate approval; direct tools explicitly disallow user_explicit. */
export function executeMemoryMutation(db: RunnerDatabase, operation: Operation, payload: Record<string, unknown>, approved = true) {
  const params = validate(operation, payload);
  return db.transaction(() => {
    const item = requireMemory(db, params.id);
    if (!approved && item.authority === "user_explicit") throw new Error(bt("b.pi.memory.memoryMutationTools.13"));
    if (!Number.isSafeInteger(payload.expected_revision) || payload.expected_revision !== item.revision) {
      throw new Error(bt("b.pi.memory.memoryMutationTools.14"));
    }
    const updated = updatePiMemoryItem(db, item.id,
      operation === "update" ? { content: params.content! } : { expires_at: new Date().toISOString() },
      { expectedRevision: item.revision, historyReason: params.reason });
    if (updated.revision !== item.revision) recordBrainEvent(db, {
      origin: "memory", kind: operation === "update" ? "memory_updated" : "memory_forgotten",
      subjectRef: `memory:${item.id}`, projectId: item.scope === "project" ? item.scope_id : "",
      title: bt("b.pi.memory.memoryMutationTools.17", { value: operation === "update" ? bt("b.pi.memory.memoryMutationTools.15") : bt("b.pi.memory.memoryMutationTools.16"), value2: item.content.slice(0, 60) }),
      detail: { memory_id: item.id, reason: params.reason, revision: updated.revision }
    });
    return { id: updated.id, revision: updated.revision, expires_at: updated.expires_at };
  }).immediate();
}
