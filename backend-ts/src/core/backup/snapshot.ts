import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dayKey } from "../clock.ts";
import { archive, contents, databaseFiles, digest, type Entry, hash, info, list, manifest, type Location, type Manifest, Problem, sourceOf, verifyDatabase, why } from "./archive.ts";
import { hideKeys, safeSettings, secrets, skip } from "./privacy.ts";

const parent = (file: string) => mkdirSync(dirname(file), { recursive: true, mode: 0o700 });

/** 不穿过链接去拿数据目录以外的库。插件没开过就没有相应的库。 */
function source(dir: string, path: string) {
  let file = dir;
  for (const part of path.split("/")) {
    file = join(file, part);
    const item = info(file);
    if (!item) return;
    if (item.isSymbolicLink()) throw new Problem(`${path} 是链接，不能备份`);
  }
  if (!info(file)?.isFile()) throw new Problem(`${path} 不是普通文件`);
  return file;
}

/** SQLite 自己取一个已提交的读快照。清掉凭据后再导出，原始中间库不出数据目录。 */
function saveDatabases(dir: string, stage: string, mask: (value: string) => string, files: Entry[]) {
  const scratch = mkdtempSync(join(dir, ".saving-"));
  try {
    for (const [path, { name }] of databaseFiles(dir)) {
      const input = source(dir, path);
      if (!input) {
        if (path === "xuanwu.db") throw new Problem("找不到玄武的主库");
        continue;
      }
      const out = join(stage, path), temp = join(scratch, "copy.db");
      parent(out);
      try {
        const live = new Database(input, { readonly: true });
        try {
          live.run("pragma busy_timeout=5000");
          live.query("vacuum into ?").run(temp);
        } finally { live.close(); }
        const copy = new Database(temp);
        try {
          hideKeys(copy, path, mask);
          copy.query("vacuum into ?").run(out);
        } finally { copy.close(); }
        rmSync(temp);
        chmodSync(out, 0o600);
        verifyDatabase(out, path);
        files.push({ path, hash: hash(out) });
      } catch (error) {
        if (error instanceof Problem) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "SQLITE_FULL" || code === "ENOSPC") throw error;
        throw new Problem(`${name}的库备份失败，请检查库是否损坏、被占用或没有读写权限`);
      }
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

function writeSnapshot({ dir }: Location, stage: string) {
  const files: Entry[] = [], skipped: string[] = [], { mask, privateFile } = secrets(dir);
  saveDatabases(dir, stage, mask, files);
  function save(path: string, data: Buffer | string, executable = false) {
    const out = join(stage, path);
    parent(out);
    writeFileSync(out, data, { flag: "wx", mode: 0o600 });
    files.push({ path, hash: hash(out), executable: executable || undefined });
  }
  const settings = source(dir, "settings.json");
  if (settings) {
    const { text, left } = safeSettings(readFileSync(settings, "utf8"));
    const clean = mask(text);
    skipped.push(...left);
    JSON.parse(clean);
    save("settings.json", clean);
  }
  function walk(under: string) {
    for (const item of readdirSync(join(dir, under), { withFileTypes: true })) {
      const path = join(under, item.name);
      if (skip(item.name) || mask(item.name) !== item.name || /\\/.test(item.name)) continue;
      if (item.isDirectory()) walk(path);
      else if (item.isFile()) {
        const file = join(dir, path), st = info(file);
        if (!st?.isFile() || st.nlink !== 1) continue;
        const data = readFileSync(file);
        if (privateFile(data)) skipped.push(path);
        else save(path, data, under.startsWith("skills-kept") && !!(st.mode & 0o100));
      }
    }
  }
  for (const under of ["skills-kept", "uploads"]) if (info(join(dir, under))?.isDirectory()) walk(under);
  return { files, skipped };
}

function rotate(where: Location) {
  let count = 0;
  for (const saved of list(where)) {
    try {
      if (count < 7) { manifest(saved); count++; continue; }
      const old = contents(saved);
      if (old.files.some(one => hash(join(saved.path, one.path)) !== one.hash)) continue;
    } catch { continue; } // 残缺、冒名或后来放进别的文件的都不碰
    rmSync(saved.path, { recursive: true });
  }
}

/** 同一天重开也要确认文件还在。刚发布完成、还没清理就退出了的，接着清理。 */
export function snapshot(where: Location, at: number, saved?: (at: number, skipped?: string[]) => void) {
  archive(where, true);
  const today = list(where).find(one => one.day === dayKey(at));
  let path: string;
  if (today) {
    const m = contents(today);
    if (m.files.some(entry => hash(join(today.path, entry.path)) !== entry.hash)) throw new Problem("今天的备份已损坏");
    saved?.(m.at, m.skipped);
    path = today.path;
  } else {
    const made = publish(where, at);
    path = made.path;
    saved?.(at, made.skipped);
  }
  try { rotate(where); }
  catch (error) { throw new Problem("新备份存好了，但清理旧备份时" + why(error)); }
  return path;
}

/** 在同一文件系统里一次改名发布，失败的半份不能挤掉昨天的。 */
function publish(where: Location, at: number) {
  const root = archive(where), stage = mkdtempSync(join(root, ".making-"));
  try {
    const day = dayKey(at), source = sourceOf(where);
    const manifest: Manifest = { format: "xuanwu-core-1", source, day, at, ...writeSnapshot(where, stage) };
    const text = JSON.stringify(manifest);
    writeFileSync(join(stage, "manifest.json"), text, { flag: "wx", mode: 0o600 });
    const path = join(root, `core-${day}-${source}-${digest(text)}`);
    if (info(path)) throw new Problem("这份备份已经有了");
    renameSync(stage, path);
    return { path, skipped: manifest.skipped };
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}
