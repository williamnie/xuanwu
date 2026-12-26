#!/usr/bin/env bun
/**
 * 让这台电脑给玄武干活：cd backend-ts && XUANWU_PAIR='网页“设备”里给的那一串' bun run src/core/packages/node/main.ts
 * 连上过一次就记住了，以后不用再写。--dir 是放底账的目录，默认 ~/.xuanwu/core-node。
 * 只往外连，这台不开口。那边撤掉它，这里就退出。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type CoderSettings, openCoders } from "../coders.ts";
import { startNode } from "./node.ts";
import { narrow } from "../../app/devices.ts";
import { keepKey } from "../../app/outside.ts";
import { ensureUserBinOnPath } from "../../../util/userBin.ts";

// dws、herdr 这些一键装的工具在 ~/.local/bin，服务的 PATH 里不一定有。
ensureUserBinOnPath();
const option = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1]; };
const dir = resolve(option("dir") ?? join(homedir(), ".xuanwu/core-node")), file = join(dir, "node.json");
const read = (path: string) => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as Record<string, any> : {};
const pair = /^xuanwu:\/\/pair\?hub=(https?:\/\/[^&]+)&token=([\w-]+)$/.exec(process.env.XUANWU_PAIR ?? "");
const { hub, token } = (pair ? { hub: pair[1], token: pair[2] } : read(file)) as { hub?: string; token?: string };
if (!hub || !token) { console.error("还没配过。在玄武网页的“设备”里点“配电脑”，把那一行拿到这里运行"); process.exit(2); }
mkdirSync(dir, { recursive: true, mode: 0o700 });
const coders = await openCoders({ dir: join(dir, "code"), settings: () => (read(join(dir, "settings.json")).code ?? {}) as CoderSettings });
const node = await startNode({ hub, token, dir, home: homedir(), coders: coders.list, speakers: coders.speakers, log: event => { if (event.event === "node.connected") { writeFileSync(file, JSON.stringify({ hub, token }), { mode: 0o600 }); keepKey(homedir(), hub, narrow(token)); } console.log(JSON.stringify(event)); } })
  .catch(async (error: unknown) => { console.error(error instanceof Error ? error.message : error); await Promise.race([coders.stop(), Bun.sleep(8000)]); process.exit(1); });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void node.stop());
const problem = await node.done.then(() => undefined, (error: unknown) => error instanceof Error ? error.message : String(error));
await Promise.race([coders.stop(), Bun.sleep(8000)]);
// 走到这里是凭据被撤掉，或者两边版本对不上。重启也没用，所以不算故障，免得服务反复拉起来。
if (problem) console.error(problem);
process.exit(0);
