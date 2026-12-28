#!/usr/bin/env bun
/**
 * 打开网页：cd backend-ts && bun run src/core/web/main.ts [--real] [--port 3570] [--door 3572] [--dir 目录] [--model gpt-6.2-astra] [--helper gpt-6.2-sol]
 * 网页里选过模型后优先用保存的选择。
 * 真用时每天自动备份。停机恢复命令和数据清单见 ../backup/README.md。
 * --door 是手机和桌宠进来的口，配过设备才会打开。
 * 真用时有 ~/.xuanwu/fcm-service-account.json（或 XUANWU_FCM_SERVICE_ACCOUNT_FILE 指的文件）就给手机发锁屏提醒。
 * --real 是真用：只接真的能力，没有编的日历天气，钟不能拨。不带就是试用，外面全是假的。
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { FcmClient } from "../../app/fcm.ts";
import { packaged } from "../release.ts";
import { piUpdates } from "../piUpdates.ts";
import { startLab } from "./server.ts";
import { ensureUserBinOnPath } from "../../util/userBin.ts";

// dws、herdr 这些一键装的工具在 ~/.local/bin，服务的 PATH 里不一定有。
ensureUserBinOnPath();
const option = (name: string, fallback: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : process.argv[at + 1] ?? fallback; };
const real = packaged || process.argv.includes("--real");
const dir = resolve(option("dir", join(homedir(), real ? ".xuanwu/core-home" : ".xuanwu/core-lab")));
// Bun 按启动时的目录给页面里的文件起地址，从别处启动会白屏。
if (!packaged) process.chdir(join(import.meta.dir, "../../.."));
const models = { main: option("model", "gpt-6.2-astra"), helper: option("helper", "gpt-6.2-sol") };
const key = process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE ?? join(homedir(), ".xuanwu/fcm-service-account.json");
const lab = await startLab({ dir, secrets: [key, ...["fcm-service-account.json", "core-node/node.json"].map(name => join(homedir(), ".xuanwu", name)),
  // 桌宠的凭据：拿到它就能替主人点同意。
  `${join(homedir(), process.platform === "darwin" ? "Library/Application Support" : ".config", "xuanwu-pet")}/`], port: Number(option("port", "3570")), doorPort: Number(option("door", real ? "3572" : "3573")), real, models, push: real && existsSync(key) ? { sender: new FcmClient(key) } : undefined,
  old: real ? { db: join(homedir(), "Library/Application Support/xuanwu-bun-live/state/runner.db"), url: "http://127.0.0.1:3008/health" } : undefined });
if (real) lab.core.plug(piUpdates(lab.core));
console.log(`打开 ${lab.url}\n模型 ${lab.core.options.brain.model.id}（${lab.core.options.brain.model.provider}）；${real ? "真用，现在能上网查资料、记事、提醒" : "试用，对外动作全是假的"}。\n数据在 ${dir}，想从头来就换个 --dir。按 Ctrl+C 关掉。`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { void Promise.race([lab.stop(), Bun.sleep(8000)]).finally(() => process.exit(0)); });
