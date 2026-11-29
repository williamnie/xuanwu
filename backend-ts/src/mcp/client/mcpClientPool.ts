import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isAuthError, McpClientError, normalizeConnectError, normalizeError } from "./mcpClientErrors.ts";

/**
 * 常驻 MCP 连接池：同一个 server 只建立一次连接，后续调用复用。
 * 配置变化（命令、参数、环境、URL、header）时自动重连；闲置超时、server 停用或删除时关闭。
 */

export type McpConnectionConfig =
  | { args: string[]; command: string; cwd?: string; env?: Record<string, string>; id: string; type: "stdio" }
  | { headers?: Record<string, string>; id: string; type: "http" | "sse" | "streamable_http"; url: string };

export { McpClientError, type McpClientErrorKind } from "./mcpClientErrors.ts";

export type McpAuthProviderFactory = (config: McpConnectionConfig) => OAuthClientProvider | undefined;

type Entry = {
  client: Client;
  closed: boolean;
  fingerprint: string;
  idleTimer?: ReturnType<typeof setTimeout>;
  inflight: number;
  lastUsed: number;
  serverID: string;
  stderr: string;
  transport: Transport;
};

type ListedCapabilities = {
  instructions?: string;
  resources: Record<string, unknown>[];
  serverInfo: Record<string, unknown>;
  tools: Record<string, unknown>[];
};

const STDERR_TAIL = 8 * 1024;
const MAX_LIVE = 16;
const MAX_LIST_PAGES = 20;
const pending = new Map<string, Promise<Entry>>();
const live = new Map<string, Entry>();
let authProviderFactory: McpAuthProviderFactory | undefined;

export function setMcpAuthProviderFactory(factory: McpAuthProviderFactory | undefined): void {
  authProviderFactory = factory;
}

export function mcpConnectionFingerprint(config: McpConnectionConfig): string {
  return createHash("sha256").update(JSON.stringify(config.type === "stdio"
    ? [config.type, config.command, config.args, config.cwd ?? "", sortedRecord(config.env)]
    : [config.type, config.url, sortedRecord(config.headers)])).digest("hex");
}

export async function mcpCallTool(config: McpConnectionConfig, name: string, args: Record<string, unknown>, timeoutMs: number) {
  return withClient(config, timeoutMs, (client) =>
    client.callTool({ arguments: args, name }, undefined, { maxTotalTimeout: timeoutMs * 4, resetTimeoutOnProgress: true, timeout: timeoutMs }));
}

export async function mcpReadResource(config: McpConnectionConfig, uri: string, timeoutMs: number) {
  return withClient(config, timeoutMs, (client) => client.readResource({ uri }, { timeout: timeoutMs }));
}

export async function mcpListCapabilities(config: McpConnectionConfig, timeoutMs: number): Promise<ListedCapabilities> {
  return withClient(config, timeoutMs, async (client) => {
    const capabilities = client.getServerCapabilities() ?? {};
    const tools = capabilities.tools ? await paginate((cursor) =>
      client.listTools(cursor ? { cursor } : {}, { timeout: timeoutMs }).then((page) => ({ items: page.tools, next: page.nextCursor }))) : [];
    const resources = capabilities.resources ? await paginate((cursor) =>
      client.listResources(cursor ? { cursor } : {}, { timeout: timeoutMs }).then((page) => ({ items: page.resources, next: page.nextCursor })))
      .catch(() => []) : [];
    return {
      instructions: client.getInstructions(),
      resources: resources as Record<string, unknown>[],
      serverInfo: { ...(client.getServerVersion() ?? {}) },
      tools: tools as Record<string, unknown>[]
    };
  });
}

/** 停用、删除或改配置时调用；正在进行的调用会收到连接关闭错误。 */
export async function closeMcpClient(serverID: string): Promise<void> {
  pending.delete(serverID);
  const entry = live.get(serverID);
  if (entry) await closeEntry(entry);
}

export async function closeAllMcpClients(): Promise<void> {
  pending.clear();
  await Promise.all([...live.values()].map(closeEntry));
}

export function liveMcpClients(): { inflight: number; last_used_at: string; server_id: string }[] {
  return [...live.values()].map((entry) => ({ inflight: entry.inflight, last_used_at: new Date(entry.lastUsed).toISOString(), server_id: entry.serverID }));
}

export function mcpClientStderr(serverID: string): string {
  return live.get(serverID)?.stderr ?? "";
}

async function withClient<T>(config: McpConnectionConfig, timeoutMs: number, run: (client: Client) => Promise<T>): Promise<T> {
  const entry = await acquire(config, timeoutMs);
  entry.inflight += 1;
  clearTimeout(entry.idleTimer);
  try {
    return await run(entry.client);
  } catch (error) {
    throw normalizeError(error, entry);
  } finally {
    entry.inflight -= 1;
    entry.lastUsed = Date.now();
    scheduleIdle(entry);
  }
}

