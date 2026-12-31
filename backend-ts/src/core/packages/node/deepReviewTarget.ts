import { execFile } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import type { Log } from "../../package.ts";
import { FileDoor, type FileRules, PRIVATE_KEY } from "../files.ts";
import type { ReviewStart } from "./deliveryReviewWire.ts";
import { INSPECT_TIMEOUT, type InspectReason } from "./deliveryWire.ts";
import { checkMetadata, enter, gitAt, gitEnv, gitPrefix, InspectionError, reasonOf } from "./inspectTarget.ts";

export interface ReviewAccess { home: string; work: string; rules(): FileRules; log: Log }
type Git = ReturnType<typeof gitAt>;
const reject = (reason: InspectReason): never => { throw new InspectionError(reason); };
const inside = (root: string, path: string) => root === path || path.startsWith(root + sep);
const execute = promisify(execFile);

// 这里不能用 git status 代替，评审只认已提交对象，不执行工作区配置的过滤器。
async function checkRoot(cwd: string, repo: ReviewStart["repository"]) {
  const { stdout } = await execute("git", [...gitPrefix, "rev-parse", "--path-format=absolute", "--show-toplevel",
    "--absolute-git-dir", "--git-common-dir", "--show-object-format"], { cwd, env: gitEnv, timeout: INSPECT_TIMEOUT, maxBuffer: 16384 });
  if (stdout !== [repo.root, repo.gitDir, repo.commonDir, repo.objectFormat, ""].join("\n")) reject("changed");
}

function checkLocation(input: ReviewStart, door: FileDoor, rules: FileRules, log: Log) {
  const { root, gitDir, commonDir } = input.repository;
  if (!isAbsolute(input.cwd) && input.cwd !== "~" && !input.cwd.startsWith("~/")) reject("denied");
  const cwd = enter(door, input.cwd, log, rules);
  if (!inside(root, cwd) || enter(door, root, log, rules) !== root || !lstatSync(cwd).isDirectory()) reject("changed");
  // Codex 要在这个仓库里主动查上下游。主人明确禁止的子目录不能靠提示词隔开。
  if (rules.block?.some(item => inside(root, door.full(item)))) reject("denied");
  const metadata = join(root, ".git");
  if ([metadata, gitDir, commonDir].some(path => door.blocked(path, rules) || realpathSync(path) !== path
    || rules.block?.some(item => inside(path, door.full(item))))) reject("denied");
  if (gitDir === commonDir) {
    if (gitDir !== metadata || !lstatSync(metadata).isDirectory()) reject("unsupported");
  } else {
    // linked worktree 既要核对自己的 .git 文件，也要核对主库发回来的反向指针。
    const main = dirname(commonDir), back = join(gitDir, "gitdir");
    if (enter(door, main, log, rules) !== main || commonDir !== join(main, ".git")
      || dirname(gitDir) !== join(commonDir, "worktrees") || !lstatSync(metadata).isFile()
      || !lstatSync(back).isFile() || lstatSync(back).size > 4096 || !lstatSync(join(gitDir, "commondir")).isFile()
      || readFileSync(back, "utf8").trimEnd() !== metadata) reject("unsupported");
  }
  checkMetadata(commonDir);
  return cwd;
}

async function checkCommits(git: Git, input: ReviewStart) {
  const { oid, base, repository, deep } = input;
  const size = repository.objectFormat === "sha1" ? 40 : 64;
  if ((await git(["config", "--get-regexp", "^(extensions\\.partialclone|remote\\..*\\.promisor)$"], "unknown", true))?.length) reject("unsupported");
  for (const sha of new Set([oid, base, deep?.previousOid])) {
    if (sha && (sha.length !== size || (await git(["cat-file", "-t", sha]))?.toString() !== "commit\n")) reject("missingObject");
  }
  if (base) {
    if (await git(["merge-base", "--is-ancestor", base, oid], "changed", true) === undefined) reject("changed");
  } else {
    const headers = (await git(["cat-file", "commit", oid]))!.toString().split("\n\n", 1)[0];
    if (/^parent /m.test(headers)) reject("missingObject");
  }
}

