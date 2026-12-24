#!/usr/bin/env bun
/** 打开试用网页：cd backend-ts && bun run src/core/web/main.ts [--port 3570] [--dir 目录] [--model gpt-6.2-astra] */
import { homedir } from "node:os";
import { join } from "node:path";
import { codexBrain } from "../model.ts";
import { startLab } from "./server.ts";

const option = (name: string, fallback: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : process.argv[at + 1] ?? fallback; };
const dir = option("dir", join(homedir(), ".xuanwu/core-lab"));
const model = option("model", "gpt-6.2-astra");
const lab = await startLab({ dir, port: Number(option("port", "3570")), brain: await codexBrain(model, dir), dailyTokenAlert: 1_000_000 });
console.log(`打开 ${lab.url}\n模型 ${model}，走本机 Codex 的 ChatGPT 登录；对外动作全是假的。\n数据在 ${dir}，想从头来就换个 --dir。按 Ctrl+C 关掉。`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { lab.stop(); process.exit(0); });