async function acquire(config: McpConnectionConfig, timeoutMs: number): Promise<Entry> {
  const fingerprint = mcpConnectionFingerprint(config);
  const current = live.get(config.id);
  if (current && !current.closed && current.fingerprint === fingerprint) return current;
  if (current) await closeEntry(current);
  const waiting = pending.get(config.id);
  if (waiting) {
    const entry = await waiting;
    if (entry.fingerprint === fingerprint && !entry.closed) return entry;
  }
  const connecting = connect(config, fingerprint, Math.max(timeoutMs, connectTimeoutMs()));
  pending.set(config.id, connecting);
  try {
    const entry = await connecting;
    if (pending.get(config.id) !== connecting) {
      await closeEntry(entry);
      throw new McpClientError("unavailable", "MCP server was disabled while connecting");
    }
    live.set(config.id, entry);
    await evictOverflow();
    return entry;
  } finally {
    if (pending.get(config.id) === connecting) pending.delete(config.id);
  }
}

async function connect(config: McpConnectionConfig, fingerprint: string, timeoutMs: number): Promise<Entry> {
  if (config.type === "stdio") return connectWith(config, fingerprint, timeoutMs, stdioTransport(config));
  const auth = authProvider(config);
  if (config.type === "sse") return connectWith(config, fingerprint, timeoutMs, sseTransport(config, auth));
  try {
    return await connectWith(config, fingerprint, timeoutMs, streamableTransport(config, auth));
  } catch (error) {
    // 老服务只支持 SSE：显式声明 streamable_http 时不回退。
    if (config.type === "streamable_http" || isAuthError(error) || (error instanceof McpClientError && error.kind === "auth_required")) throw error;
    return connectWith(config, fingerprint, timeoutMs, sseTransport(config, auth));
  }
}

async function connectWith(config: McpConnectionConfig, fingerprint: string, timeoutMs: number, transport: Transport): Promise<Entry> {
  const client = new Client({ name: "xuanwu", version: "1.0.0" }, { capabilities: {} });
  const entry: Entry = { client, closed: false, fingerprint, inflight: 0, lastUsed: Date.now(), serverID: config.id, stderr: "", transport };
  if (transport instanceof StdioClientTransport) {
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      entry.stderr = (entry.stderr + chunk.toString()).slice(-STDERR_TAIL);
    });
  }
  client.onclose = () => {
    entry.closed = true;
    clearTimeout(entry.idleTimer);
    if (live.get(config.id) === entry) live.delete(config.id);
  };
  try {
    await client.connect(transport, { timeout: timeoutMs });
    return entry;
  } catch (error) {
    await client.close().catch(() => undefined);
    throw normalizeConnectError(error, config, entry);
  }
}

function stdioTransport(config: Extract<McpConnectionConfig, { type: "stdio" }>): Transport {
  return new StdioClientTransport({
    args: config.args,
    command: config.command,
    ...(config.cwd ? { cwd: config.cwd } : {}),
    env: { ...getDefaultEnvironment(), ...definedEnv(["TMPDIR", "LANG"]), ...(config.env ?? {}) },
    stderr: "pipe"
  });
}

function streamableTransport(config: Extract<McpConnectionConfig, { url: string }>, authProvider?: OAuthClientProvider): Transport {
  return new StreamableHTTPClientTransport(new URL(config.url), {
    ...(authProvider ? { authProvider } : {}),
    requestInit: { headers: config.headers ?? {} }
  });
}

function sseTransport(config: Extract<McpConnectionConfig, { url: string }>, authProvider?: OAuthClientProvider): Transport {
  const headers = config.headers ?? {};
  return new SSEClientTransport(new URL(config.url), {
    ...(authProvider ? { authProvider } : {}),
    eventSourceInit: { fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string> ?? {}), ...headers } }) },
    requestInit: { headers }
  });
}

function authProvider(config: McpConnectionConfig): OAuthClientProvider | undefined {
  try { return authProviderFactory?.(config); } catch { return undefined; }
}

function scheduleIdle(entry: Entry): void {
  if (entry.closed || entry.inflight > 0) return;
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (entry.inflight === 0) void closeEntry(entry);
  }, idleTimeoutMs());
  entry.idleTimer.unref?.();
}

async function evictOverflow(): Promise<void> {
  if (live.size <= MAX_LIVE) return;
  const idle = [...live.values()].filter((entry) => entry.inflight === 0).sort((left, right) => left.lastUsed - right.lastUsed);
  for (const entry of idle.slice(0, live.size - MAX_LIVE)) await closeEntry(entry);
}

async function closeEntry(entry: Entry): Promise<void> {
  if (live.get(entry.serverID) === entry) live.delete(entry.serverID);
  clearTimeout(entry.idleTimer);
  if (entry.closed) return;
  entry.closed = true;
  await entry.client.close().catch(() => undefined);
}

async function paginate<T>(load: (cursor?: string) => Promise<{ items: T[]; next?: string }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const result = await load(cursor);
    items.push(...result.items);
    if (!result.next) break;
    cursor = result.next;
  }
  return items;
}

function sortedRecord(value: Record<string, string> | undefined): [string, string][] {
  return Object.entries(value ?? {}).sort(([left], [right]) => left.localeCompare(right));
}

function definedEnv(keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.flatMap((key) => process.env[key] ? [[key, process.env[key] as string]] : []));
}

function idleTimeoutMs(): number {
  return positiveEnv("XUANWU_MCP_IDLE_MS", 10 * 60_000);
}

function connectTimeoutMs(): number {
  // 首次 npx/uvx 可能需要下载包。
  return positiveEnv("XUANWU_MCP_CONNECT_TIMEOUT_MS", 90_000);
}

function positiveEnv(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