// 全量检查变更路径，不信任上游截断过的清单；只取元数据和命中私钥标记的文件名。
async function checkPaths(git: Git, input: ReviewStart, door: FileDoor, rules: FileRules, log: Log) {
  const { oid, base, repository: { root } } = input;
  const raw = await git(["diff-tree", "-r", "--raw", "-z", "--no-commit-id", "--no-renames", "--no-ext-diff",
    "--no-textconv", ...(base ? [base, oid] : ["--root", oid]), "--"]);
  const rows = new TextDecoder("utf-8", { fatal: true }).decode(raw).split("\0");
  if (rows.pop() !== "" || rows.length % 2) reject("unsupported");
  const paths: string[] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const path = rows[i + 1];
    if (!/^:(?:000000|100644|100755) (?:000000|100644|100755) /.test(rows[i])) reject("unsupported");
    if (!path || path.length > 2048 || path.includes("\\") || path.split("/").some(one => !one || one === "." || one === ".." || one.toLowerCase() === ".git")
      || !inside(root, enter(door, join(root, path), log, rules))) reject("denied");
    paths.push(path);
  }
  for (let i = 0; i < paths.length; i += 48) {
    const found = await git(["grep", "-l", "-E", "--no-textconv", "-e", PRIVATE_KEY.source,
      ...(base ? [base, oid] : [oid]), "--", ...paths.slice(i, i + 48)], "unknown", true);
    if (found?.length) reject("denied");
  }
  return paths;
}

// 归属按提交而非文件提示判断。合并提交对第一父比较，与 handover 采集口径一致。
async function ownedPaths(git: Git, input: ReviewStart, paths: string[]) {
  const { base, oid, deep } = input;
  if (!deep?.own) return;
  const range = await git(["rev-list", base ? `${base}..${oid}` : oid, "--"]);
  const commits = new Set(range!.toString("ascii").trim().split("\n"));
  if (deep.own.some(sha => !commits.has(sha))) reject("changed");
  const names = await git(["log", "--no-walk", "--format=", "--no-show-signature", "--diff-merges=first-parent",
    "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", ...deep.own, "--"]);
  const own = new Set(new TextDecoder("utf-8", { fatal: true }).decode(names).split("\0"));
  return paths.filter(path => own.has(path));
}

export async function checkDeepReview(input: ReviewStart, access: ReviewAccess): Promise<{ reason: InspectReason } | { deepPaths?: string[] }> {
  const { home, work, log } = access;
  const combined = () => {
    const current = access.rules();
    return { allow: current.allow?.slice(), block: [...current.block ?? [], ...input.block] };
  };
  const rules = combined(), door = new FileDoor({ home, work, backup: work, rules: () => rules });
  try {
    const cwd = checkLocation(input, door, rules, log);
    const { root, gitDir } = input.repository;
    await checkRoot(cwd, input.repository);
    const git = gitAt(root, gitDir);
    await checkCommits(git, input);
    const paths = await checkPaths(git, input, door, rules, log);
    const deepPaths = await ownedPaths(git, input, paths);
    const previous = input.deep?.previousOid;
    if (previous && previous !== input.base && previous !== input.oid) {
      // 补验增量还可能包含现已撤销的文件，仍要检查这一段。
      await checkPaths(git, { ...input, base: previous }, door, rules, log);
    }
    await checkRoot(cwd, input.repository);
    if (JSON.stringify(rules) !== JSON.stringify(combined()) || checkLocation(input, door, rules, log) !== cwd) reject("changed");
    return deepPaths ? { deepPaths } : {};
  } catch (error) {
    return { reason: error instanceof InspectionError ? error.reason : reasonOf(error, false, "", "unknown") };
  }
}
