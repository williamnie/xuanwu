#!/usr/bin/env bun
import { chmodSync, constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { protectEvidence } from "../recovery/barrier.ts";
import { Database } from "bun:sqlite";
import { archive, contents, databases, hash, info, list, type Location, lockHome, manifest, Problem, type Saved, verifyDatabase, why } from "./archive.ts";

/** 只在旁边的新目录里验。验过的这份直接改名，不再从备份里拷第二遍。 */
function prepare(saved: Saved, stage: string) {
  const m = contents(saved);
  for (const entry of m.files) {
    const file = join(stage, entry.path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    copyFileSync(join(saved.path, entry.path), file, constants.COPYFILE_EXCL);
    chmodSync(file, entry.executable && entry.path.startsWith("skills-kept/") ? 0o700 : 0o600);
    if (hash(file) !== entry.hash) throw new Problem("备份文件已经变了，请换一天的备份");
    if (databases.has(entry.path)) verifyDatabase(file, entry.path);
    if (entry.path === "settings.json") JSON.parse(readFileSync(file, "utf8"));
  }
}

function replace(where: Location, day?: string) {
  const { dir } = where;
  const root = archive(where);
  if (root === dir || root.startsWith(dir + sep) || dir.startsWith(root + sep)) throw new Problem("数据目录和备份目录不能放在彼此里面");
  const current = info(dir);
  if (current && !current.isDirectory()) throw new Problem("数据目录是链接或普通文件，不能恢复");
  const saved = list(where).find(one => !day || one.day === day);
  if (!saved) throw new Problem("没找到这个数据目录对应的备份，请核对 --dir 和日期");
  const stage = mkdtempSync(join(dirname(dir), ".restoring-"));
  const { skipped = [] } = manifest(saved);
  const old = current && `${dir}.before-${Date.now()}-${crypto.randomUUID()}`;
  try {
    try { prepare(saved, stage); protectEvidence(dir, stage); }
    catch (error) { throw new Problem("备份没通过检查，原目录没动。" + why(error)); }
    if (old) renameSync(dir, old);
    try { renameSync(stage, dir); }
    catch {
      if (old) {
        try { renameSync(old, dir); }
        catch { throw new Problem("恢复没完成，原目录保存在 " + old); }
      }
      throw new Problem("换目录失败，原来的数据没动");
    }
  } finally { rmSync(stage, { recursive: true, force: true }); }
  console.log(`已恢复 ${saved.day} 的备份，数据在 ${dir}。${old ? "原目录留在 " + old : "原目录已不存在。"}`);
  console.log("日常启动已暂停。先核对停机期间的变更和在途回执，再按恢复说明放行。");
  console.log("请重新登录 ChatGPT，补填模型和搜索密钥，重新接入 MCP、授权浏览器，给手机、桌宠和电脑重新配对。检查钉钉、飞书、Gmail 的登录和代码工具启动参数。");
  if (skipped.length) console.log("这些像是带着密钥，当时没备，要自己补回来：\n" + skipped.join("\n"));
  console.log("临时工作文件、会话、改文件前的留底和可能含密钥的附件、技能文件没有恢复。开机前请核对待执行的任务，避免重复操作。");
}

function main() {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { dir: { type: "string" }, date: { type: "string" } }, strict: true });
  if ((values.dir !== undefined && !values.dir.trim()) || (values.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(values.date))) {
    throw new Problem("用法 bun run src/core/backup/restore.ts [--dir 数据目录] [--date 年-月-日]");
  }
  const home = homedir(), dir = resolve(values.dir ?? join(home, ".xuanwu/core-home"));
  if (!basename(dir) || info(dir)?.isSymbolicLink()) throw new Problem("不能往根目录或链接恢复");
  const where = { home, dir }, guard = lockHome(where);
  try {
    // 也要认旧版本和单独开着的 Store，不能靠端口或进程名猜。
    const file = join(dir, "xuanwu.db.lock");
    const locked = info(file);
    if (locked && !locked.isFile()) throw new Problem("数据目录的锁文件异常，不能恢复");
    // 查询只读锁，避免在旧目录建 journal 或改动锁文件。
    const lock = locked ? new Database(file, { readonly: true }) : undefined;
    try {
      try {
        lock?.run("pragma busy_timeout=0");
        lock?.run("begin");
        lock?.query("select count(*) from sqlite_master").get();
      } catch { throw new Problem("玄武正在运行或拿不到锁，请先关掉玄武再恢复"); }
      replace(where, values.date);
    } finally { lock?.close(); }
  } finally { guard.close(); }
}

if (import.meta.main) {
  try { main(); }
  catch (error) {
    console.error(error instanceof TypeError ? "用法 bun run src/core/backup/restore.ts [--dir 数据目录] [--date 年-月-日]" : why(error));
    process.exitCode = 1;
  }
}
