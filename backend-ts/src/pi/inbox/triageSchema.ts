/**
 * TD-1 7.1：分拣输出合同 `inbox.triage.v1`。
 *
 * 对象允许多余字段（例如模型自作主张输出的 `auto_reply_enabled`），校验时不报错，
 * 但下游只按白名单取值（triageApply），多余字段不会进入任何提案或记忆。
 */
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

export const TRIAGE_SCHEMA_ID = "inbox.triage.v1";

export const TRIAGE_MODEL_CONCLUSIONS = ["ignore", "remember", "reply_draft", "todo", "reminder", "triage_issue"] as const;
export type TriageModelConclusion = typeof TRIAGE_MODEL_CONCLUSIONS[number];
export const TRIAGE_MEMORY_KINDS = ["person_fact", "project_fact", "commitment", "episode"] as const;

const literals = <const T extends readonly string[]>(values: T) => Type.Union(values.map((value) => Type.Literal(value)));
const text = Type.String();
const optionalText = Type.Optional(Type.String());

const memorySchema = Type.Object({
  text: Type.String({ minLength: 1 }),
  kind: literals(TRIAGE_MEMORY_KINDS),
  about: optionalText,
  valid_until: optionalText
});

const decisionSchema = Type.Object({
  event_refs: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  conclusion: literals(TRIAGE_MODEL_CONCLUSIONS),
  reason: text,
  purpose: optionalText,
  draft: optionalText,
  todo: Type.Optional(Type.Object({ title: text, due_at: optionalText })),
  reminder: Type.Optional(Type.Object({ text, due_at: text })),
  issue: Type.Optional(Type.Object({
    title: text, body: text, project_id: optionalText,
    project_confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 }))
  })),
  memories: Type.Optional(Type.Array(memorySchema)),
  risk: literals(["low", "high"] as const),
  confidence: Type.Number({ minimum: 0, maximum: 1 })
});

export const TRIAGE_OUTPUT_SCHEMA = Type.Object({
  decisions: Type.Array(decisionSchema, { minItems: 1 }),
  summary: text
});

export type TriageOutput = Static<typeof TRIAGE_OUTPUT_SCHEMA>;
export type TriageOutputDecision = TriageOutput["decisions"][number];
export type TriageOutputMemory = NonNullable<TriageOutputDecision["memories"]>[number];

export type TriageParseResult = { ok: true; output: TriageOutput } | { ok: false; error: string };

/** 解析模型原始输出（对象或文本，允许 ```json 围栏与前后多余文字）并按 schema 校验。 */
export function parseTriageOutput(raw: unknown): TriageParseResult {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(extractJson(raw)); } catch { return { ok: false, error: "triage output is not valid JSON" }; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "triage output is not a JSON object" };
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.decisions)) {
    value = { ...record, decisions: record.decisions.map(normalizeMemoryText) };
  }
  if (Value.Check(TRIAGE_OUTPUT_SCHEMA, value)) return { ok: true, output: value };
  const details = [...Value.Errors(TRIAGE_OUTPUT_SCHEMA, value)].slice(0, 6).map((error) => `${error.path || "/"}: ${error.message}`);
  return { ok: false, error: `triage output failed ${TRIAGE_SCHEMA_ID} validation: ${details.join("; ")}` };
}

// 部分模型将记忆正文写作 content。只兼容这一个无歧义别名，其余字段仍走完整校验。
function normalizeMemoryText(decision: unknown): unknown {
  if (!decision || typeof decision !== "object" || !("memories" in decision) || !Array.isArray(decision.memories)) return decision;
  const memories = decision.memories.map((memory: unknown) => {
    if (!memory || typeof memory !== "object" || "text" in memory || !("content" in memory) || typeof memory.content !== "string") return memory;
    const { content, ...rest } = memory;
    return { ...rest, text: content };
  });
  return { ...decision, memories };
}

function extractJson(raw: string): string {
  const body = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  if (body.startsWith("{") && body.endsWith("}")) return body;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return start >= 0 && end > start ? body.slice(start, end + 1) : body;
}
