import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Log } from "../../package.ts";
import { FileDoor, type FileRules, holdsKey } from "../files.ts";
import { type GitIdentity, type HistoryPage, INSPECT_TIMEOUT, type InspectAsk, type InspectFile, type InspectReason, type InspectResult, MATERIAL_BYTES, inspectFailure, inspectLink, isInspectAsk } from "./deliveryWire.ts";
import { workingFiles } from "./workingFiles.ts";

export class InspectionError extends Error {
  constructor(readonly reason: InspectReason) { super(reason); }
}
const refuse = (reason: InspectReason): never => { throw new InspectionError(reason); };
const contains = (root: string, path: string) => {
  const tail = relative(root, path);
  return tail !== ".." && !tail.startsWith(".." + sep) && !isAbsolute(tail);
};
const relativeFile = (path: string) => !path.includes("\\") && path.split("/").every(part => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const decode = (bytes: Buffer) => {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return refuse("unsupported"); }
};
const splitZ = (text: string) => text ? text.slice(0, -1).split("\0") : [];
const HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const gitPrefix = ["--no-optional-locks", "--no-replace-objects", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never"];
export const gitEnv = {
  PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "",
};

export const reasonOf = (code: unknown, stopped: boolean, details: string, missing: InspectReason): InspectReason =>
  code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "tooLarge"
    : stopped ? "timeout"
    : code === "ENOENT" || code === 129 ? "unsupported"
    : /dubious ownership|permission denied/i.test(details) ? "denied" : missing;

/** 暂存区整份清单的指纹。 */
export interface IndexPrint { digest: string; submodule: boolean }
const LINK = "160000 ";

export function gitAt(root: string, metadata: string, signal?: AbortSignal) {
  const deadline = Date.now() + INSPECT_TIMEOUT - 1000;
  const full = (args: string[]) => [...gitPrefix, `--git-dir=${metadata}`, `--work-tree=${root}`, ...args];
  const run = (args: string[], missing: InspectReason = "missingObject", allowOne = false): Promise<Buffer | undefined> => {
    const timeout = deadline - Date.now();
    if (timeout <= 0 || signal?.aborted) return Promise.reject(new InspectionError("timeout"));
    return new Promise((resolve, reject) => {
      execFile("git", full(args), {
        cwd: root, env: gitEnv, encoding: "buffer", timeout, maxBuffer: MATERIAL_BYTES + 4096, signal, killSignal: "SIGKILL",
      }, (error, output, stderr) => {
        if (!error) return resolve(output);
        if (allowOne && error.code === 1) return resolve(undefined);
        reject(new InspectionError(reasonOf(error.code, !!error.killed || !!signal?.aborted, stderr.toString("utf8"), missing)));
      });
    });
  };
  /** 清单跟着仓库变大，跟改了多少没关系，所以边读边算，不整份留着，也不设大小上限，只管时间。 */
  const index = (): Promise<IndexPrint> => {
    const timeout = deadline - Date.now();
    if (timeout <= 0 || signal?.aborted) return Promise.reject(new InspectionError("timeout"));
    return new Promise((resolve, reject) => {
      const child = spawn("git", full(["ls-files", "--stage", "-z"]), { cwd: root, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] });
      const hash = createHash("sha256");
      let submodule = false, start = "", details = "", stopped = false;
      const stop = () => { stopped = true; child.kill("SIGKILL"); };
      const timer = setTimeout(stop, timeout);
      signal?.addEventListener("abort", stop, { once: true });
      const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); };
      child.stdout.on("data", (chunk: Buffer) => {
        hash.update(chunk);
        // 每条开头是文件类型，一条可能被切在两块里。
        for (let at = 0; at < chunk.length;) {
          if (start.length < LINK.length) {
            const head = chunk.toString("latin1", at, at + LINK.length - start.length);
            start += head;
            at += head.length;
            if (start === LINK) submodule = true;
            continue;
          }
          const end = chunk.indexOf(0, at);
          if (end < 0) break;
          start = "";
          at = end + 1;
        }
      });
      child.stderr.on("data", (chunk: Buffer) => { if (details.length < 4096) details += chunk.toString("utf8"); });
      child.once("error", error => { done(); reject(new InspectionError(reasonOf((error as NodeJS.ErrnoException).code, stopped, details, "unknown"))); });
      child.once("close", code => {
        done();
        if (stopped || code !== 0) return reject(new InspectionError(reasonOf(code, stopped, details, "missingObject")));
        // 最后一条没收完整，不能当成读完了。
        if (start) return reject(new InspectionError("unknown"));
        resolve({ digest: hash.digest("hex"), submodule });
      });
    });
  };
  return Object.assign(run, { index });
}
type Git = ReturnType<typeof gitAt>;
const line = async (git: Git, args: string[], missing?: InspectReason, allowOne?: boolean) =>
  decode(await git(args, missing, allowOne) ?? Buffer.alloc(0)).replace(/\n$/, "");

