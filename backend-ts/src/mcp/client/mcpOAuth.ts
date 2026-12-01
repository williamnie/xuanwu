import { randomBytes } from "node:crypto";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiMcpServer, type PiMcpServer } from "../../db/repositories/piMcpServers.ts";
import { cleanString } from "../../util/values.ts";
import { closeMcpClient, setMcpAuthProviderFactory, type McpConnectionConfig } from "./mcpClientPool.ts";
import { bt } from "../../i18n/text.ts";

/**
 * 远程 MCP 的 OAuth 2.1（授权码 + PKCE，支持动态注册）。令牌存在数据库，SDK 到期自动刷新。
 * 授权跳转只在用户点「授权」时发生；普通调用里令牌失效只会报 auth_required，不会自己打开浏览器。
 */

export const MCP_OAUTH_CALLBACK_PATH = "/api/pi/mcp/oauth/callback";
const STATE_TTL_MS = 15 * 60_000;

type OAuthRow = {
  authorization_url: string; client_information_json: string; code_verifier: string; discovery_json: string;
  last_error: string; redirect_url: string; server_id: string; state: string; state_expires_at: string; tokens_json: string;
};

export type McpOAuthStatus = { connected: boolean; has_client: boolean; last_error: string; pending: boolean; redirect_url: string };

class DatabaseOAuthProvider implements OAuthClientProvider {
  capturedAuthorizationURL = "";

  constructor(private readonly db: RunnerDatabase, private readonly serverID: string, private readonly interactive: boolean) {}

  get redirectUrl(): string {
    return row(this.db, this.serverID)?.redirect_url ?? "";
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Xuanwu",
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: [this.redirectUrl],
      response_types: ["code"],
      token_endpoint_auth_method: "none"
    };
  }

  state(): string {
    const state = randomBytes(24).toString("base64url");
    update(this.db, this.serverID, { state, state_expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString() });
    return state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return parse<OAuthClientInformationMixed>(row(this.db, this.serverID)?.client_information_json);
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    update(this.db, this.serverID, { client_information_json: JSON.stringify(info) });
  }

  tokens(): OAuthTokens | undefined {
    return parse<OAuthTokens>(row(this.db, this.serverID)?.tokens_json);
  }

  saveTokens(tokens: OAuthTokens): void {
    update(this.db, this.serverID, { last_error: "", tokens_json: JSON.stringify(tokens) });
  }

  redirectToAuthorization(url: URL): void {
    this.capturedAuthorizationURL = url.toString();
    update(this.db, this.serverID, { authorization_url: this.capturedAuthorizationURL });
    if (!this.interactive) update(this.db, this.serverID, { last_error: "authorization required" });
  }

  saveCodeVerifier(verifier: string): void {
    update(this.db, this.serverID, { code_verifier: verifier });
  }

  codeVerifier(): string {
    const verifier = row(this.db, this.serverID)?.code_verifier ?? "";
    if (!verifier) throw new Error("OAuth code verifier is missing; start authorization again");
    return verifier;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    update(this.db, this.serverID, { discovery_json: JSON.stringify(state) });
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return parse<OAuthDiscoveryState>(row(this.db, this.serverID)?.discovery_json);
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    const patch: Partial<OAuthRow> = {};
    if (scope === "all" || scope === "client") patch.client_information_json = "";
    if (scope === "all" || scope === "tokens") patch.tokens_json = "";
    if (scope === "all" || scope === "verifier") patch.code_verifier = "";
    if (scope === "all" || scope === "discovery") patch.discovery_json = "";
    update(this.db, this.serverID, patch);
  }
}

/** 连接池只给已经开始过 OAuth 的 server 挂上 provider；其余远程 server 照旧用 header。 */
export function installMcpOAuthProviderFactory(db: RunnerDatabase): void {
  setMcpAuthProviderFactory((config: McpConnectionConfig) => {
    if (config.type === "stdio" || !row(db, config.id)) return undefined;
    return new DatabaseOAuthProvider(db, config.id, false);
  });
}

