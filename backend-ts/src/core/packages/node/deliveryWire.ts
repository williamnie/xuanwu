import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const token = Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" });
const location = Type.String({ minLength: 1, maxLength: 2048, pattern: "^[^\\u0000]+$" });
const oid = Type.String({ pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" });
const oidInput = Type.String({ pattern: "^[a-fA-F0-9]{4,64}$" });
const kind = Type.Union([Type.Literal("local"), Type.Literal("candidate")]);
const time = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const basic = { v: Type.Literal(1), nodeId: token, kind };
const probe = Type.Object({ ...basic, probeId: token });
const attempt = Type.Object({
  ...basic, deliveryId: token, rev: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  attemptId: token, candidateId: Type.Optional(token),
});
const paths = Type.Array(location, { minItems: 1, maxItems: 32, uniqueItems: true });
const input = { cwd: location, block: Type.Array(location, { maxItems: 256 }) };
const history = Type.Object({ base: oid, tip: Type.Optional(oid), offset: Type.Optional(time) }, { additionalProperties: false });
const local = Type.Object({ ...input, kind: Type.Literal("local"), paths: Type.Optional(paths), includeDirty: Type.Optional(Type.Literal(true)), history: Type.Optional(history) });
const candidate = Type.Object({ ...input, kind: Type.Literal("candidate"), oid: oidInput, base: Type.Optional(oidInput), paths: Type.Optional(paths), allowMissing: Type.Optional(Type.Literal(true)) });
const strict = { additionalProperties: false };
const request = Type.Union([
  Type.Object({ ...probe.properties, ...local.properties }, strict),
  Type.Object({ ...probe.properties, ...candidate.properties }, strict),
  Type.Object({ ...attempt.properties, ...local.properties }, strict),
  Type.Object({ ...attempt.properties, ...candidate.properties }, strict),
]);
export type InspectAsk = Static<typeof request>;
export type InspectLink = Static<typeof probe> | Static<typeof attempt>;

const recent = Type.Array(Type.Object({ oid, subject: Type.String({ maxLength: 600 }), committedAt: time }, strict), { maxItems: 25 });
const identity = {
  root: location, gitDir: location, commonDir: location, branch: Type.Union([Type.Null(), location]),
  head: Type.Union([Type.Null(), oid]), objectFormat: Type.Union([Type.Literal("sha1"), Type.Literal("sha256")]),
};
const file = Type.Object({ path: location, mode: Type.Union([Type.Literal("100644"), Type.Literal("100755")]), blob: oid, text: Type.String({ maxLength: 262144 }) }, strict);
export type InspectFile = Static<typeof file>;
const dirty = Type.Object({
  path: location, index: Type.String({ pattern: "^[.MTADRCU?]$" }), worktree: Type.String({ pattern: "^[.MTADRCU?]$" }),
  kind: Type.Union([Type.Literal("file"), Type.Literal("symlink"), Type.Literal("deleted")]),
  mode: Type.Union([Type.Literal("100644"), Type.Literal("100755"), Type.Literal("120000"), Type.Literal("000000")]),
  indexOid: Type.Optional(oid), indexMode: Type.Optional(Type.String({ pattern: "^[0-7]{6}$" })),
  digest: Type.Optional(Type.String({ pattern: "^[0-9a-f]{64}$" })),
  conflict: Type.Optional(Type.Array(Type.Object({ mode: Type.String({ pattern: "^[0-7]{6}$" }), oid }, strict), { minItems: 3, maxItems: 3 })),
}, strict);
export type DirtyFile = Static<typeof dirty>;
export const DIRTY_LIMIT = 512;
const historyCommit = Type.Object({ oid, parent: oid, merge: Type.Boolean(), subject: Type.String({ maxLength: 600 }), committedAt: time,
  change: Type.Union([Type.Literal("A"), Type.Literal("M"), Type.Literal("D"), Type.Literal("T")]) }, strict);
const historyPage = Type.Object({ base: oid, tip: oid, offset: time, next: Type.Union([time, Type.Null()]), commits: Type.Array(historyCommit, { maxItems: 25 }) }, strict);
export type HistoryPage = Static<typeof historyPage>;
const localFacts = Type.Object({ ...identity, recent, dirty: Type.Optional(Type.Array(dirty, { maxItems: DIRTY_LIMIT })), hasRemote: Type.Optional(Type.Boolean()), history: Type.Optional(historyPage) }, strict);
const candidateFacts = Type.Object({
  ...identity, oid, tree: oid, parents: Type.Array(oid, { maxItems: 64 }), base: Type.Optional(oid),
  scope: paths, missingPaths: Type.Array(location, { maxItems: 32, uniqueItems: true }),
  files: Type.Array(file, { maxItems: 32 }),
}, strict);
export type LocalFacts = Static<typeof localFacts>;
export type CandidateFacts = Static<typeof candidateFacts>;
export type GitIdentity = Pick<LocalFacts, keyof typeof identity>;
export type InspectReason = "offline" | "unsupported" | "denied" | "notGit" | "ambiguous" | "missingObject" | "changed" | "tooLarge" | "timeout" | "unknown";
const reasons: InspectReason[] = ["offline", "unsupported", "denied", "notGit", "ambiguous", "missingObject", "changed", "tooLarge", "timeout", "unknown"];
const no = { ok: Type.Literal(false), reason: Type.Union(reasons.map(reason => Type.Literal(reason))), retryable: Type.Boolean() };
const yes = { ok: Type.Literal(true), observedAt: time };
const answer = Type.Union([probe, attempt].flatMap(link => [
  Type.Object({ ...link.properties, ...no }, strict),
  Type.Object({ ...link.properties, ...yes, kind: Type.Literal("local"), facts: localFacts }, strict),
  Type.Object({ ...link.properties, ...yes, kind: Type.Literal("candidate"), facts: candidateFacts }, strict),
]));
export type InspectResult =
  | (InspectLink & { ok: false; reason: InspectReason; retryable: boolean })
  | (InspectLink & { ok: true; kind: "local"; observedAt: number; facts: LocalFacts })
  | (InspectLink & { ok: true; kind: "candidate"; observedAt: number; facts: CandidateFacts });

export const INSPECT_METHOD = "core.inspectTarget";
export const INSPECT_TIMEOUT = 9000;
export const MATERIAL_BYTES = 262144;
export const isInspectAsk = (value: unknown): value is InspectAsk => Value.Check(request, value);
export function inspectLink(ask: InspectLink): InspectLink {
  const basic = { v: ask.v, nodeId: ask.nodeId, kind: ask.kind };
  if ("probeId" in ask) return { ...basic, probeId: ask.probeId };
  const { deliveryId, rev, attemptId, candidateId } = ask;
  return { ...basic, deliveryId, rev, attemptId, ...(candidateId === undefined ? {} : { candidateId }) };
}
export const inspectFailure = (link: InspectLink, reason: InspectReason): InspectResult => ({
  ...link, ok: false, reason, retryable: ["offline", "changed", "timeout", "unknown"].includes(reason),
});

export function inspectAnswer(value: unknown, ask: InspectAsk): value is InspectResult {
  if (!Value.Check(answer, value)) return false;
  const result = value as InspectResult;
  const link = inspectLink(ask);
  if (JSON.stringify(inspectLink(result)) !== JSON.stringify(link)) return false;
  if (!result.ok) return true;
  if (result.kind === "local") {
    if (ask.kind !== "local") return false;
    const page = result.facts.history, requested = ask.history;
    if (requested ? !page || page.base !== requested.base || requested.tip && page.tip !== requested.tip ||
      page.offset !== (requested.offset ?? 0) || page.next !== null && page.next !== page.offset + 25 : page !== undefined) return false;
    return ask.includeDirty ? result.facts.dirty !== undefined && typeof result.facts.hasRemote === "boolean"
      : result.facts.dirty === undefined && result.facts.hasRemote === undefined;
  }
  const { files, oid, base, scope, missingPaths } = result.facts;
  if (ask.kind !== "candidate" || !oid.startsWith(ask.oid.toLowerCase())) return false;
  if (ask.paths && (scope.length !== ask.paths.length || !ask.paths.every((path, i) => scope[i] === path))) return false;
  if (ask.paths && !ask.allowMissing && missingPaths.length) return false;
  const present = scope.filter(path => !missingPaths.includes(path));
  if (present.length + missingPaths.length !== scope.length || present.length !== files.length || !present.every((path, i) => files[i].path === path)) return false;
  if (ask.base ? !base?.startsWith(ask.base.toLowerCase()) : base !== undefined) return false;
  return files.reduce((total, file) => total + Buffer.byteLength(file.text), 0) <= MATERIAL_BYTES;
}
