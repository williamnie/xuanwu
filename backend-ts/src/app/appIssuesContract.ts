import { Type, type Static } from "@sinclair/typebox";

const targets = [Type.Literal("queued"), Type.Literal("triage"), Type.Literal("cancelled")];
const issue = Type.Object({
  id: Type.Integer({ minimum: 1 }), title: Type.String(), project: Type.String(), machine: Type.String(),
  status: Type.Union([...targets, Type.Literal("doing"), Type.Literal("needs_user"), Type.Literal("done")]),
  running: Type.Boolean(), note: Type.String(),
  then: Type.Union([Type.Literal("push"), Type.Literal("deploy"), Type.Null()]),
}, { additionalProperties: false });

export const AppIssueListSchema = Type.Object({
  issues: Type.Array(issue),
}, { $id: "app.issue_list.v1", additionalProperties: false });

const version = Type.String({ minLength: 1 });
export const AppIssueDetailSchema = Type.Object({
  issue, version, body: Type.String(), result: Type.String(),
  commits: Type.Array(Type.Object({ hash: Type.String(), subject: Type.String() }, { additionalProperties: false })),
}, { $id: "app.issue_detail.v1", additionalProperties: false });

export const AppIssueMoveSchema = Type.Object({
  version, to: Type.Union(targets),
}, { $id: "app.issue_move.v1", additionalProperties: false });

export type AppIssueList = Static<typeof AppIssueListSchema>;
export type AppIssueDetail = Static<typeof AppIssueDetailSchema>;
export type AppIssueMove = Static<typeof AppIssueMoveSchema>;
