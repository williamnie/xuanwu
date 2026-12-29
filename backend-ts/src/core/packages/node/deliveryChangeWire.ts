import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import type { ReviewLink } from "../delivery/reviewTypes.ts";

const strict = { additionalProperties: false };
const token = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const time = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: "^[^\\u0000]+$" });
const factKey = Type.String({ pattern: "^[0-9a-f]{64}$" });
const jobRef = Type.String({ pattern: "^J[1-9][0-9]{0,15}$" });
const link = Type.Object({ nodeId: token, jobRef, deliveryId: token, rev: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), attemptId: token }, strict);
const query = Type.Object({ v: Type.Literal(1), link }, strict);
const author = Type.Object({ jobRef, agent: token, thread: text(240), requireSession: Type.Optional(Type.Literal(true)) }, strict);
const options = Type.Object({
  agent: Type.Optional(text(80)), model: Type.Optional(text(160)), effort: Type.Optional(text(80)), speed: Type.Optional(Type.Union([Type.Literal("standard"), Type.Literal("fast")])),
}, strict);
const start = Type.Object({
  ...query.properties, cwd: text(2048), task: text(32_000),
  /** 接手和复测要跟开工前核对的一模一样才开。平常的活不看目录里还有什么，就不带。 */ beforeKey: Type.Optional(factKey), gateRef: Type.String({ pattern: "^A[1-9][0-9]{0,15}$" }),
  limit: Type.Union([Type.Literal("local"), Type.Literal("commit"), Type.Literal("push"), Type.Literal("deploy")]),
  expiresAt: time, block: Type.Array(text(2048), { maxItems: 256 }), options,
  send: Type.Optional(Type.Union([Type.Literal("push"), Type.Literal("deploy")])), shipOnly: Type.Optional(Type.Literal(true)),
  author: Type.Optional(author),
  issue: Type.Optional(Type.Object({ id: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    images: Type.Array(Type.String({ pattern: "^issue-[0-9]+-[0-9]+(?:-[0-9]+)*[.](?:png|jpeg|gif|webp)$", maxLength: 128 }),
      { minItems: 1, maxItems: 10, uniqueItems: true }) }, strict)),
  originalSession: Type.Optional(Type.Object({ id: text(240), agent: token, checkpoint: factKey }, strict)),
}, strict);
const evidence = Type.Object({ command: text(1200), code: Type.Union([Type.Integer({ minimum: -65535, maximum: 65535 }), Type.Null()]),
  observedKey: Type.Optional(factKey) }, strict);
const receiptFields = { link, observedAt: time };
const report = Type.Object({ ...receiptFields, state: Type.Literal("done"), ok: Type.Boolean(), said: Type.String({ maxLength: 4000 }),
  agent: Type.Optional(token), thread: Type.Optional(text(240)), evidence: Type.Array(evidence, { maxItems: 100 }),
}, strict);
const receipt = Type.Union([report, Type.Object({ ...receiptFields,
  state: Type.Union([Type.Literal("notStarted"), Type.Literal("running"), Type.Literal("stopped"), Type.Literal("unknown")]),
  reason: Type.Optional(text(500)),
}, strict)]);
export type ChangeStart = Static<typeof start>;
export type ChangeReceipt = Static<typeof receipt>;
export type ChangeReport = Static<typeof report>;
export const CHANGE_START = "core.change.start", CHANGE_STATUS = "core.change.status", CHANGE_STOP = "core.change.stop";
export const isChangeStart = (value: unknown): value is ChangeStart => Value.Check(start, value) && (!value.send || value.send === value.limit && !value.beforeKey && !value.originalSession) && (!value.shipOnly || !value.originalSession);
export const isChangeQuery = (value: unknown): value is Static<typeof query> => Value.Check(query, value);
export function matchingChange(value: unknown, expected: ReviewLink): value is ChangeReceipt {
  return Value.Check(receipt, value) && Object.entries(expected).every(([key, match]) => value.link[key as keyof ReviewLink] === match);
}