export async function startMcpOAuth(db: RunnerDatabase, server: PiMcpServer, redirectURL: string): Promise<{ authorization_url: string; status: "authorized" | "redirect" }> {
  if (server.transport_type === "stdio" || !server.url) throw new Error(bt("b.mcp.client.mcpOAuth.1"));
  const existing = row(db, server.id);
  // 回调地址变了，旧的动态注册客户端不能再用。
  const clientInfo = existing && existing.redirect_url === redirectURL ? existing.client_information_json : "";
  db.sqlite.run(`insert into pi_mcp_oauth (server_id, redirect_url, client_information_json) values (?, ?, ?)
    on conflict(server_id) do update set redirect_url=excluded.redirect_url, client_information_json=excluded.client_information_json,
      code_verifier='', state='', state_expires_at='', authorization_url='', last_error='', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  [server.id, redirectURL, clientInfo]);
  const provider = new DatabaseOAuthProvider(db, server.id, true);
  const result = await auth(provider, { serverUrl: server.url }).catch((error: unknown) => {
    update(db, server.id, { last_error: errorText(error) });
    throw error;
  });
  if (result === "AUTHORIZED") {
    await closeMcpClient(server.id);
    return { authorization_url: "", status: "authorized" };
  }
  return { authorization_url: provider.capturedAuthorizationURL, status: "redirect" };
}

/** 回调或手动粘贴跳转后的地址：按一次性 state 找到 server，换取令牌。 */
export async function completeMcpOAuth(db: RunnerDatabase, input: { code: string; error?: string; serverID?: string; state: string }): Promise<{ server_id: string }> {
  const state = cleanString(input.state);
  const found = state ? db.sqlite.query<OAuthRow, [string]>("select * from pi_mcp_oauth where state=?").get(state) : null;
  if (!found || (input.serverID && found.server_id !== input.serverID)) throw new Error(bt("b.mcp.client.mcpOAuth.2"));
  if (Date.parse(found.state_expires_at) < Date.now()) throw new Error(bt("b.mcp.client.mcpOAuth.3"));
  update(db, found.server_id, { state: "", state_expires_at: "" });
  if (cleanString(input.error)) {
    update(db, found.server_id, { last_error: cleanString(input.error) });
    throw new Error(bt("b.mcp.client.mcpOAuth.4", { cleanString: cleanString(input.error) }));
  }
  const server = getPiMcpServer(db, found.server_id);
  if (!server?.url) throw new Error(bt("b.mcp.client.mcpOAuth.5"));
  const provider = new DatabaseOAuthProvider(db, server.id, true);
  try {
    await auth(provider, { authorizationCode: cleanString(input.code), serverUrl: server.url });
  } catch (error) {
    update(db, server.id, { last_error: errorText(error) });
    throw error;
  }
  update(db, server.id, { authorization_url: "", code_verifier: "" });
  await closeMcpClient(server.id);
  return { server_id: server.id };
}

export function parseRedirectedURL(value: string): { code: string; error: string; state: string } {
  let url: URL;
  try { url = new URL(cleanString(value)); } catch { throw new Error(bt("b.mcp.client.mcpOAuth.6")); }
  return { code: url.searchParams.get("code") ?? "", error: url.searchParams.get("error") ?? "", state: url.searchParams.get("state") ?? "" };
}

export function mcpOAuthStatus(db: RunnerDatabase, serverID: string): McpOAuthStatus | null {
  const found = row(db, serverID);
  if (!found) return null;
  return {
    connected: Boolean(parse<OAuthTokens>(found.tokens_json)?.access_token),
    has_client: found.client_information_json !== "",
    last_error: found.last_error,
    pending: found.state !== "" && Date.parse(found.state_expires_at) > Date.now(),
    redirect_url: found.redirect_url
  };
}

export async function disconnectMcpOAuth(db: RunnerDatabase, serverID: string): Promise<void> {
  db.sqlite.run("delete from pi_mcp_oauth where server_id=?", [serverID]);
  await closeMcpClient(serverID);
}

function row(db: RunnerDatabase, serverID: string): OAuthRow | null {
  return db.sqlite.query<OAuthRow, [string]>("select * from pi_mcp_oauth where server_id=?").get(serverID);
}

function update(db: RunnerDatabase, serverID: string, patch: Partial<OAuthRow>): void {
  const entries = Object.entries(patch);
  if (entries.length === 0) return;
  db.sqlite.run(`update pi_mcp_oauth set ${entries.map(([key]) => `${key}=?`).join(", ")}, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where server_id=?`,
    [...entries.map(([, value]) => String(value ?? "")), serverID]);
}

function parse<T>(text: string | undefined): T | undefined {
  if (!text) return undefined;
  try { return JSON.parse(text) as T; } catch { return undefined; }
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}