export function enter(door: FileDoor, path: string, log: Log, block: FileRules): string {
  if (door.blocked(path, block)) refuse("denied");
  try { return door.enter(path, "inspect", log); } catch { return refuse("denied"); }
}

/** 找到仓库后再运行 Git，外置或共用元数据还无法绑定时按缺能力处理。 */
function locate(door: FileDoor, cwd: string, log: Log, rules: FileRules) {
  const dir = enter(door, cwd, log, rules);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return refuse("notGit");
  for (let root = dir; ; root = dirname(root)) {
    const metadata = join(root, ".git");
    const found = lstatSync(metadata, { throwIfNoEntry: false });
    if (found) {
      enter(door, root, log, rules);
      if (door.blocked(metadata, rules) || rules.block?.some(path => contains(metadata, door.full(path)))) return refuse("denied");
      if (!found.isDirectory() || realpathSync(metadata) !== metadata) return refuse("unsupported");
      checkMetadata(metadata);
      return { root, metadata, found };
    }
    if (dirname(root) === root) return refuse("notGit");
  }
}

export function checkMetadata(metadata: string): void {
  for (const path of ["commondir", "objects/info/alternates", "objects/info/http-alternates", "info/grafts"]) {
    if (lstatSync(join(metadata, path), { throwIfNoEntry: false })) refuse("unsupported");
  }
  for (const path of ["HEAD", "config", "packed-refs", "shallow", "refs", "objects", "objects/info", "objects/pack", "info"]) {
    const entry = lstatSync(join(metadata, path), { throwIfNoEntry: false });
    if (entry && !entry.isFile() && !entry.isDirectory()) refuse("denied");
  }
  // Git 可以从松散对象或 pack 读，检查对象目录里的链接，不把它们当成仓库里的内容。
  const objects = join(metadata, "objects");
  for (const entry of readdirSync(objects, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) refuse("denied");
    if (!entry.isDirectory() || (entry.name !== "pack" && !/^[0-9a-f]{2}$/.test(entry.name))) continue;
    const files = readdirSync(join(objects, entry.name), { withFileTypes: true });
    if (files.some(file => !file.isFile())) refuse("denied");
    if (entry.name === "pack" && files.some(file => file.name.endsWith(".promisor"))) refuse("unsupported");
  }
}

