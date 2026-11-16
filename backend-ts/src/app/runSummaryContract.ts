import { Type } from "@sinclair/typebox";
export const TurnSummaryReferenceSchema = Type.Object({
  session_id: Type.String(), turn_id: Type.String(), node_id: Type.String(), available: Type.Literal(false)
}, { additionalProperties: false });
