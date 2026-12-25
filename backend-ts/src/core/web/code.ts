#!/usr/bin/env bun
/** 给玄武的网页拿一次性的码：bun run src/core/web/code.ts [--dir 数据目录]。只有主人自己的终端跑得成。 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { newCode } from "./browsers.ts";

const at = process.argv.indexOf("--dir"), dir = resolve(at < 0 ? join(homedir(), ".xuanwu/core-home") : process.argv[at + 1] ?? "");
if (!existsSync(join(dir, "xuanwu.db"))) { console.error(`${dir} 里没有玄武的数据。要在玄武那台电脑上、你自己的终端里运行`); process.exit(1); }
console.log(`${newCode(dir)}\n填到玄武网页里。只能用一次，十分钟内有效，别发给别人。`);
