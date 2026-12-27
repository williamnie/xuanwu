import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import type { EffectObservation, EffectPrepared, EffectReceipt, EffectStart, ReleaseObservation } from "../delivery/effectTypes.ts";
import type { RemoteFacts } from "./remoteFacts.ts";

const strict = { additionalProperties: false };
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: "^[^\\u0000]+$" });
const token = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const job = Type.String({ pattern: "^J[1-9][0-9]{0,15}$" });
const number = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const pos = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const oid = Type.String({ pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" });
const hash = Type.String({ pattern: "^[0-9a-f]{64}$" });
const ref = Type.String({ pattern: "^refs/heads/[A-Za-z0-9_./-]{1,500}$" });
const remoteName = Type.String({ pattern: "^[A-Za-z0-9][\\w.-]{0,99}$" });
const list = Type.Array(oid, { maxItems: 1024 });
const literal = <const T extends string>(...items: T[]) => Type.Union(items.map(one => Type.Literal(one)));
const optional = Type.Optional;
const nullableOid = Type.Union([oid, Type.Null()]);
const repository = Type.Object({ root: text(2048), gitDir: text(2048), commonDir: text(2048), branch: Type.Union([ref, Type.Null()]),
  objectFormat: literal("sha1", "sha256") }, strict);
const target = Type.Object({ targetKey: hash, displayAddress: text(2048), ref }, strict);
const profile = Type.Object({
  projectId: pos, revision: pos, remoteName, targetKey: hash, ref, trigger: literal("none", "auto", "manual", "unknown"),
  environment: optional(text(120)), riskAcknowledged: optional(Type.Boolean()),
  build: optional(Type.Object({ paths: Type.Array(text(2048), { minItems: 1, maxItems: 32, uniqueItems: true }) }, strict)),
  verify: optional(Type.Object({ adapter: text(100), resource: text(120), checks: Type.Array(text(120), { maxItems: 40 }) }, strict)),
}, strict);
const author = Type.Object({ jobRef: job, agent: token, thread: text(240) }, strict);
const origin = { deliveryId: token, rev: pos, attemptId: token, candidateId: token, nodeId: token, cwd: text(2048), oid, author, repository };
const source = Type.Object({ ...origin, version: hash, basis: oid, limit: literal("local", "commit", "push", "deploy"),
  profileRevision: optional(pos), todoId: optional(pos), askBeforeShip: optional(Type.Boolean()), onlyEffect: optional(literal("push", "deploy")) }, strict);
const plan = Type.Object({ ...origin, effectId: token, nodeJobRef: job, kind: literal("push", "deploy"), target, remoteName,
  remoteBefore: nullableOid, range: list, authorRange: list, profile }, strict);
const header = { v: Type.Literal(1) };
const block = Type.Array(text(2048), { maxItems: 256 });
const remote = Type.Object({ ...header, nodeId: token, cwd: text(2048), block, remoteName, ref, oid,
  resolveOnly: optional(Type.Literal(true)), expectedTargetKey: optional(hash), originOid: optional(oid), observeOnly: optional(Type.Literal(true)) }, strict);
const facts = Type.Object({ ...header, source, profile, mode: literal("plan", "verify"), block }, strict);
const prepare = Type.Object({ ...header, plan, block }, strict);
const query = Type.Object({ ...header, effectId: token, nodeId: token }, strict);
const start = Type.Object({ ...query.properties, prepareId: token, factsDigest: hash, gateRef: Type.String({ pattern: "^A[1-9][0-9]{0,15}$" }),
  expiresAt: number }, strict);
const authorize = Type.Object({ effectAuthorization: start }, strict);
const prepared = Type.Object({ prepareId: token, factsDigest: hash, expiresAt: number, nodeNow: number }, strict);
const result = Type.Object({ effectId: token, nodeId: token, state: literal("notStarted", "accepted", "running", "ended", "unknown"),
  observedAt: number, stopped: optional(Type.Boolean()), permitted: optional(Type.Boolean()), reason: optional(text(500)) }, strict);
const release = Type.Object({ state: literal("pending", "running", "failed", "succeeded", "unknown"), checks: Type.Record(Type.String(), Type.Boolean()),
  runId: optional(text(120)), sourceOid: optional(oid), servedVersion: optional(oid) }, strict);
const observation = Type.Object({ target, repository, head: nullableOid, remoteBefore: nullableOid, range: list, authorRange: list,
  fastForward: Type.Boolean(), strictAuthor: Type.Boolean() }, strict);
const remoteResult = Type.Union([
  Type.Object({ ok: Type.Literal(false), reason: literal("offline", "unsupported", "denied", "notGit", "ambiguous", "missingObject", "changed", "tooLarge", "timeout", "unknown") }, strict),
  Type.Object({ ok: Type.Literal(true), target, identity: Type.Object({ ...repository.properties, head: nullableOid }, strict),
    remoteBefore: optional(nullableOid), range: optional(list), authorRange: optional(list), fastForward: optional(Type.Boolean()) }, strict),
]);

export const REMOTE_FACTS = "core.effect.target", EFFECT_FACTS = "core.effect.facts", EFFECT_PREPARE = "core.effect.prepare",
  EFFECT_START = "core.effect.start", EFFECT_STATUS = "core.effect.status", EFFECT_STOP = "core.effect.stop", EFFECT_RELEASE = "core.effect.release";
export const isRemoteFacts = (input: unknown): input is Static<typeof remote> => Value.Check(remote, input);
export const isEffectFacts = (input: unknown): input is Static<typeof facts> => Value.Check(facts, input);
export const isEffectPrepare = (input: unknown): input is Static<typeof prepare> => Value.Check(prepare, input);
export const isEffectQuery = (input: unknown): input is Static<typeof query> => Value.Check(query, input);
export const isEffectStart = (input: unknown): input is EffectStart & { v: 1 } => Value.Check(start, input);
export const isEffectAuthorization = (input: unknown): input is { effectAuthorization: EffectStart & { v: 1 } } => Value.Check(authorize, input);
export const isEffectPrepared = (input: unknown): input is EffectPrepared => Value.Check(prepared, input);
export const isEffectReceipt = (input: unknown, ask: Pick<EffectStart, "effectId" | "nodeId">): input is EffectReceipt =>
  Value.Check(result, input) && input.effectId === ask.effectId && input.nodeId === ask.nodeId;
export const isReleaseObservation = (input: unknown): input is ReleaseObservation => Value.Check(release, input);
export const isEffectObservation = (input: unknown): input is EffectObservation & { authorRange: string[] } => Value.Check(observation, input);
export const isRemoteFactsResult = (input: unknown): input is RemoteFacts => Value.Check(remoteResult, input);
