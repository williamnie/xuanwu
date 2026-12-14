/**
 * TD-1 7.1：分拣输出合同 `inbox.triage.v1`。
 *
 * 对象允许多余字段（例如模型自作主张输出的 `auto_reply_enabled`），校验时不报错，
 * 但下游只按白名单取值（triageApply），多余字段不会进入任何提案或记忆。
 */
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

export const TRIAGE_SCHEMA_ID = "inbox.triage.v1";

export const TRIAGE_MODEL_CONCLUSIONS = ["ignore", "remember", "reply_draft", "todo", "reminder", "triage_issue", "run_skill", "direct_task"] as const;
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

const selfStartSchema = Type.Object({
  score: Type.Number({ minimum: 0, maximum: 100 }),
  reason: Type.String({ minLength: 1, maxLength: 160 })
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
  skill: Type.Optional(Type.Object({ id: text, params: Type.Optional(Type.Record(Type.String(), Type.String())) })),
  memories: Type.Optional(Type.Array(memorySchema)),
  /** ADR-XW-0102：这件事和「你最近自己在做的」里某个会话有关。 */
  related_session: Type.Optional(Type.Object({ ref: Type.String({ minLength: 1 }), done: Type.Boolean(), note: Type.String() })),
  /** v0.4.0 T3：这条消息是「还没办完的事」里某件事的后续。 */
  self_start: Type.Optional(selfStartSchema),
  matter: Type.Optional(Type.Object({ ref: Type.String({ minLength: 1 }) })),
  /** 模型读完上下文判断：对方已经不需要之前的某件事（o / m 编号）。程序只撤还没开跑的任务和没处理的卡。 */
  withdraw: Type.Optional(Type.Array(Type.Object({ ref: Type.String({ minLength: 1 }), reason: Type.String({ minLength: 1 }) }))),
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

export type TriageParseResult = { ok: true; output: TriageOutput; repairs: string[] } | { ok: false; error: string };

/** 解析模型原始输出（对象或文本，允许 ```json 围栏与前后多余文字）并按 schema 校验。 */
export function parseTriageOutput(raw: unknown): TriageParseResult {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(extractJson(raw)); } catch { return { ok: false, error: "triage output is not valid JSON" }; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "triage output is not a JSON object" };
  const repairs = repairMemories(value as Record<string, unknown>);
  if (Value.Check(TRIAGE_OUTPUT_SCHEMA, value)) return { ok: true, output: value, repairs };
  const details = [...Value.Errors(TRIAGE_OUTPUT_SCHEMA, value)].slice(0, 6).map((error) => `${error.path || "/"}: ${error.message}`);
  return { ok: false, error: `triage output failed ${TRIAGE_SCHEMA_ID} validation: ${details.join("; ")}` };
}

/**
 * 记忆只是结论的附带品：模型把 `text` 写成 `content` 这类小偏差，不能让整段对话的结论作废。
 * 原地修正可识别的别名，仍不合法的那条记忆丢掉并记一条 repair；结论本身照常走 schema 校验。
 */
function repairMemories(value: Record<string, unknown>): string[] {
  const repairs: string[] = [];
  const decisions = Array.isArray(value.decisions) ? value.decisions : [];
  decisions.forEach((decision, index) => {
    if (!decision || typeof decision !== "object") return;
    const record = decision as Record<string, unknown>;
    // gpt-6-luna（2026-12-10 起）给 reply_draft / direct_task 常只写 purpose 不写 reason，重试也一样，
    // 整段结论作废后同事的请求就丢了（12-14 程晓菲）。purpose 本来就是给用户看的一句话，拿来补 reason。
    const purpose = typeof record.purpose === "string" ? record.purpose.trim() : "";
    if (typeof record.reason !== "string" && record.conclusion !== "ignore" && purpose) {
      record.reason = purpose;
      repairs.push(`decisions/${index}/reason: filled from purpose`);
    }
    if (record.conclusion === "triage_issue" && record.issue && typeof record.issue === "object" && !Array.isArray(record.issue)) {
      const issue = record.issue as Record<string, unknown>;
      const issueProject = typeof issue.project_id === "string" ? issue.project_id.trim() : "";
      const topProject = typeof record.project_id === "string" ? record.project_id.trim() : "";
      if (!issueProject && topProject) {
        issue.project_id = topProject;
        delete record.project_id;
        repairs.push(`decisions/${index}/issue/project_id: moved from decision top-level`);
      }
      const hasIssueConfidence = typeof issue.project_confidence === "number" && Number.isFinite(issue.project_confidence);
      const topConfidence = typeof record.project_confidence === "number" && Number.isFinite(record.project_confidence)
        && record.project_confidence >= 0 && record.project_confidence <= 1
        ? record.project_confidence : undefined;
      if (!hasIssueConfidence && topConfidence !== undefined) {
        issue.project_confidence = topConfidence;
        delete record.project_confidence;
        repairs.push(`decisions/${index}/issue/project_confidence: moved from decision top-level`);
      }
    }
    if ("self_start" in record && !Value.Check(selfStartSchema, record.self_start)) {
      delete record.self_start;
      repairs.push(`decisions/${index}/self_start: invalid score dropped`);
    }
    if (!("memories" in record)) return;
    if (!Array.isArray(record.memories)) {
      delete record.memories;
      repairs.push(`decisions/${index}/memories: not an array, dropped`);
      return;
    }
    const kept: unknown[] = [];
    record.memories.forEach((memory, memoryIndex) => {
      if (memory && typeof memory === "object" && !Array.isArray(memory)) {
        const item = memory as Record<string, unknown>;
        if (typeof item.text !== "string" && typeof item.content === "string") {
          item.text = item.content;
          delete item.content;
          repairs.push(`decisions/${index}/memories/${memoryIndex}: content renamed to text`);
        }
      }
      if (Value.Check(memorySchema, memory)) kept.push(memory);
      else repairs.push(`decisions/${index}/memories/${memoryIndex}: invalid memory dropped`);
    });
    record.memories = kept;
  });
  return repairs;
}

function extractJson(raw: string): string {
  const body = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  if (body.startsWith("{") && body.endsWith("}")) return body;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return start >= 0 && end > start ? body.slice(start, end + 1) : body;
}
