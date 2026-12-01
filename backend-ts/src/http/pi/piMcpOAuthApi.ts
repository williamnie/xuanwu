import type { RunnerDatabase } from "../../db/database.ts";
import { revokePiMcpApprovalGrants } from "../../db/repositories/pi.ts";
import { getPiMcpServer } from "../../db/repositories/piMcpServers.ts";
import {
  completeMcpOAuth, disconnectMcpOAuth, installMcpOAuthProviderFactory, MCP_OAUTH_CALLBACK_PATH, mcpOAuthStatus, parseRedirectedURL, startMcpOAuth
} from "../../mcp/client/mcpOAuth.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { pathID, redactSecrets } from "./piMcpDiscoveryApi.ts";
import { bt } from "../../i18n/text.ts";

/** 远程 MCP 的 OAuth 登录：开始、浏览器回调、手动粘贴跳转地址、断开。 */

type Context = { database: RunnerDatabase };
type Refresh = (database: RunnerDatabase, id: string) => Promise<Record<string, unknown>>;

export function registerPiMcpOAuthRoutes(router: Router, context: Context, refreshServerCapabilities: Refresh): void {
  router.post("/api/pi/mcp/servers/:id/oauth/start", (request) => oauthStartResponse(context, request, refreshServerCapabilities));
  router.post("/api/pi/mcp/servers/:id/oauth/complete", (request) => oauthCompleteResponse(context, request, refreshServerCapabilities));
  router.delete("/api/pi/mcp/servers/:id/oauth", (request) => oauthDisconnectResponse(context, request));
  router.get(MCP_OAUTH_CALLBACK_PATH, (request) => oauthCallbackResponse(context, request, refreshServerCapabilities));
  installMcpOAuthProviderFactory(context.database);
}

async function oauthStartResponse(context: Context, request: Request, refreshServerCapabilities: Refresh): Promise<Response> {
  const id = pathID(request, "servers");
  const server = getPiMcpServer(context.database, id);
  if (!server) throw new HttpError(404, bt("b.http.pi.piMcpOAuthApi.1"));
  const body = objectValue(await parseJsonBody(request).catch(() => ({})));
  try {
    const started = await startMcpOAuth(context.database, server, oauthRedirectURL(request, cleanString(body.redirect_origin)));
    if (started.status === "authorized") await refreshServerCapabilities(context.database, id).catch(() => undefined);
    return json({ ...started, sign_in: mcpOAuthStatus(context.database, id) });
  } catch (error) {
    throw new HttpError(502, bt("b.http.pi.piMcpOAuthApi.2", { value: error instanceof Error ? error.message : String(error) }));
  }
}

async function oauthCompleteResponse(context: Context, request: Request, refreshServerCapabilities: Refresh): Promise<Response> {
  const id = pathID(request, "servers");
  const body = objectValue(await parseJsonBody(request));
  const parsed = parseRedirectedURL(cleanString(body.redirected_url));
  try {
    await completeMcpOAuth(context.database, { ...parsed, serverID: id });
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }
  const refreshed = await refreshServerCapabilities(context.database, id);
  return json({ ...(redactSecrets(refreshed) as Record<string, unknown>), sign_in: mcpOAuthStatus(context.database, id) });
}

async function oauthDisconnectResponse(context: Context, request: Request): Promise<Response> {
  const id = pathID(request, "servers");
  revokePiMcpApprovalGrants(context.database, { serverID: id });
  await disconnectMcpOAuth(context.database, id);
  return json({ ok: true });
}

/** 浏览器从授权页跳回来：不带玄武的登录凭据，靠一次性 state 识别。 */
async function oauthCallbackResponse(context: Context, request: Request, refreshServerCapabilities: Refresh): Promise<Response> {
  const params = new URL(request.url).searchParams;
  try {
    const { server_id } = await completeMcpOAuth(context.database, {
      code: params.get("code") ?? "", error: params.get("error") ?? "", state: params.get("state") ?? ""
    });
    const refreshed = await refreshServerCapabilities(context.database, server_id).catch(() => null);
    const count = Array.isArray(refreshed?.capabilities) ? refreshed.capabilities.length : 0;
    return oauthPage(bt("b.http.pi.piMcpOAuthApi.3"), bt("b.http.pi.piMcpOAuthApi.5", { value: count ? bt("b.http.pi.piMcpOAuthApi.4", { count }) : "" }));
  } catch (error) {
    return oauthPage(bt("b.http.pi.piMcpOAuthApi.6"), error instanceof Error ? error.message : String(error), 400);
  }
}

function oauthRedirectURL(request: Request, origin: string): string {
  const configured = cleanString(process.env.XUANWU_MCP_OAUTH_REDIRECT_URL);
  if (configured) return configured;
  let base = new URL(request.url).origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") base = parsed.origin;
    } catch { /* 用请求自身的 origin */ }
  }
  return `${base}${MCP_OAUTH_CALLBACK_PATH}`;
}

function oauthPage(title: string, message: string, status = 200): Response {
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.6">
<h1 style="font-size:1.25rem">${escape(title)}</h1><p>${escape(message)}</p></body>`, { headers: { "content-type": "text/html; charset=utf-8" }, status });
}
