import { type Static, Type } from "@sinclair/typebox";

const strict = { additionalProperties: false };
const sha = Type.String({ pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" });
const key = Type.String({ pattern: "^session:[0-9a-f]{64}$" });
const version = Type.String({ pattern: "^[0-9a-f]{64}$" });
const time = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const count = Type.Integer({ minimum: 0 });
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength });
export const AppWatchSummarySchema = Type.Object({
  mode: Type.Union([Type.Literal("once"), Type.Literal("ongoing"), Type.Literal("periodic"), Type.Literal("nextCommit"), Type.Literal("reminder")]),
  intervalMinutes: Type.Optional(Type.Integer({ minimum: 10, maximum: 525600 })),
  waitingFor: Type.String(), sourceLabel: Type.String(), lastSuccessAt: Type.Union([time, Type.Null()]),
  lastObservation: Type.String(), nextAt: Type.Union([time, Type.Null()]), reportBy: Type.Union([time, Type.Null()]),
  finishWhen: Type.String(), unavailableReason: Type.Optional(Type.String()),
  sources: Type.Optional(Type.Array(Type.Object({ label: Type.String(), lastSuccessAt: Type.Union([time, Type.Null()]),
    reason: Type.Union([Type.String(), Type.Null()]) }, strict))),
}, { ...strict, $id: "app.watch_summary.v1" });
export type AppWatchSummary = Static<typeof AppWatchSummarySchema>;
const result = Type.Object({
  oid: sha, base: Type.Optional(sha), requirements: Type.Array(text(1000), { maxItems: 12 }), paths: Type.Array(text(2048), { maxItems: 32 }),
  text: Type.Optional(text(16000)),
  findings: Type.Array(Type.Object({ text: text(500), path: text(2048), line: Type.Integer({ minimum: 1 }), side: Type.Optional(Type.Literal("base")) }, strict), { maxItems: 20 }),
  unchecked: Type.Array(text(500), { maxItems: 13 }),
}, strict);
// 仅用于展示、归并与定位。写入仍校验当前决定原有的 version 和受信入口。
export const appSubjectEvidence = {
  matterId: Type.Optional(Type.String({ pattern: "^matter:v1:[0-9a-f]{64}$" })),
  decisionId: Type.Optional(text(512)),
  basisVersion: Type.Optional(version),
  evidenceSummary: Type.Optional(text(320)),
};
const row = Type.Object({
  ...appSubjectEvidence,
  subjectKey: Type.String(), version, deliveryId: Type.Optional(Type.String()), rev: Type.Optional(Type.Integer({ minimum: 1 })),
  next: Type.Union([Type.Null(), Type.Literal("agent"), Type.Literal("wait"), Type.Literal("decision"), Type.Literal("owner")]),
  title: text(200), summary: Type.String({ maxLength: 1000 }), updatedAt: time,
  jobRef: Type.Optional(Type.String()), sourceKey: Type.Optional(key), uncertainReason: Type.Optional(text(500)),
  todoId: Type.Optional(Type.Integer({ minimum: 1 })), issueId: Type.Optional(Type.Integer({ minimum: 1 })), projectId: Type.Optional(Type.Integer({ minimum: 1 })),
  queued: Type.Optional(Type.Boolean()),
  watchSummary: Type.Optional(AppWatchSummarySchema),
  pending: Type.Array(Type.Object({
    ...appSubjectEvidence,
    subjectKey: Type.String(), version, kind: Type.Union([Type.Literal("question"), Type.Literal("approval")]),
    question: text(1000), cardId: Type.Optional(Type.String()), expiresAt: Type.Optional(time), snoozedUntil: Type.Optional(time),
    choices: Type.Optional(Type.Array(Type.Object({ id: text(100), label: text(160) }, strict), { maxItems: 3 })),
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
  result: Type.Union([
    Type.Object({ deliveryId: Type.String(), rev: Type.Integer({ minimum: 1 }) }, strict),
    Type.Object({ todoId: Type.Integer({ minimum: 1 }), rev: Type.Integer({ minimum: 1 }),
      actionRef: Type.Optional(Type.String({ pattern: "^A[1-9][0-9]*$" })) }, strict),
  ]),
}, { ...strict, $id: "app.subject_receipt.v1" });
export const AppPrepareEffectSchema = Type.Object({
  subjectKey: Type.String({ pattern: "^delivery:[a-f0-9-]{36}$" }), version,
  requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,100}$" }),
  op: Type.Literal("prepareEffect"), kind: Type.Union([Type.Literal("push"), Type.Literal("deploy")]),
  scopeRef: Type.Optional(Type.String({ pattern: "^G[1-9][0-9]{0,15}$" })),
}, { ...strict, $id: "app.prepare_effect.v1" });
export const AppDraftReleaseScopeSchema = Type.Object({
  op: Type.Literal("draftReleaseScope"),
  subjectKey: Type.String({ pattern: "^delivery:[a-f0-9-]{36}$" }), version,
  requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,100}$" }),
  kind: Type.Union([Type.Literal("push"), Type.Literal("deploy")]),
  times: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  period: Type.Union([Type.Literal("day"), Type.Literal("week"), Type.Literal("month")]),
  until: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
}, { ...strict, $id: "app.draft_release_scope.v1" });
export type AppDraftReleaseScope = Static<typeof AppDraftReleaseScopeSchema>;
export const AppPrepareEffectReceiptSchema = Type.Object({
  requestId: Type.String(), subjectKey: Type.String(), state: Type.Literal("applied"),
  result: Type.Object({ effectId: Type.String(), actionRef: Type.String() }, strict),
}, { ...strict, $id: "app.prepare_effect_receipt.v1" });
const requestId = Type.String({ pattern: "^[A-Za-z0-9_-]{8,100}$" });
const recoverableRequest = { requestId, subjectKey: text(200) };
export const AppCloseUnreceivedSchema = Type.Object({
  op: Type.Literal("closeUnreceived"), ...recoverableRequest,
}, { ...strict, $id: "app.close_unreceived.v1" });
export const AppSubjectRejectedSchema = Type.Object({
  ...recoverableRequest, state: Type.Literal("rejected"),
}, { ...strict, $id: "app.subject_rejected.v1" });
export const AppReplySessionSchema = Type.Object({
  op: Type.Literal("replySession"), subjectKey: key, version, requestId, text: text(4000),
}, { ...strict, $id: "app.reply_session.v1" });
const day = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const nullableDay = Type.Union([Type.Null(), day]);
const timestamp = Type.Union([Type.Null(), time]);
const repeat = Type.Union([Type.Null(), Type.Literal("daily"), Type.Literal("weekly"), Type.Literal("monthly")]);
const todoTimes = { day: Type.Optional(nullableDay), dayEnd: Type.Optional(nullableDay), remindAt: Type.Optional(timestamp), repeat: Type.Optional(repeat) };
const todoKey = Type.String({ pattern: "^todo:[1-9][0-9]{0,15}$" });
export const AppWatchNextSchema = Type.Object({
  op: Type.Literal("watchNext"), subjectKey: key, version, requestId,
  path: text(2048), baseSha: sha, reportBy: time, requirements: Type.Optional(Type.Array(text(1000), { minItems: 1, maxItems: 12 })),
  count: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
}, { ...strict, $id: "app.watch_next.v1" });
export const AppPickWatchCommitSchema = Type.Object({
  op: Type.Literal("pickWatchCommit"), subjectKey: todoKey, version, requestId, sha,
}, { ...strict, $id: "app.pick_watch_commit.v1" });
export const AppTakeoverSchema = Type.Object({
  op: Type.Literal("takeover"), subjectKey: key, version, requestId, instruction: text(2000),
}, { ...strict, $id: "app.takeover_session.v1" });
export const AppCheckWatchSchema = Type.Object({
  op: Type.Literal("checkNow"), subjectKey: todoKey, version, requestId,
}, { ...strict, $id: "app.check_watch.v1" });
export type AppCheckWatch = Static<typeof AppCheckWatchSchema>;
export type AppWatchNext = Static<typeof AppWatchNextSchema>;
export type AppPickWatchCommit = Static<typeof AppPickWatchCommitSchema>;
export type AppTakeover = Static<typeof AppTakeoverSchema>;
const todoEdit = Type.Union([
  Type.Object({ op: Type.Literal("edit"), title: Type.Optional(text(200)), ...todoTimes }, strict),
  Type.Object({ op: Type.Union([Type.Literal("complete"), Type.Literal("delegate"), Type.Literal("stop")]) }, strict),
  Type.Object({ op: Type.Literal("remove"), scope: Type.Optional(Type.Union([Type.Literal("step"), Type.Literal("all")])) }, strict),
]);
export const AppTodoChangeSchema = Type.Union([
  Type.Object({ op: Type.Literal("todo"), requestId, subjectKey: Type.Literal("todo:new"), version: Type.Literal("0"),
    patch: Type.Object({ op: Type.Literal("create"), title: text(200), ...todoTimes }, strict) }, strict),
  Type.Object({ op: Type.Literal("todo"), requestId, subjectKey: todoKey, version, patch: todoEdit }, strict),
], { $id: "app.subject_todo_change.v1" });
export const AppSnoozeSubjectSchema = Type.Object({
  op: Type.Literal("snooze"), requestId, subjectKey: text(200), version, until: timestamp,
}, { ...strict, $id: "app.subject_snooze.v1" });
const answer = { op: Type.Literal("answer"), subjectKey: Type.String({ pattern: "^todo:[1-9][0-9]*:question$" }), version, requestId };
export const AppAnswerSubjectSchema = Type.Union([
  Type.Object({ ...answer, choiceId: text(100) }, strict),
  Type.Object({ ...answer, text: text(4000) }, strict),
], { $id: "app.subject_answer.v1" });
const todo = Type.Object({
  id: Type.Integer({ minimum: 1 }), subjectKey: todoKey, version, rev: Type.Integer({ minimum: 1 }), title: text(200),
  who: Type.Union([Type.Literal("owner"), Type.Literal("agent")]),
  state: Type.Union([Type.Literal("open"), Type.Literal("done"), Type.Literal("stopped")]),
  day: nullableDay, dayEnd: nullableDay, remindAt: timestamp, repeat, nextAt: timestamp,
  nextStep: Type.Union([Type.Null(), Type.String()]), reportBy: timestamp, reportedAt: timestamp,
  linked: Type.Boolean(), known: Type.String(), remindWall: Type.Optional(Type.String()), watch: Type.Optional(Type.Boolean()), nudge: Type.Optional(Type.Boolean()),
}, strict);
export const AppOwnerTodosSchema = Type.Object({
  zone: Type.String(), today: day, todos: Type.Array(todo), snapshotVersion: version,
  counts: Type.Object({ waiting: count, today: count, running: count, queued: count }, strict),
}, { ...strict, $id: "app.owner_todos.v1" });
export type AppSubjects = Static<typeof AppSubjectsSchema>;
export type AppSubjectRow = Static<typeof row>;
export type AppSubjectCounts = AppSubjects["counts"];
export type AppSubjectDetail = Static<typeof AppSubjectDetailSchema>;
export type AppSubjectCommits = Static<typeof AppSubjectCommitsSchema>;
export type AppSubjectReview = Static<typeof AppSubjectReviewSchema>;
export type AppSubjectReceipt = Static<typeof AppSubjectReceiptSchema>;
export type AppPrepareEffect = Static<typeof AppPrepareEffectSchema>;
export type AppPrepareEffectReceipt = Static<typeof AppPrepareEffectReceiptSchema>;
export type AppTodoChange = Static<typeof AppTodoChangeSchema>;
export type AppSnoozeSubject = Static<typeof AppSnoozeSubjectSchema>;
export type AppAnswerSubject = Static<typeof AppAnswerSubjectSchema>;
export type AppOwnerTodos = Static<typeof AppOwnerTodosSchema>;