async function gitIdentity(git: Git, root: string, metadata: string): Promise<GitIdentity> {
  // 旧版 Git 不认识 --no-lazy-fetch。只读取证也不接受可能缺对象的部分克隆。
  if ((await git(["config", "--get-regexp", "^(extensions\\.partialclone|remote\\..*\\.promisor)$"], "unknown", true))?.length) {
    return refuse("unsupported");
  }
  const top = await line(git, ["rev-parse", "--show-toplevel"], "notGit");
  const gitDir = await line(git, ["rev-parse", "--absolute-git-dir"]);
  const commonDir = await line(git, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (top !== root || gitDir !== metadata || commonDir !== metadata) return refuse("changed");
  const branch = await line(git, ["symbolic-ref", "-q", "HEAD"], "unknown", true) || null;
  if (branch) {
    if (!branch.startsWith("refs/heads/") || !relativeFile(branch)) return refuse("unsupported");
    const target = join(metadata, branch);
    for (let part = target; part !== metadata; part = dirname(part)) {
      const entry = lstatSync(part, { throwIfNoEntry: false });
      if (entry && !entry.isFile() && !entry.isDirectory()) return refuse("denied");
    }
  }
  const head = await line(git, ["rev-parse", "-q", "--verify", "HEAD"], "missingObject", true) || null;
  if (!head && !branch || head && !HEX.test(head)) return refuse("missingObject");
  const objectFormat = await line(git, ["rev-parse", "--show-object-format"]);
  if (objectFormat !== "sha1" && objectFormat !== "sha256") return refuse("unsupported");
  return { root, gitDir, commonDir, branch, head, objectFormat };
}

async function commitOf(git: Git, input: string, format: GitIdentity["objectFormat"]) {
  const prefix = input.toLowerCase(), length = format === "sha1" ? 40 : 64;
  if (prefix.length > length) return refuse("missingObject");
  const objects = (await line(git, ["rev-parse", `--disambiguate=${prefix}`])).split("\n").filter(Boolean);
  if (objects.length > 1) return refuse("ambiguous");
  const oid = objects[0];
  if (!oid || !(HEX.test(oid) && oid.length === length && oid.startsWith(prefix))) return refuse("missingObject");
  if (await line(git, ["cat-file", "-t", oid]) !== "commit") return refuse("missingObject");
  return oid;
}

async function filesAt(git: Git, oid: string, paths: string[], allowMissing: boolean) {
  const listing = decode((await git(["ls-tree", "-rz", "--full-tree", oid, "--", ...paths]))!);
  const entries = new Map(splitZ(listing).map(entry => {
    const tab = entry.indexOf("\t");
    return [entry.slice(tab + 1), entry.slice(0, tab).split(" ")] as const;
  }));
  let bytes = 0;
  const files: InspectFile[] = [];
  const missingPaths: string[] = [];
  for (const path of paths) {
    const entry = entries.get(path);
    if (!entry) {
      if (!allowMissing || [...entries.keys()].some(one => one.startsWith(path + "/"))) return refuse("missingObject");
      missingPaths.push(path);
      continue;
    }
    const [mode, type, blob] = entry;
    if (type !== "blob" || (mode !== "100644" && mode !== "100755") || !HEX.test(blob)) return refuse("unsupported");
    const size = Number(await line(git, ["cat-file", "-s", blob]));
    if (!Number.isSafeInteger(size) || size < 0) return refuse("unknown");
    bytes += size;
    if (bytes > MATERIAL_BYTES) return refuse("tooLarge");
    const data = (await git(["cat-file", "blob", blob]))!;
    if (data.length !== size) return refuse("changed");
    const text = decode(data);
    if (holdsKey(text)) return refuse("denied");
    if (text.includes("\0")) return refuse("unsupported");
    files.push({ path, mode, blob, text });
  }
  return { files, missingPaths };
}

async function changedPaths(git: Git, oid: string, base: string | undefined, parents: string[]): Promise<string[]> {
  const previous = base ?? parents[0];
  if (!base && parents.length > 1) return refuse("ambiguous");
  const args = ["diff-tree", "-r", "--no-commit-id", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"];
  const output = (await git([...args, ...previous ? [previous, oid] : ["--root", oid], "--"]))!;
  const paths = splitZ(decode(output));
  if (paths.length > 32) return refuse("tooLarge");
  if (!paths.length) return refuse("missingObject");
  return paths;
}

type HistoryRequest = NonNullable<Extract<InspectAsk, { kind: "local" }>["history"]>;
const HISTORY_PAGE = 25;

async function firstParentDistance(git: Git, base: string, tip: string): Promise<number> {
  const count = Number(await line(git, ["rev-list", "--count", "--first-parent", `${base}..${tip}`]));
  if (!Number.isSafeInteger(count) || count < 0) return refuse("unknown");
  const at = await line(git, ["rev-list", "--first-parent", "--max-count=1", `--skip=${count}`, tip]);
  if (at !== base) return refuse("changed");
  return count;
}

async function historyAt(git: Git, identity: GitIdentity, path: string, request: HistoryRequest): Promise<HistoryPage> {
  const { base, offset = 0 } = request, { head, branch, objectFormat, gitDir } = identity;
  if (!head || !branch || lstatSync(join(gitDir, "shallow"), { throwIfNoEntry: false })) return refuse("unsupported");
  const tip = request.tip ?? head;
  if (await commitOf(git, base, objectFormat) !== base || await commitOf(git, tip, objectFormat) !== tip) return refuse("missingObject");
  if (head !== tip) await firstParentDistance(git, tip, head);
  const distance = await firstParentDistance(git, base, tip);
  if (offset > distance || offset > 0 && !request.tip) return refuse("changed");
  const size = Math.min(HISTORY_PAGE, distance - offset), commits: HistoryPage["commits"] = [];
  if (size) {
    const raw = decode((await git(["log", "--first-parent", "--no-show-signature", "--no-decorate", "-z",
      "--format=%H%x00%P%x00%ct%x00%s", `--max-count=${size}`, `--skip=${distance - offset - size}`, tip, "--"]))!);
    const entries = splitZ(raw);
    if (entries.length !== size * 4) return refuse("changed");
    for (let at = entries.length - 4; at >= 0; at -= 4) {
      const [oid, parents, stamp, subject] = entries.slice(at, at + 4), [parent, ...others] = parents.split(" "), committedAt = Number(stamp) * 1000;
      if (![oid, parent, ...others].every(one => HEX.test(one)) || !Number.isSafeInteger(committedAt) || committedAt < 0) return refuse("missingObject");
      const data = decode((await git(["diff-tree", "-r", "--no-commit-id", "--name-status", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", parent, oid, "--", path]))!);
      if (!data) continue;
      const [change, actual, ...extra] = splitZ(data);
      if (actual !== path || extra.length || change !== "A" && change !== "M" && change !== "D" && change !== "T") return refuse("ambiguous");
      commits.push({ oid, parent, merge: others.length > 0, change, committedAt, subject: holdsKey(subject) ? "标题含私钥，已隐藏" : subject.slice(0, 600) });
    }
  }
  return { base, tip, offset, next: offset + size < distance ? offset + size : null, commits };
}

export async function inspectTarget(input: unknown, options: {
  home: string; work: string; rules: FileRules; now(): number; log: Log; signal?: AbortSignal;
}): Promise<InspectResult> {
  if (!isInspectAsk(input)) {
    // 畸形报文不回显对方提供的字段。
    return inspectFailure({ v: 1, probeId: "invalid", nodeId: "local", kind: "local" }, "denied");
  }
  const link = inspectLink(input);
  try {
    const { home, work, log, signal } = options, { cwd, paths, kind } = input;
    if ((!isAbsolute(cwd) && cwd !== "~" && !cwd.startsWith("~/")) || paths?.some(path => !relativeFile(path))) return refuse("denied");
    const rules = { allow: options.rules.allow, block: [...options.rules.block ?? [], ...input.block] };
    const door = new FileDoor({ home, work, backup: work, rules: () => rules });
    const { root, metadata, found } = locate(door, cwd, log, rules);
    const checkPaths = (paths: string[]) => {
      for (const path of paths) {
        if (!relativeFile(path) || !contains(root, enter(door, join(root, path), log, rules))) return refuse("denied");
      }
    };
    checkPaths(paths ?? []);
    const git = gitAt(root, metadata, signal), identity = await gitIdentity(git, root, metadata);
    const check = () => {
      const current = lstatSync(metadata, { throwIfNoEntry: false });
      if (current?.ino !== found.ino || current.dev !== found.dev) return refuse("changed");
      checkMetadata(metadata);
    };
    if (kind === "local") {
      if (input.history && (paths?.length !== 1 || input.includeDirty)) return refuse("denied");
      const log = identity.head ? decode((await git(["log", "-25", "-z", "--format=%H%x00%ct%x00%s", identity.head, "--", ...paths ?? []]))!) : "";
      const rows = splitZ(log), recent = [];
      for (let i = 0; i < rows.length; i += 3) {
        const [oid, stamp, subject] = rows.slice(i, i + 3), committedAt = Number(stamp) * 1000;
        if (!HEX.test(oid) || !Number.isSafeInteger(committedAt) || committedAt < 0 || subject === undefined) return refuse("unknown");
        recent.push({ oid, subject: holdsKey(subject) ? "标题含私钥，已隐藏" : subject.slice(0, 600), committedAt });
      }
      const dirty = input.includeDirty ? await workingFiles({ git, root, head: identity.head, door, log: options.log, refuse, allowedPath: relativeFile }) : undefined;
      const remotes = dirty && await git(["config", "--null", "--name-only", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"], "unknown", true);
      const history = input.history ? await historyAt(git, identity, paths![0], input.history) : undefined;
      check();
      if (history) {
        const current = await gitIdentity(git, root, metadata);
        if (current.branch !== identity.branch || current.head !== identity.head) return refuse("changed");
      }
      return { ...link, kind, ok: true, observedAt: options.now(), facts: { ...identity, recent, ...(dirty ? { dirty, hasRemote: !!remotes?.length } : {}), ...(history ? { history } : {}) } };
    }
    const oid = await commitOf(git, input.oid, identity.objectFormat);
    const base = input.base ? await commitOf(git, input.base, identity.objectFormat) : undefined;
    const headers = decode((await git(["cat-file", "commit", oid]))!).split("\n\n", 1)[0].split("\n");
    const tree = headers[0]?.slice(5), parents = headers.filter(row => row.startsWith("parent ")).map(row => row.slice(7));
    if (!headers[0]?.startsWith("tree ") || !HEX.test(tree) || parents.length > 64 || parents.some(parent => !HEX.test(parent))) return refuse("missingObject");
    const scope = paths ?? await changedPaths(git, oid, base, parents);
    if (!paths) checkPaths(scope);
    const material = await filesAt(git, oid, scope, !paths || input.allowMissing === true);
    check();
    return { ...link, kind, ok: true, observedAt: options.now(), facts: { ...identity, oid, tree, parents, ...(base ? { base } : {}), scope, ...material } };
  } catch (error) {
    return inspectFailure(link, error instanceof InspectionError ? error.reason : "unknown");
  }
}
