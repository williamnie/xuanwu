import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import type { Log } from "../../package.ts";
import { FileDoor, type FileRules, holdsKey, PRIVATE_KEY } from "../files.ts";
import { type GitIdentity, INSPECT_TIMEOUT, type InspectReason } from "./deliveryWire.ts";
import { enter, gitEnv, gitPrefix, InspectionError, reasonOf } from "./inspectTarget.ts";

/**
 * 只看提交：这个分支上从哪个提交起多了哪几个，每个动了哪些文件，目录里还有什么没提交。
 * 不读文件内容，目录里再乱也照样能答。没提交的那份只用来告诉主人，读不出来就空着。
 */
export const HANDOVER = "core.handover";
const COMMITS = 200, FILES = 1000, EACH = 100, LOOSE = 200, STATTED = 5000, FEW = 20;
const OUTPUT = 32 * 1024 * 1024;

const oid = Type.String({ pattern: "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" });
const text = Type.String({ minLength: 1, maxLength: 2048, pattern: "^[^\\u0000]+$" });
const branch = Type.String({ maxLength: 1024, pattern: "^refs/heads/[^\\u0000-\\u0020~^:?*\\[\\\\]+$" });
const whole = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const ask = Type.Object({
  v: Type.Literal(1), nodeId: Type.String({ pattern: "^[A-Za-z0-9_-]{1,100}$" }), cwd: text, block: Type.Array(text, { maxItems: 256 }),
  /** 从这个提交以后算新增，null 是从头。不写就不列提交。 */ base: Type.Optional(Type.Union([oid, Type.Null()])),
  /** 只看到这个提交为止。不写就看到分支最新。 */ tip: Type.Optional(oid),
  /** 看哪个分支。不写就是现在打开的。和 tip 一起写，就问那个提交还在不在这个分支上。 */ branch: Type.Optional(branch),
  /** 上线要打包的那几处，单独问里面有没有没提交的。 */ within: Type.Optional(Type.Array(text, { maxItems: 100 })),
  /** 查这一段里有没有私钥。 */ scan: Type.Optional(Type.Literal(true)),
}, { additionalProperties: false });
export type HandoverAsk = Static<typeof ask>;
export type HandoverFields = Omit<HandoverAsk, "v" | "nodeId" | "cwd" | "block">;

// 回话不拒绝多出来的字段，以后加东西旧的中枢也认。
const commit = Type.Object({ oid, subject: Type.String({ maxLength: 200 }), paths: Type.Array(text, { maxItems: EACH }), /** 文件太多，没列出来的还有几个。 */ more: Type.Optional(whole),
  /** 图片这类不是文字的。 */ binary: Type.Optional(Type.Array(text, { maxItems: EACH })) });
export type HandedCommit = Static<typeof commit>;
/** 没提交的一个文件。at 是最后改动的时间，删掉的记 0。 */
const loose = Type.Object({ path: text, at: whole, size: whole });
export type LooseFile = Static<typeof loose>;
const answer = Type.Object({
  ok: Type.Literal(true), /** 那台自己的钟，拿来跟文件的时间比。 */ at: whole, hasRemote: Type.Boolean(),
  repository: Type.Object({ root: text, gitDir: text, commonDir: text, branch: Type.Union([Type.Null(), text]), head: Type.Union([Type.Null(), oid]),
    objectFormat: Type.Union([Type.Literal("sha1"), Type.Literal("sha256")]) }),
  tip: Type.Union([Type.Null(), oid]), /** 问的那个提交的标题。 */ title: Type.Optional(Type.String({ maxLength: 200 })), /** 旧的在前。太多就只有最近的，total 是一共几个。 */ commits: Type.Array(commit, { maxItems: COMMITS }), total: whole,
  /** base 那边有、这边没有的提交有几个。不是 0 就是原来的提交被改写或者退掉了。 */ lost: Type.Optional(whole),
  /** 问的那个提交还在不在分支上。 */ on: Type.Optional(Type.Boolean()),
  loose: Type.Optional(Type.Array(loose, { maxItems: LOOSE })), looseTotal: Type.Optional(whole), within: Type.Optional(Type.Array(text, { maxItems: FEW })),
  /** 没查成就没有这一项。 */ keys: Type.Optional(Type.Array(Type.Object({ oid, path: text }), { maxItems: FEW })),
});
export type Handover = Omit<Static<typeof answer>, "repository"> & { repository: GitIdentity };
export type HandoverResult = Handover | { ok: false; reason: InspectReason };
const refused = Type.Object({ ok: Type.Literal(false), reason: Type.String({ maxLength: 40 }) });
export const isHandoverAsk = (value: unknown): value is HandoverAsk => Value.Check(ask, value);
export const isHandoverResult = (value: unknown, asked: HandoverAsk): value is HandoverResult =>
  Value.Check(refused, value) || Value.Check(answer, value) && (!asked.tip || value.tip === asked.tip);

