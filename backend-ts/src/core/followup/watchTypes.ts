import { Type, type Static } from "typebox";
import { subjectVersion } from "../subjects.ts";

export interface WatchRecord {
  sourceKey: string; sourceId: string; revision?: string; actorKey?: string; objectKey: string; targetVersion?: string;
  occurredAt: number; evidenceRef: string; text: string; mine?: boolean;
  health?: "healthy" | "fault"; verified?: boolean;
}
export interface ReadWatchPage {
  sourceKey: string; records: WatchRecord[]; through: number | null; nextCursor: string | null;
  coverage: "complete" | "partial" | "unknown"; reason?: string;
}
export interface WatchSource {
  key: string; label: string; objectKey?: string; actors: Array<{ key: string; label: string }>;
  read?(input: { cursor: string | null; through: number | null; since: number; signal: AbortSignal }): Promise<ReadWatchPage>;
}
export const sourceKeyOf = (provider: string, account: string, source: string) => `watch:${subjectVersion([provider, account, source])}`;
const text = (limit: number) => Type.String({ minLength: 1, maxLength: limit });
export const FollowupRuleSchema = Type.Object({
  title: text(200), waitingFor: text(1000), sourceKeys: Type.Array(text(180), { maxItems: 12, uniqueItems: true }),
  objectKey: text(180), targetVersion: Type.Optional(text(180)),
  criteria: Type.Array(Type.Object({
    id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,64}$" }), label: text(160), actorKey: text(180),
    accepted: Type.Array(text(800), { minItems: 1, maxItems: 5, uniqueItems: true }),
  }, { additionalProperties: false }), { maxItems: 12 }),
  intervalMinutes: Type.Optional(Type.Integer({ minimum: 10, maximum: 525600 })),
  reportBy: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  mode: Type.Optional(Type.Union([Type.Literal("once"), Type.Literal("ongoing"), Type.Literal("periodic"), Type.Literal("reminder")])),
  health: Type.Optional(Type.Object({ actorKey: text(180) }, { additionalProperties: false })),
  period: Type.Optional(Type.Object({
    repeat: Type.Union([Type.Literal("daily"), Type.Literal("weekly"), Type.Literal("monthly")]),
    firstDay: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), at: Type.String({ pattern: "^\\d{2}:\\d{2}$" }), zone: text(100),
  }, { additionalProperties: false })),
  finishWhen: text(1000), ownerStep: Type.Optional(Type.Object({ title: text(200), day: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }) }, { additionalProperties: false })),
  draftTemplate: Type.Optional(text(4000)),
  releaseAfter: Type.Optional(Type.Object({ deliveryId: text(180), repair: Type.Optional(text(1000)) }, { additionalProperties: false })),
}, { additionalProperties: false });
export type FollowupRule = Static<typeof FollowupRuleSchema>;
