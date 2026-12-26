import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeWeb, dirs, openWeb } from "../exam/web.ts";

afterEach(closeWeb);
test("试用不备份，真用启动就备到自己主目录，设备页拿得到时间", async () => {
  const home = mkdtempSync(join(tmpdir(), "xw-home-")), dir = join(home, "data"), root = join(home, ".xuanwu/backups/core");
  dirs.push(home);
  const trial = await openWeb([], dir, false, home);
  expect((await trial.state()).backup).toBeUndefined();
  await trial.stop();
  expect(existsSync(root)).toBe(false);
  const real = await openWeb([], dir, true, home);
  const state = await real.until(s => !!s.backup?.last);
  expect(state.backup?.error).toBeUndefined();
  expect(readdirSync(root)).toHaveLength(1);
  const result = Bun.spawnSync([process.execPath, "run", "src/core/backup/restore.ts", "--dir", dir], { env: { ...process.env, HOME: home } });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toMatch(/正在|开着|先关/);
}, 15000);

test("没法建备份目录时网页照用，设备页能说出哪里失败了", async () => {
  const home = mkdtempSync(join(tmpdir(), "xw-full-"));
  dirs.push(home);
  mkdirSync(join(home, ".xuanwu"));
  writeFileSync(join(home, ".xuanwu/backups"), "旧的");
  const real = await openWeb([], join(home, "data"), true, home);
  expect((await real.until(s => !!s.backup?.error)).backup?.error).toMatch(/目录|写入/);
}, 15000);
