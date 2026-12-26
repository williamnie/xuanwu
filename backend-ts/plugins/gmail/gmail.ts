/**
 * Gmail 插件的 I/O 部分：OAuth 令牌、Gmail API。只用 fetch，不装依赖。
 *
 * 凭据归插件自己：OAuth 客户端是你在 Google Cloud 建的「桌面应用」客户端（GMAIL_CLIENT_FILE 指向下载的 JSON），
 * 登录得到的令牌存在 ~/.config/xuanwu-gmail/token.json（0600），玄武不读。权限只要 gmail.readonly 与 gmail.send。
 * GMAIL_API_BASE / GMAIL_AUTH_URL / GMAIL_TOKEN_URL / GMAIL_STATE_DIR 只供测试指向假服务，不是插件设置。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"];

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;

function home(env: Env): string {
  return env.HOME || homedir();
}

export function paths(env: Env = process.env): { token: string; state: string; client: string } {
  const dir = env.GMAIL_STATE_DIR || join(home(env), ".config", "xuanwu-gmail");
  return { token: join(dir, "token.json"), state: join(dir, "state.json"), client: join(dir, "client.json") };
}

export function endpoints(env: Env = process.env) {
  return {
    api: env.GMAIL_API_BASE || "https://gmail.googleapis.com/gmail/v1",
    auth: env.GMAIL_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth",
    token: env.GMAIL_TOKEN_URL || "https://oauth2.googleapis.com/token"
  };
}

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** 0600、先写临时文件再改名：写一半崩了不会留下坏文件。 */
export function writeSecret(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export type Client = { clientId: string; clientSecret: string };

/** Google Cloud 下载的客户端 JSON：`{"installed": {"client_id", "client_secret", …}}`。未设置时用默认位置。 */
export function loadClient(env: Env = process.env): Client {
  const file = (env.GMAIL_CLIENT_FILE ?? "").trim() || paths(env).client;
  const path = file.startsWith("~/") ? join(home(env), file.slice(2)) : file;
  if (!existsSync(path)) throw new Error(`找不到 OAuth 客户端文件：${path}`);
  const raw = JSON.parse(readFileSync(path, "utf8")) as Json;
  const entry = (raw.installed ?? raw.web ?? raw) as Json;
  if (typeof entry.client_id !== "string" || typeof entry.client_secret !== "string") throw new Error("OAuth 客户端文件里没有 client_id / client_secret（要「桌面应用」类型）");
  return { clientId: entry.client_id, clientSecret: entry.client_secret };
}

export type Token = { access_token: string; refresh_token: string; /** 毫秒时间戳 */ expiry: number; email: string };

export function storedToken(env: Env = process.env): Token | null {
  const token = readJson<Token | null>(paths(env).token, null);
  return token && typeof token.refresh_token === "string" && token.refresh_token !== "" ? token : null;
}

/** 拿一个有效的 access token，快过期就刷新并存回去。 */
export async function accessToken(env: Env = process.env, fetcher: typeof fetch = fetch): Promise<Token> {
  const token = storedToken(env);
  if (token === null) throw new Error("还没登录 Gmail：在插件中心点「授权」");
  if (token.expiry - Date.now() > 60_000) return token;
  const client = loadClient(env);
  const response = await fetcher(endpoints(env).token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, refresh_token: token.refresh_token, grant_type: "refresh_token" })
  });
  const body = (await response.json()) as Json;
  if (!response.ok || typeof body.access_token !== "string") throw new Error(`刷新令牌失败（${response.status}）：${String(body.error_description ?? body.error ?? "")}。重新授权试试`);
  const next: Token = { ...token, access_token: body.access_token, expiry: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
  writeSecret(paths(env).token, next);
  return next;
}

/** 服务端明确回了错误（没发出去 / 没读到）；网络错误则是普通 Error。 */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, token: Token, init: RequestInit = {}, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<T> {
  const response = await fetcher(`${endpoints(env).api}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token.access_token}`, "content-type": "application/json", ...(init.headers ?? {}) }
  });
  if (!response.ok) throw new HttpError(response.status, `Gmail API ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return (await response.json()) as T;
}
