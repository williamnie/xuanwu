import { Type } from "@sinclair/typebox";
export const TurnSummaryReferenceSchema = Type.Object({
  session_id: Type.String(), turn_id: Type.String(), node_id: Type.String(), available: Type.Boolean()
}, { additionalProperties: false });

export const RunTurnDetailSchema = Type.Object({
  available: Type.Boolean(), machine: Type.String(), session_id: Type.String(), turn_id: Type.String(),
  items: Type.Array(Type.Record(Type.String(), Type.Unknown())),
  reason: Type.Optional(Type.Union(["unsupported", "session_unavailable", "turn_not_found", "read_failed", "node_offline", "node_upgrade_required"].map(value => Type.Literal(value)))),
  message: Type.Optional(Type.String())
}, { $id: "app.run_turn_detail.v1", additionalProperties: false });
