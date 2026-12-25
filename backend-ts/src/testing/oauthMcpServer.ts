import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

/** 测试用：要授权登录才能用的 MCP 服务，授权页一打开就当主人点了同意。 */
export function startOAuthMcpServer() {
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
