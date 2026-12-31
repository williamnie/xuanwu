import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { exclusive } from "../db.ts";

export interface Location { dir: string; home: string }
export interface Entry { path: string; hash: string; executable?: true }
export interface Manifest { format: "xuanwu-core-1"; source: string; day: string; at: number; files: Entry[]; /** 像是带着密钥，没备的文件。 */ skipped?: string[] }
export const databases = new Map([
  ["xuanwu.db", { name: "玄武", tables: ["inbox", "conversation", "todos", "jobs", "alarms", "grants", "journal", "memory"] }],
  ["plugins/issues/issues.db", { name: "待做的任务", tables: ["issues", "history"] }],
  ["plugins/projects/projects.db", { name: "项目", tables: ["projects", "places"] }],
  ["plugins/daily/daily.db", { name: "日报", tables: ["entries"] }],
  ["chats/dingtalk.db", { name: "钉钉", tables: ["messages"] }],
  ["chats/feishu-user.db", { name: "飞书", tables: ["messages"] }],
  ["chats/gmail.db", { name: "Gmail", tables: ["mail"] }],
]);
export const info = (file: string) => lstatSync(file, { throwIfNoEntry: false });
export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export function hash(file: string): string {
  const fd = openSync(file, "r"), buffer = Buffer.alloc(128 * 1024), sum = createHash("sha256");
  try {
    for (let n; (n = readSync(fd, buffer)) > 0;) sum.update(buffer.subarray(0, n));
    return sum.digest("hex");
  } finally { closeSync(fd); }
}

export class Problem extends Error {}
export function why(error: unknown): string {
  if (error instanceof Problem) return error.message;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC" || code === "SQLITE_FULL") return "磁盘空间不够了";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "没有权限读写目录";
  return "读写备份目录失败，请检查目录和磁盘空间";
}

/** 同一个 --dir 单独算七天。即便整个目录刚被删掉也能认出来。 */
export function sourceOf({ dir }: Location): string {
  const path = resolve(dir);
  return digest(join(realpathSync(dirname(path)), basename(path))).slice(0, 20);
}

/** 从网页启动到退出都占着。锁在数据目录外，恢复换目录的空当也不能启动。 */
export function lockHome(where: Location) {
  const parent = join(where.home, ".xuanwu");
  mkdirSync(parent, { mode: 0o700, recursive: true });
  const lock = join(parent, `core-${sourceOf(where)}.lock`);
  if (info(lock)?.isSymbolicLink()) throw new Problem("锁文件是链接，不能用");
  try { return exclusive(lock); }
  catch { throw new Problem("玄武正在用这个目录，请先关掉玄武再试"); }
}

export function archive({ home }: Location, create = false) {
  let root = home;
  for (const part of [".xuanwu", "backups", "core"]) {
    root = join(root, part);
    if (create && !info(root)) mkdirSync(root, { mode: 0o700, recursive: true });
    if (!info(root)?.isDirectory()) throw new Problem("找不到可用的备份目录，请检查 ~/.xuanwu/backups/core");
  }
  return root;
}

/** 先认文件名，再认清单和它的摘要。只扫描这一层，绝不顺着别人的链接清理。 */
export function list(where: Location) {
  const root = archive(where), source = sourceOf(where);
  const owned = new RegExp(`^core-(\\d{4}-\\d{2}-\\d{2})-${source}-([0-9a-f]{64})$`);
  return readdirSync(root, { withFileTypes: true }).flatMap(one => {
    const match = owned.exec(one.name);
    return match && one.isDirectory() ? [{ path: join(root, one.name), source, day: match[1], hash: match[2] }] : [];
  }).sort((a, b) => b.day.localeCompare(a.day));
}
export type Saved = ReturnType<typeof list>[number];

const bad = () => new Problem("备份缺文件或已损坏，请换一天的备份");
export function manifest(saved: Saved): Manifest {
  const file = join(saved.path, "manifest.json");
  if (!info(file)?.isFile()) throw bad();
  const text = readFileSync(file, "utf8");
  if (digest(text) !== saved.hash) throw bad();
  const m = JSON.parse(text) as Manifest;
  if (m.format !== "xuanwu-core-1" || m.source !== saved.source || m.day !== saved.day || !Number.isSafeInteger(m.at) || !Array.isArray(m.files)) throw bad();
  const seen = new Set<string>();
  for (const entry of m.files) {
    const path = entry.path;
    if ((!databaseFor(path) && path !== "settings.json" && !/^(skills-kept|uploads)\//.test(path))
      || path.split("/").some(part => !part || part === "." || part === ".." || /[\\\0]/.test(part))
      || seen.has(path) || !/^[0-9a-f]{64}$/.test(entry.hash)) throw bad();
    seen.add(path);
  }
  if (!seen.has("xuanwu.db")) throw bad();
  return m;
}

/** 恢复和轮换都只认清单上列的普通文件。夹了别的东西就整份留下。 */
export function contents(saved: Saved): Manifest {
  const m = manifest(saved);
  const expected = new Set(["manifest.json", ...m.files.map(entry => entry.path)]);
  const folders = new Set<string>();
  for (const entry of m.files) {
    for (let dir = dirname(entry.path); dir !== "." && !folders.has(dir); dir = dirname(dir)) folders.add(dir);
  }
  const walk = (under: string) => {
    for (const one of readdirSync(join(saved.path, under), { withFileTypes: true })) {
      const name = join(under, one.name);
      if (one.isDirectory()) {
        if (!folders.delete(name)) throw bad();
        walk(name);
      } else if (!one.isFile() || !expected.delete(name)) throw bad();
    }
  };
  walk("");
  if (folders.size || expected.size) throw bad();
  return m;
}

/** 切换账号后的来源库按账号摘要分目录。只认内置渠道的固定库名。 */
export function databaseFor(path: string) {
  const scoped = /^chats\/[a-f0-9]{64}\/(dingtalk|feishu-user)\.db$/.exec(path);
  return databases.get(scoped ? "chats/" + scoped[1] + ".db" : path);
}

export function databaseFiles(dir: string) {
  const all = new Map(databases), root = join(dir, "chats");
  if (!info(root)) return all;
  if (!info(root)?.isDirectory()) throw new Problem("聊天目录不能是链接");
  for (const item of readdirSync(root, { withFileTypes: true })) {
    if (!/^[a-f0-9]{64}$/.test(item.name)) continue;
    if (!item.isDirectory()) throw new Problem("账号目录不能是链接");
    for (const source of ["dingtalk", "feishu-user"]) {
      const path = `chats/${item.name}/${source}.db`;
      if (info(join(dir, path))) all.set(path, databaseFor(path)!);
    }
  }
  return all;
}

export function verifyDatabase(file: string, path: string) {
  const { name, tables } = databaseFor(path)!;
  const db = new Database(file, { readonly: true });
  try {
    const results = db.query("pragma integrity_check").values();
    if (results.length !== 1 || results[0][0] !== "ok" ||
        tables.some(table => !db.query("select 1 from sqlite_master where type='table' and name=?").get(table))) {
      throw new Problem(`${name}的库没通过完整性检查`);
    }
  } finally { db.close(); }
}
