import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createDefaultRouter } from "../../http/server.ts";
import { requireBearerAuth } from "../../http/auth.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { closeAllMcpClients } from "./mcpClientPool.ts";

const openFixture = useTestDatabase();
const BASE_URL = "http://xuanwu.test";

afterEach(async () => { await closeAllMcpClients(); });

async function json(response: Response): Promise<any> {
  return await response.json();
}

describe("MCP OAuth", () => {
  test("auth_required → start → browser callback → tools readable", async () => {
    const auth = startOAuthMcpServer();
    const db = await openFixture();
    try {
      const router = createDefaultRouter({ database: db });
      const created = await json(await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers`, {
        body: JSON.stringify({ name: "Remote Notes", transport: { type: "http", url: `${auth.base}/mcp` } }), method: "POST"
      })));
      const id = encodeURIComponent(created.server.id);
      await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers/${id}`, { body: JSON.stringify({ enabled: true }), method: "PATCH" }));

      const before = await json(await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers/${id}/introspect`, { method: "POST" })));
      expect(before.server.readiness).toBe("auth_required");

      const started = await json(await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers/${id}/oauth/start`, {
        body: JSON.stringify({ redirect_origin: BASE_URL }), method: "POST"
      })));
      expect(started.status).toBe("redirect");
      const authorizationURL = new URL(started.authorization_url);
      expect(authorizationURL.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authorizationURL.searchParams.get("redirect_uri")).toBe(`${BASE_URL}/api/pi/mcp/oauth/callback`);

      // 用户在浏览器里同意 → 授权服务器带 code 跳回玄武。
      const consent = await fetch(authorizationURL, { redirect: "manual" });
      const callbackURL = new URL(consent.headers.get("location")!);
      const callbackRequest = new Request(callbackURL.toString());
      expect(requireBearerAuth(callbackRequest, "hub-token")).toBeUndefined();
      const callback = await router.handle(callbackRequest);
      expect(callback.status).toBe(200);
      expect(await callback.text()).toContain("已连接");

      const results = await json(await router.handle(new Request(`${BASE_URL}/api/pi/mcp/discovery/results`)));
      const server = results.servers.find((item: { id: string }) => item.id === created.server.id);
      expect(server).toMatchObject({ sign_in: { connected: true }, readiness: "ready", status: "available" });
      expect(results.capabilities.map((item: { name: string }) => item.name)).toContain("note_count");
      expect(JSON.stringify(results)).not.toContain(auth.accessToken);

      // 回调 state 只能用一次。
      expect((await router.handle(new Request(callbackURL.toString()))).status).toBe(400);
    } finally {
      auth.stop();
    }
  });

  test("manual completion accepts the pasted redirect URL", async () => {
    const auth = startOAuthMcpServer();
    const db = await openFixture();
    try {
      const router = createDefaultRouter({ database: db });
      const created = await json(await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers`, {
        body: JSON.stringify({ name: "Remote Notes", transport: { type: "streamable_http", url: `${auth.base}/mcp` } }), method: "POST"
      })));
      const id = encodeURIComponent(created.server.id);
      const started = await json(await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers/${id}/oauth/start`, {
        body: JSON.stringify({ redirect_origin: "http://localhost:3008" }), method: "POST"
      })));
      const consent = await fetch(started.authorization_url, { redirect: "manual" });
      const completed = await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers/${id}/oauth/complete`, {
        body: JSON.stringify({ redirected_url: consent.headers.get("location") }), method: "POST"
      }));
      expect(completed.status).toBe(200);
      expect(await json(completed)).toMatchObject({ sign_in: { connected: true }, server: { readiness: "ready" } });

      const bad = await router.handle(new Request(`${BASE_URL}/api/pi/mcp/servers/${id}/oauth/complete`, {
        body: JSON.stringify({ redirected_url: "http://localhost:3008/api/pi/mcp/oauth/callback?code=x&state=nope" }), method: "POST"
      }));
      expect(bad.status).toBe(400);
    } finally {
      auth.stop();
    }
  });
});

function startOAuthMcpServer() {
  const accessToken = `access-${crypto.randomUUID()}`;
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  let base = "";
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return Response.json({ authorization_servers: [base], resource: `${base}/mcp` });
      }
      if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
        return Response.json({
          authorization_endpoint: `${base}/authorize`, code_challenge_methods_supported: ["S256"],
          grant_types_supported: ["authorization_code", "refresh_token"], issuer: base, registration_endpoint: `${base}/register`,
          response_types_supported: ["code"], token_endpoint: `${base}/token`, token_endpoint_auth_methods_supported: ["none"]
        });
      }
      if (url.pathname === "/register") {
        const body = await request.json() as Record<string, unknown>;
        return Response.json({ ...body, client_id: "client-1", client_id_issued_at: Math.floor(Date.now() / 1000) }, { status: 201 });
      }
      if (url.pathname === "/authorize") {
        const code = crypto.randomUUID();
        const redirect = url.searchParams.get("redirect_uri")!;
        codes.set(code, { challenge: url.searchParams.get("code_challenge")!, redirect });
        const target = new URL(redirect);
        target.searchParams.set("code", code);
        target.searchParams.set("state", url.searchParams.get("state") ?? "");
        return Response.redirect(target.toString(), 302);
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await request.text());
        const entry = codes.get(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        if (!entry || entry.challenge !== challenge || entry.redirect !== form.get("redirect_uri")) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        codes.delete(form.get("code")!);
        return Response.json({ access_token: accessToken, expires_in: 3600, refresh_token: "refresh-1", token_type: "Bearer" });
      }
      if (url.pathname === "/mcp") {
        if (request.headers.get("authorization") !== `Bearer ${accessToken}`) {
          return new Response("unauthorized", {
            headers: { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }, status: 401
          });
        }
        const sessionID = request.headers.get("mcp-session-id") ?? "";
        let transport = sessions.get(sessionID);
        if (!transport) {
          transport = new WebStandardStreamableHTTPServerTransport({
            onsessioninitialized: (id) => { sessions.set(id, transport!); }, sessionIdGenerator: () => crypto.randomUUID()
          });
          const mcp = new McpServer({ name: "notes", version: "1.0.0" });
          mcp.registerTool("note_count", { annotations: { readOnlyHint: true }, description: "Count notes" },
            async () => ({ content: [{ text: "3", type: "text" }] }));
          await mcp.connect(transport);
        }
        return transport.handleRequest(request);
      }
      return new Response("not found", { status: 404 });
    }
  });
  base = `http://127.0.0.1:${server.port}`;
  return { accessToken, base, stop: () => server.stop(true) };
}
