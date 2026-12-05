/**
 * v0.4.0 M1 T4（docs/v0.4.0-m1-design.md D3）：主 Pi 管事的工具。
 *
 * 每个工具都往 matter_events 写一条「决定」事件；主 Pi 回合结束后，程序按这些事件判断哪件事真的处理过了
 * （模型只回文字不算），没处理的走保守兜底。所以工具不需要额外的上下文，只要数据库。
 */
import { Type, type Static, type TSchema } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { sendContactMessage } from "../contact/contactDelivery.ts";
import { updateMatterDraft, voidMatterDraft } from "./matterDrafts.ts";
import {
  appendMatterEvent, getMatter, mergeMatters, readMatterView, resolveMatterId, setMatterStatus, type MatterStatus
} from "./matterStore.ts";

export const MATTER_TOOL_NAMES = [
  "matter_view", "matter_deliver", "matter_close", "matter_ask_user", "matter_set_status", "matter_merge", "draft_update", "draft_void"
] as const;
export const MATTER_READ_TOOL_NAMES = ["matter_view"] as const;
/** 这些事件说明主 Pi 对这件事做了决定。 */
export const MATTER_DECISION_EVENT_KINDS = ["delivered", "closed", "asked_user", "status_set", "merged", "draft_updated", "draft_voided"] as const;
export const MATTER_TEXT_MAX = 1000;
export type DeliveryMode = "push" | "brief" | "silent";

export type MatterToolContext = { source?: string; now?: () => Date };

const matterId = Type.Integer({ minimum: 1, description: "Matter id from the turn input." });

export function createMatterTools(db: RunnerDatabase, context: MatterToolContext = {}): ToolDefinition[] {
  const now = () => context.now?.() ?? new Date();
  const actor = context.source || "pi_main";
  return [
    tool("matter_view", "Read one matter in full: intents (requester's exact words), linked entities, recent events.",
      Type.Object({ matter_id: matterId }, { additionalProperties: false }),
      (input) => readMatterView(db, input.matter_id) ?? { error: "matter not found" }),
    tool("matter_deliver",
      "Decide how the owner hears about this matter. push = send now (only when the owner must act or is clearly waiting for this result); brief = include in the next brief; silent = nothing to tell.",
      Type.Object({
        matter_id: matterId,
        mode: Type.Union([Type.Literal("push"), Type.Literal("brief"), Type.Literal("silent")]),
        text: Type.String({ maxLength: MATTER_TEXT_MAX, description: "What the owner reads: the result first, plain words. Empty for silent." })
      }, { additionalProperties: false }),
      (input) => deliverMatter(db, { matterId: input.matter_id, mode: input.mode, text: input.text, actor, now: now() })),
    tool("matter_close",
      "Close a matter as done. Only when the evidence shows the requester's original intent (their exact words and any owner amendment) is met, not merely the issue text.",
      Type.Object({
        matter_id: matterId,
        summary: Type.String({ minLength: 1, maxLength: MATTER_TEXT_MAX }),
        evidence_refs: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 20 })
      }, { additionalProperties: false }),
      (input) => closeMatter(db, { matterId: input.matter_id, summary: input.summary, evidenceRefs: input.evidence_refs, actor, now: now() })),
    tool("matter_ask_user", "The owner must decide something before this matter can move. Sends the question now and marks the matter waiting for the owner.",
      Type.Object({ matter_id: matterId, question: Type.String({ minLength: 1, maxLength: MATTER_TEXT_MAX }) }, { additionalProperties: false }),
      (input) => askUser(db, { matterId: input.matter_id, question: input.question, actor, now: now() })),
    tool("matter_set_status", "Record where a matter stands when nothing needs saying: in_progress, waiting_others, or dropped (no longer relevant).",
      Type.Object({
        matter_id: matterId,
        status: Type.Union([Type.Literal("in_progress"), Type.Literal("waiting_others"), Type.Literal("dropped")]),
        reason: Type.String({ minLength: 1, maxLength: 300 })
      }, { additionalProperties: false }),
      (input) => setStatus(db, { matterId: input.matter_id, status: input.status, reason: input.reason, actor, now: now() })),
    tool("matter_merge", "Two matters are the same thing (for example a duplicate issue). Moves everything from `from` into `into`.",
      Type.Object({ from: matterId, into: matterId, reason: Type.String({ minLength: 1, maxLength: 300 }) }, { additionalProperties: false }),
      (input) => mergeAndRecord(db, { from: input.from, into: input.into, reason: input.reason, actor, now: now() })),
    tool("draft_update", "Rewrite a reply draft so it matches the current facts. The owner still sends it.",
      Type.Object({
        draft_id: Type.String({ minLength: 1 }),
        entity_type: Type.Optional(Type.Union([Type.Literal("pi_action_proposal"), Type.Literal("im_reply_draft")])),
        text: Type.String({ minLength: 1, maxLength: 2000 })
      }, { additionalProperties: false }),
      (input) => updateMatterDraft(db, { draftId: input.draft_id, entityType: input.entity_type, text: input.text, actor, now: now() })),
    tool("draft_void", "Withdraw a reply draft that should no longer be sent.",
      Type.Object({
        draft_id: Type.String({ minLength: 1 }),
        entity_type: Type.Optional(Type.Union([Type.Literal("pi_action_proposal"), Type.Literal("im_reply_draft")])),
        reason: Type.String({ minLength: 1, maxLength: 300 })
      }, { additionalProperties: false }),
      (input) => voidMatterDraft(db, { draftId: input.draft_id, entityType: input.entity_type, reason: input.reason, actor, now: now() }))
  ];
}

