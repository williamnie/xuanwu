import { Type, type Static } from "@sinclair/typebox";

export const SoulChangeSchema = Type.Object({
  reason: Type.String(),
  before: Type.Union([Type.String(), Type.Null()]),
  after: Type.String(),
  lines: Type.Array(Type.Object({
    kind: Type.Union([Type.Literal("context"), Type.Literal("added"), Type.Literal("removed")]),
    text: Type.String()
  }, { additionalProperties: false }))
}, { additionalProperties: false });
export type SoulChange = Static<typeof SoulChangeSchema>;
