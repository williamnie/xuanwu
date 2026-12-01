import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cleanString } from "../util/values.ts";
import type { EnvReader } from "./types.ts";

const DEFAULT_ADDR = "127.0.0.1:3008";

export type OpenDeps = {
  home?: string;
  platform?: NodeJS.Platform;
  readFile?: (path: string) => string;
  launch?: (command: string[]) => boolean;
};

/**
 * `xuanwu open`：在浏览器里打开玄武并自动带上 remote access token，用户不用去终端找 token 再粘贴。
 * token 放在 URL 的 hash 里（不会发到服务端），页面收下后立即从地址栏抹掉。
 * `--print` 只打印链接，适合远程/SSH 场景自己复制。
 */
export function runOpen(args: string[], env: EnvReader, deps: OpenDeps = {}): string {
  let addr = cleanString(env("XUANWU_ADDR")) || DEFAULT_ADDR;
  let printOnly = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--print") printOnly = true;
    else if (arg === "--addr" && args[index + 1]) addr = args[++index]!;
    else if (arg.startsWith("--addr=")) addr = arg.slice("--addr=".length);
    else throw new Error(`Unknown argument: ${arg}\nusage: xuanwu open [--print] [--addr host:port]`);
  }
  const token = findToken(env, deps);
  if (!token) {
    throw new Error("找不到 remote access token。请确认玄武已安装，或设置 XUANWU_AUTH_TOKEN_FILE 指向 token 文件。");
  }
  const url = `${baseUrl(addr)}/#token=${encodeURIComponent(token)}`;
  if (!printOnly && (deps.launch ?? launchBrowser)(browserCommand(deps.platform ?? process.platform, url))) {
    return `已在浏览器打开玄武。如果没有弹出，复制这个链接打开（含登录凭据，别发给别人）：\n${url}\n`;
  }
  return `复制这个链接到浏览器打开（含登录凭据，别发给别人）：\n${url}\n`;
}

export function tokenFileCandidates(env: EnvReader, home: string): string[] {
  const candidates = [cleanString(env("XUANWU_AUTH_TOKEN_FILE"))];
  const stateDir = cleanString(env("XUANWU_STATE_DIR"));
  if (stateDir) candidates.push(join(stateDir, "auth_token"));
  candidates.push(
    join(home, ".local", "state", "xuanwu", "auth_token"),
    join(home, "Library", "Application Support", "xuanwu-bun-live", "state", "auth_token")
  );
  return candidates.filter(Boolean);
}

function findToken(env: EnvReader, deps: OpenDeps): string {
  const direct = cleanString(env("XUANWU_AUTH_TOKEN"));
  if (direct) return direct;
  const read = deps.readFile ?? ((path: string) => readFileSync(path, "utf8"));
  for (const path of tokenFileCandidates(env, deps.home ?? homedir())) {
    try {
      const token = cleanString(read(path));
      if (token) return token;
    } catch {
      // 换下一个候选位置
    }
  }
  return "";
}

function baseUrl(addr: string): string {
  const trimmed = addr.trim().replace(/\/+$/, "");
  if (/^https?:\/\//.test(trimmed)) return trimmed;
  // 监听全部地址时，本机浏览器走回环地址。
  return `http://${trimmed.replace(/^(0\.0\.0\.0|\[::\]|::)(?=:)/, "127.0.0.1")}`;
}

function browserCommand(platform: NodeJS.Platform, url: string): string[] {
  if (platform === "darwin") return ["open", url];
  if (platform === "win32") return ["cmd", "/c", "start", "", url];
  return ["xdg-open", url];
}

function launchBrowser(command: string[]): boolean {
  try {
    const result = Bun.spawnSync(command, { stdout: "ignore", stderr: "ignore" });
    return result.exitCode === 0;
  } catch {
    return false;
  }
}
