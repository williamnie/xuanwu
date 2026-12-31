import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import type { ReviewLink, ReviewReceipt, ReviewTask } from "../delivery/reviewTypes.ts";

const strict = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-zA-Z0-9_-]{1,100}$" });
const path = Type.String({ minLength: 1, maxLength: 2048, pattern: "^[^\\u0000]+$" });
const oid = Type.String({ pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" });
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength });
const link = Type.Object({
  deliveryId: id, rev: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  attemptId: id, nodeId: id, jobRef: Type.String({ pattern: "^J[1-9][0-9]{0,15}$" }),
}, strict);
const file = Type.Object({ path, mode: Type.Union([Type.Literal("100644"), Type.Literal("100755")]), blob: oid }, strict);
const repo = Type.Object({ root: path, gitDir: path, commonDir: path, objectFormat: Type.Union([Type.Literal("sha1"), Type.Literal("sha256")]) }, strict);
const deep = Type.Object({
  series: id, previous: Type.Optional(id), previousOid: Type.Optional(oid),
  own: Type.Optional(Type.Array(oid, { minItems: 1, maxItems: 200, uniqueItems: true })),
  goal: text(20000), focus: Type.Optional(text(2000)), authorThread: Type.Optional(text(500)),
}, strict);
const start = Type.Object({
  v: Type.Literal(1), plainReview: Type.Optional(Type.Literal(true)), link, candidateId: id, cwd: path, repository: repo, oid, base: Type.Optional(oid),
  scope: Type.Array(path, { maxItems: 32, uniqueItems: true }), deep: Type.Optional(deep),
  files: Type.Array(file, { maxItems: 32 }), before: Type.Array(file, { maxItems: 32 }),
  requirements: Type.Array(text(1000), { minItems: 1, maxItems: 12 }),
  authorAgent: Type.Optional(id), requestedAgent: Type.Optional(text(80)),
  block: Type.Array(path, { maxItems: 256 }),
}, strict);
const query = Type.Object({ v: Type.Literal(1), link }, strict);
const finding = Type.Object({ path, text: text(500), line: Type.Integer({ minimum: 1, maximum: 262144 }), side: Type.Optional(Type.Literal("base")),
  severity: Type.Optional(Type.Union([Type.Literal("blocking"), Type.Literal("suggestion")])),
  confidence: Type.Optional(Type.Union([Type.Literal("confirmed"), Type.Literal("uncertain")])),
}, strict);
const report = Type.Object({
  text: Type.Optional(Type.String({ minLength: 1, maxLength: 16000, pattern: "\\S" })),
  findings: Type.Array(finding, { maxItems: 20 }), unchecked: Type.Array(text(500), { minItems: 1, maxItems: 13 }) }, strict);
const receipt = Type.Union([
  Type.Object({ link, state: Type.Union([Type.Literal("running"), Type.Literal("stopped"), Type.Literal("unknown")]) }, strict),
  Type.Object({ link, state: Type.Literal("done"), result: report }, strict),
  Type.Object({ link, state: Type.Literal("failed"), reason: Type.String({ maxLength: 500 }) }, strict),
]);

export const REVIEW_START = "core.deliveryJob";
export const REVIEW_STATUS = "core.deliveryJobStatus";
export const REVIEW_STOP = "core.deliveryJobStop";
export type ReviewStart = Static<typeof start>;
export function isReviewStart(value: unknown): value is ReviewStart {
  if (!Value.Check(start, value)) return false;
  const ask = value as ReviewStart;
  if (!ask.deep) return ask.scope.length > 0;
  // 深度评审固定整个提交范围，不能夹带文件材料或让对端指定任意评审会话。
  return ask.requestedAgent === "codex" && !ask.scope.length && !ask.files.length && !ask.before.length
    && (!ask.deep.own || ask.deep.own.includes(ask.oid))
    && !!ask.deep.previous === !!ask.deep.previousOid;
}
export const isReviewQuery = (value: unknown): value is Static<typeof query> => Value.Check(query, value);
const material = ({ path, mode, blob }: ReviewTask["files"][number]) => ({ path, mode, blob });
export function reviewStart(task: ReviewTask, block: string[]): ReviewStart {
  const { files, before, deepPaths: _local, localReviewer: _private, ...rest } = task;
  return { v: 1, plainReview: true, ...rest, files: files.map(material), before: before.map(material), block };
}
export function isReviewReceipt(value: unknown, expected: ReviewLink): value is ReviewReceipt {
  if (!Value.Check(receipt, value)) return false;
  const { link } = value as ReviewReceipt;
  return link.deliveryId === expected.deliveryId && link.rev === expected.rev && link.attemptId === expected.attemptId
    && link.nodeId === expected.nodeId && link.jobRef === expected.jobRef;
}