export function deliverMatter(db: RunnerDatabase, input: { matterId: number; mode: DeliveryMode; text: string; actor: string; now: Date }) {
  const id = resolveMatterId(db, input.matterId);
  const matter = getMatter(db, id)!;
  const text = input.text.trim();
  if (input.mode !== "silent" && text === "") throw new Error("text is required unless mode is silent");
  const key = `delivered:${id}:${input.now.toISOString()}:${crypto.randomUUID().slice(0, 8)}`;
  let delivery = "";
  if (input.mode === "push") {
    delivery = sendContactMessage(db, {
      kind: "pi_user_notice", text, idempotencyKey: `matter:${key}`, summary: text.slice(0, 200),
      projectID: matter.project_id, payload: { matter_id: id, source: "pi_main" }, now: input.now
    }).status;
  }
  appendMatterEvent(db, { matterId: id, kind: "delivered", dedupeKey: key, payload: { mode: input.mode, text, actor: input.actor, delivery }, now: input.now });
  return { matter_id: id, mode: input.mode, delivery };
}

function closeMatter(db: RunnerDatabase, input: { matterId: number; summary: string; evidenceRefs: string[]; actor: string; now: Date }) {
  const matter = setMatterStatus(db, input.matterId, "done", input.now);
  appendMatterEvent(db, {
    matterId: matter.id, kind: "closed", dedupeKey: `closed:${matter.id}:${input.now.toISOString()}`,
    payload: { summary: input.summary, evidence_refs: input.evidenceRefs, actor: input.actor }, now: input.now
  });
  return { matter_id: matter.id, status: matter.status };
}

function askUser(db: RunnerDatabase, input: { matterId: number; question: string; actor: string; now: Date }) {
  const matter = setMatterStatus(db, input.matterId, "waiting_user", input.now);
  const question = input.question.trim();
  const delivery = sendContactMessage(db, {
    kind: "pi_user_notice", text: question, idempotencyKey: `matter:ask:${matter.id}:${input.now.toISOString()}`,
    summary: question.slice(0, 200), projectID: matter.project_id, payload: { matter_id: matter.id, source: "pi_main", needs_user: true }, now: input.now
  }).status;
  appendMatterEvent(db, {
    matterId: matter.id, kind: "asked_user", dedupeKey: `asked_user:${matter.id}:${input.now.toISOString()}`,
    payload: { question, actor: input.actor, delivery }, now: input.now
  });
  return { matter_id: matter.id, status: matter.status, delivery };
}

function setStatus(db: RunnerDatabase, input: { matterId: number; status: MatterStatus; reason: string; actor: string; now: Date }) {
  const matter = setMatterStatus(db, input.matterId, input.status, input.now);
  appendMatterEvent(db, {
    matterId: matter.id, kind: "status_set", dedupeKey: `status_set:${matter.id}:${input.status}:${input.now.toISOString()}`,
    payload: { status: input.status, reason: input.reason, actor: input.actor }, now: input.now
  });
  return { matter_id: matter.id, status: matter.status };
}

function mergeAndRecord(db: RunnerDatabase, input: { from: number; into: number; reason: string; actor: string; now: Date }) {
  const from = resolveMatterId(db, input.from);
  const matter = mergeMatters(db, from, input.into, input.now);
  appendMatterEvent(db, {
    matterId: matter.id, kind: "merged", dedupeKey: `merged:${from}:${matter.id}`,
    payload: { from, reason: input.reason, actor: input.actor }, now: input.now
  });
  return { matter_id: matter.id, merged_from: from };
}

function tool<T extends TSchema>(name: string, description: string, parameters: T, run: (input: Static<T>) => unknown): ToolDefinition<T> {
  return {
    name, label: name, description, parameters,
    async execute(_toolCallID, input) {
      const details = run(input as Static<T>);
      return result(details);
    }
  };
}

function result(details: unknown): AgentToolResult<unknown> {
  return { content: [{ text: formatModelVisibleToolOutput(details, { source: "tool_output" }), type: "text" }], details };
}
