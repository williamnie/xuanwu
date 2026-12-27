import { type Static, Type } from "@sinclair/typebox";

const strict = { additionalProperties: false };
const sha = Type.String({ pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" });
const key = Type.String({ pattern: "^session:[0-9a-f]{64}$" });
const version = Type.String({ pattern: "^[0-9a-f]{64}$" });
const time = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const count = Type.Integer({ minimum: 0 });
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength });
const result = Type.Object({
  oid: sha, base: Type.Optional(sha), requirements: Type.Array(text(1000), { maxItems: 12 }), paths: Type.Array(text(2048), { maxItems: 32 }),
  findings: Type.Array(Type.Object({ text: text(500), path: text(2048), line: Type.Integer({ minimum: 1 }), side: Type.Optional(Type.Literal("base")) }, strict), { maxItems: 20 }),
  unchecked: Type.Array(text(500), { maxItems: 13 }),
}, strict);
const row = Type.Object({
  subjectKey: Type.String(), version, deliveryId: Type.Optional(Type.String()), rev: Type.Optional(Type.Integer({ minimum: 1 })),
  next: Type.Union([Type.Null(), Type.Literal("agent"), Type.Literal("wait"), Type.Literal("decision"), Type.Literal("owner")]),
  title: text(200), summary: Type.String({ maxLength: 1000 }), updatedAt: time,
  jobRef: Type.Optional(Type.String()), sourceKey: Type.Optional(key), uncertainReason: Type.Optional(text(500)),
  todoId: Type.Optional(Type.Integer({ minimum: 1 })), issueId: Type.Optional(Type.Integer({ minimum: 1 })),
  queued: Type.Optional(Type.Boolean()),
  pending: Type.Array(Type.Object({
    subjectKey: Type.String(), version, kind: Type.Union([Type.Literal("question"), Type.Literal("approval")]),
    question: text(1000), cardId: Type.Optional(Type.String()), expiresAt: Type.Optional(time),
  }, strict)),
  result: Type.Optional(result),
}, strict);
export const AppSubjectsSchema = Type.Object({
  snapshotVersion: version,
  counts: Type.Object({ waiting: count, today: count, running: count, queued: count }, strict),
  rows: Type.Array(row, { maxItems: 100 }),
}, { ...strict, $id: "app.subjects.v1" });
export const AppSubjectDetailSchema = Type.Object({ snapshotVersion: version, row }, { ...strict, $id: "app.subject_detail.v1" });
export const AppSubjectCommitsSchema = Type.Object({
  subjectKey: key, version,
  branch: Type.Union([Type.String(), Type.Null()]),
  commits: Type.Array(Type.Object({ sha, title: Type.String({ maxLength: 600 }), at: time }, strict), { maxItems: 25 }),
}, { ...strict, $id: "app.subject_commits.v1" });
export const AppSubjectReviewSchema = Type.Object({
  subjectKey: key, version, requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,100}$" }),
  op: Type.Literal("review"), sha, baseSha: Type.Optional(sha),
  requirements: Type.Array(text(1000), { minItems: 1, maxItems: 12 }),
  paths: Type.Optional(Type.Array(text(2048), { minItems: 1, maxItems: 32, uniqueItems: true })),
  requestedAgent: Type.Optional(text(80)),
}, { ...strict, $id: "app.subject_review.v1" });
export const AppSubjectReceiptSchema = Type.Object({
  requestId: Type.String(), subjectKey: key, state: Type.Literal("applied"),
  result: Type.Object({ deliveryId: Type.String(), rev: Type.Integer({ minimum: 1 }) }, strict),
}, { ...strict, $id: "app.subject_receipt.v1" });
export const AppPrepareEffectSchema = Type.Object({
  subjectKey: Type.String({ pattern: "^delivery:[a-f0-9-]{36}$" }), version,
  requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,100}$" }),
  op: Type.Literal("prepareEffect"), kind: Type.Union([Type.Literal("push"), Type.Literal("deploy")]),
}, { ...strict, $id: "app.prepare_effect.v1" });
export const AppPrepareEffectReceiptSchema = Type.Object({
  requestId: Type.String(), subjectKey: Type.String(), state: Type.Literal("applied"),
  result: Type.Object({ effectId: Type.String(), actionRef: Type.String() }, strict),
}, { ...strict, $id: "app.prepare_effect_receipt.v1" });
export type AppSubjects = Static<typeof AppSubjectsSchema>;
export type AppSubjectRow = Static<typeof row>;
export type AppSubjectCounts = AppSubjects["counts"];
export type AppSubjectDetail = Static<typeof AppSubjectDetailSchema>;
export type AppSubjectCommits = Static<typeof AppSubjectCommitsSchema>;
export type AppSubjectReview = Static<typeof AppSubjectReviewSchema>;
export type AppSubjectReceipt = Static<typeof AppSubjectReceiptSchema>;
export type AppPrepareEffect = Static<typeof AppPrepareEffectSchema>;
export type AppPrepareEffectReceipt = Static<typeof AppPrepareEffectReceiptSchema>;
