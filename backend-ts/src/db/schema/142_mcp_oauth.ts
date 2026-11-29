import type { SqlMigration } from "../migrations.ts";

/** 远程 MCP 的 OAuth（2026-11-28）：每个 server 一行，保存动态注册的客户端、令牌、PKCE verifier 与一次性 state。 */
export const mcpOAuthMigration: SqlMigration = {
  id: "142_mcp_oauth",
  sql: `
create table pi_mcp_oauth (
  server_id text primary key references pi_mcp_servers(id) on delete cascade,
  redirect_url text not null default '',
  client_information_json text not null default '',
  tokens_json text not null default '',
  code_verifier text not null default '',
  state text not null default '',
  state_expires_at text not null default '',
  authorization_url text not null default '',
  discovery_json text not null default '',
  last_error text not null default '',
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index idx_pi_mcp_oauth_state on pi_mcp_oauth(state) where state<>'';
`
};