const HEX = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const clean = (words: string) => holdsKey(words) ? "标题含私钥，已隐藏" : words.slice(0, 200);
const QUIET = ["-z", "--no-show-signature", "--no-ext-diff", "--no-textconv", "--no-renames"];

function gitIn(cwd: string, deadline: number, signal?: AbortSignal) {
  /** own 是照主人自己的 Git 设置来，他平时忽略的文件才不会冒出来。may 是退出码 1 也算答了。 */
  return (args: string[], o: { own?: string; may?: boolean; most?: number } = {}): Promise<string> => new Promise((resolve, reject) => {
    const timeout = Math.min(deadline - Date.now(), o.most ?? INSPECT_TIMEOUT);
    if (timeout <= 0 || signal?.aborted) return reject(new InspectionError("timeout"));
    const { GIT_CONFIG_GLOBAL: _global, GIT_CONFIG_NOSYSTEM: _system, ...rest } = gitEnv;
    execFile("git", [...gitPrefix, ...args], { cwd, env: o.own ? { ...rest, HOME: o.own } : gitEnv, encoding: "buffer", timeout, maxBuffer: OUTPUT, signal, killSignal: "SIGKILL" },
      (error, output, stderr) => {
        if (!error) return resolve(output.toString("utf8"));
        if (o.may && error.code === 1) return resolve(output.toString("utf8"));
        const said = stderr.toString("utf8");
        reject(new InspectionError(/not a git repository|must be run in a work tree/i.test(said) ? "notGit" : reasonOf(error.code, !!error.killed || !!signal?.aborted, said, "missingObject")));
      });
  });
}
type Git = ReturnType<typeof gitIn>;
/** `\x01提交号` 打头的一段一段，后面跟着那个提交的文件。 */
const blocks = (raw: string) => raw.split("\u0001").slice(1).map(block => { const [id, ...rows] = block.split("\0"); return { id, rows: rows.map(row => row.replace(/^\n/, "")).filter(Boolean) }; });

/** 合并提交和第一父提交比，列出合进来的文件，支线上的提交也照常列。缺对象、比不过来就退一步只要名字。 */
async function filesOf(git: Git, range: string[]): Promise<Map<string, { paths: string[]; binary: string[] }>> {
  const log = (kind: string) => git(["log", ...QUIET, "--topo-order", "--diff-merges=first-parent", kind, "--format=%x01%H", ...range], { most: 4000 });
  const raw = await log("--numstat").catch(() => log("--name-only")).catch(() => "");
  return new Map(blocks(raw).map(({ id, rows }) => {
    const files = rows.map(row => /^(?:(\d+\t\d+|-\t-)\t)?([^]+)$/.exec(row)!);
    return [id, { paths: files.map(one => one[2]), binary: files.filter(one => one[1] === "-\t-").map(one => one[2]) }];
  }));
}

async function commitsOf(git: Git, base: string | null, tip: string): Promise<Pick<Handover, "commits" | "total" | "lost">> {
  const span = [...base ? [`^${base}`] : [], tip, "--"], range = [`--max-count=${COMMITS}`, ...span];
  const [counted, titles, files] = await Promise.all([
    git(["rev-list", "--count", ...base ? ["--left-right", `${base}...${tip}`, "--"] : span]),
    git(["log", ...QUIET, "--topo-order", "--format=%H%x01%s", ...range]),
    filesOf(git, range),
  ]);
  const counts = counted.trim().split("\t").map(Number), total = counts.at(-1)!;
  let left = FILES;
  // 名额先给新的。
  const commits = titles.split("\0").filter(Boolean).map((row): HandedCommit => {
    const at = row.indexOf("\u0001"), id = row.slice(0, at), { paths, binary } = files.get(id) ?? { paths: [], binary: [] };
    const shown = paths.slice(0, Math.min(EACH, left)).filter(path => path.length <= 2048), drawn = binary.filter(path => shown.includes(path));
    left -= shown.length;
    return { oid: id, subject: clean(row.slice(at + 1)), paths: shown, ...(paths.length > shown.length ? { more: paths.length - shown.length } : {}), ...(drawn.length ? { binary: drawn } : {}) };
  });
  return { commits: commits.reverse(), total, ...(counts.length > 1 && counts[0] ? { lost: counts[0] } : {}) };
}

