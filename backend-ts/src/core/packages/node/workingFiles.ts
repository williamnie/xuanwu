import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Log } from "../../package.ts";
import { type FileDoor, holdsKey } from "../files.ts";
import { DIRTY_LIMIT, type DirtyFile, type InspectReason } from "./deliveryWire.ts";

type Git = (args: string[], missing?: InspectReason, allowOne?: boolean) => Promise<Buffer | undefined>;
type Refuse = (reason: InspectReason) => never;
const MAX_BYTES = 24 * 1024 * 1024;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MODE = /^[0-7]{6}$/;
const STATE = /^[.MTADRCU?]{2}$/;

function splitRow(row: string, fields: number): string[] {
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < fields; i++) {
    const stop = row.indexOf(" ", cursor);
    if (stop < 0) return [];
    parts.push(row.slice(cursor, stop));
    cursor = stop + 1;
  }
  parts.push(row.slice(cursor));
  return parts;
}

function parseRow(row: string, refuse: Refuse): Omit<DirtyFile, "kind" | "mode" | "digest"> {
  if (row.startsWith("? ")) return { path: row.slice(2), index: "?", worktree: "?" };
  if (row.startsWith("1 ")) {
    const [, xy, sub, _headMode, indexMode, _workingMode, _headOid, indexOid, path] = splitRow(row, 8);
    if (!path || !STATE.test(xy) || !MODE.test(indexMode) || !OID.test(indexOid)) return refuse("unknown");
    if (sub !== "N...") return refuse("unsupported");
    return { path, index: xy[0], worktree: xy[1], indexMode, indexOid };
  }
  if (row.startsWith("u ")) {
    const [, xy, sub, m1, m2, m3, _workingMode, oid1, oid2, oid3, path] = splitRow(row, 10);
    if (!path || !STATE.test(xy) || [m1, m2, m3].some(mode => !MODE.test(mode)) || [oid1, oid2, oid3].some(oid => !OID.test(oid))) return refuse("unknown");
    if (sub !== "N...") return refuse("unsupported");
    return { path, index: xy[0], worktree: xy[1], conflict: [{ mode: m1, oid: oid1 }, { mode: m2, oid: oid2 }, { mode: m3, oid: oid3 }] };
  }
  return refuse("unsupported");
}

function readWorking(path: string, room: number, refuse: Refuse): { kind: DirtyFile["kind"]; mode: DirtyFile["mode"]; digest?: string; size: number } {
  const first = lstatSync(path, { throwIfNoEntry: false });
  if (!first) return { kind: "deleted", mode: "000000", size: 0 };
  if (first.size > room) return refuse("tooLarge");
  const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  if (first.isSymbolicLink()) {
    const bytes = readlinkSync(path, { encoding: "buffer" });
    return { kind: "symlink", mode: "120000", digest: digest(bytes), size: bytes.length };
  }
  if (!first.isFile()) return refuse("unsupported");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.ino !== first.ino || opened.dev !== first.dev || opened.size !== first.size || opened.ctimeMs !== first.ctimeMs) return refuse("changed");
    const buffer = Buffer.allocUnsafe(opened.size + 1);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, null);
      if (!count) break;
      read += count;
    }
    const bytes = buffer.subarray(0, read), after = fstatSync(fd);
    if (after.size !== opened.size || after.ctimeMs !== opened.ctimeMs || after.mtimeMs !== opened.mtimeMs || read !== opened.size) return refuse("changed");
    if (holdsKey(bytes.toString("utf8"))) return refuse("denied");
    return { kind: "file", mode: after.mode & 0o111 ? "100755" : "100644", digest: digest(bytes), size: bytes.length };
  } finally { closeSync(fd); }
}

/** 内容和暂存各记各的。两轮不一致时，请稍后重新取证。 */
export async function workingFiles(options: {
  git: Git; root: string; head: string | null; door: FileDoor; log: Log; refuse: Refuse; allowedPath(path: string): boolean;
}): Promise<DirtyFile[]> {
  const { git, root, head, door, log, refuse, allowedPath } = options;
  const filters = await git(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"], "unknown", true);
  if (filters?.length) return refuse("unsupported");
  // 禁止进入子模块。Git status 会自行读子模块的工作区。
  const indexed = (await git(["ls-files", "--stage", "-z"]))!;
  if (/(?:^|\0)160000 /.test(indexed.toString("utf8")) || lstatSync(join(root, ".gitmodules"), { throwIfNoEntry: false })) return refuse("unsupported");
  const scan = async () => {
    const raw = (await git(["-c", "core.trustctime=true", "-c", "core.checkStat=default",
      "status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=all"]))!;
    let content: string;
    try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw); }
    catch { return refuse("unsupported"); }
    const rows = content.split("\0").slice(0, -1);
    if (rows.length > DIRTY_LIMIT) return refuse("tooLarge");
    const files: DirtyFile[] = [];
    let room = MAX_BYTES;
    for (const row of rows) {
      const entry = parseRow(row, refuse), path = join(root, entry.path);
      if (!allowedPath(entry.path) || door.why(path)) return refuse("denied");
      try {
        const parent = door.enter(dirname(path), "inspect", log);
        if (parent !== dirname(path)) return refuse("denied");
      } catch { return refuse("denied"); }
      const { size, ...working } = readWorking(path, room, refuse);
      room -= size;
      files.push({ ...entry, ...working });
    }
    return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  };
  const first = await scan(), second = await scan();
  const afterHead = (await git(["rev-parse", "-q", "--verify", "HEAD"], "missingObject", true))?.toString("utf8").trim() || null;
  const afterIndex = (await git(["ls-files", "--stage", "-z"]))!;
  if (afterHead !== head || !afterIndex.equals(indexed) || JSON.stringify(first) !== JSON.stringify(second)) return refuse("changed");
  return first;
}