/** 目录里没提交的，最近动过的在前。整个目录都没提交的只算一个，名字以 / 结尾。 */
async function looseIn(git: Git, root: string, own: string, within?: string[]): Promise<Pick<Handover, "loose" | "looseTotal" | "within">> {
  const raw = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal", "--ignore-submodules=dirty"], { own });
  const paths = raw.split("\0").filter(Boolean).map(row => row.slice(3)).filter(path => path && path.length <= 2048);
  const files = paths.slice(0, STATTED).map((path): LooseFile => {
    const seen = lstatSync(join(root, path), { throwIfNoEntry: false });
    return { path, at: seen ? Math.max(0, Math.round(seen.mtimeMs)) : 0, size: seen?.isFile() ? seen.size : 0 };
  });
  const inside = (path: string) => within?.some(place => `${path}/`.startsWith(`${place}/`) || path.endsWith("/") && `${place}/`.startsWith(path));
  return { loose: files.sort((a, b) => b.at - a.at || (a.path < b.path ? -1 : 1)).slice(0, LOOSE), looseTotal: paths.length, ...(within ? { within: paths.filter(inside).slice(0, FEW) } : {}) };
}

/** 这一段里哪些文件带着私钥。后来又删掉的也算，推上去以后历史里还看得到。 */
async function keysIn(git: Git, base: string | null, tip: string): Promise<Array<{ oid: string; path: string }>> {
  const raw = await git(["log", ...QUIET, "--name-only", "--format=%x01%H", `-G${PRIVATE_KEY.source}`, ...base ? [`^${base}`] : [], tip, "--"]);
  const hits: Array<{ oid: string; path: string }> = [];
  for (const { id, rows } of blocks(raw).slice(0, FEW)) {
    // 只是删掉的那次不算，提交里真有的才算。
    const held = await git(["grep", "-l", "-z", "-E", "-e", PRIVATE_KEY.source, id, "--", ...rows.slice(0, EACH)], { may: true });
    for (const row of held.split("\0").filter(Boolean)) hits.push({ oid: id, path: row.slice(id.length + 1) });
  }
  return hits.slice(0, FEW);
}

export async function readHandover(input: unknown, o: { home: string; work: string; rules: FileRules; log: Log; signal?: AbortSignal }): Promise<HandoverResult> {
  if (!isHandoverAsk(input)) return { ok: false, reason: "denied" };
  try {
    const { home, work, log, signal } = o, rules = { allow: o.rules.allow, block: [...o.rules.block ?? [], ...input.block] };
    const door = new FileDoor({ home, work, backup: work, rules: () => rules }), dir = enter(door, input.cwd, log, rules);
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { ok: false, reason: "notGit" };
    const deadline = Date.now() + INSPECT_TIMEOUT - 1000;
    const [root, gitDir, commonDir, objectFormat] = (await gitIn(dir, deadline, signal)(["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir", "--show-object-format"])).split("\n");
    if (enter(door, root, log, rules) !== root || [gitDir, commonDir].some(path => door.blocked(path, rules)) || objectFormat !== "sha1" && objectFormat !== "sha256") return { ok: false, reason: "denied" };
    const git = gitIn(root, deadline, signal), oidOf = async (name: string) => (await git(["rev-parse", "-q", "--verify", `${name}^{commit}`], { may: true })).trim() || null;
    const current = (await git(["symbolic-ref", "-q", "HEAD"], { may: true })).trim() || null, head = await oidOf("HEAD");
    if (head && !HEX.test(head)) return { ok: false, reason: "missingObject" };
    const { base, within, scan } = input, latest = input.branch && input.branch !== current ? await oidOf(input.branch) : head, tip = input.tip ?? latest;
    const [listed, seen, remotes, on, keys, title] = await Promise.all([
      tip && base !== undefined ? commitsOf(git, base, tip) : { commits: [], total: 0 },
      looseIn(git, root, door.home, within).catch(() => undefined),
      git(["remote"]),
      input.tip && input.branch ? !!latest && git(["merge-base", "--is-ancestor", input.tip, latest]).then(() => true, (error: InspectionError) => { if (error.reason === "timeout") throw error; return false; }) : undefined,
      scan && tip ? keysIn(git, base ?? null, tip).catch(() => undefined) : undefined,
      input.tip && git(["log", "-1", ...QUIET, "--format=%s", input.tip, "--"]).then(said => clean(said.split("\0")[0]), () => undefined),
    ]);
    return { ok: true, at: Date.now(), hasRemote: !!remotes.trim(), repository: { root, gitDir, commonDir, branch: current, head, objectFormat }, tip, ...(title ? { title } : {}), ...listed,
      ...seen, ...(on === undefined ? {} : { on }), ...(keys ? { keys } : {}) };
  } catch (error) { return { ok: false, reason: error instanceof InspectionError ? error.reason : "unknown" }; }
}
