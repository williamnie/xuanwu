import type { Database as SQLiteDatabase } from "bun:sqlite";
import type { SqlMigration } from "../migrations.ts";

/**
 * MCP「以后都允许」跟着用户本人走（2026-11-28）：project_id='' 表示实例级授权，App 对话（不绑定项目）也能记住。
 * 原表对 projects(id) 有外键，'' 写不进去；重建表去掉该外键，改用触发器在项目删除时清掉项目级授权。
 */
export const mcpInstanceGrantsMigration: SqlMigration = {
  id: "141_mcp_instance_grants",
  sql: "",
  apply(sqlite: SQLiteDatabase): void {
    sqlite.run(`
      create table pi_mcp_approval_grants_next (
        id text primary key,
        project_id text not null default '',
        capability_id text not null,
        capability_fingerprint text not null,
        granted_by text not null,
        reason text not null default '',
        revoked_at text not null default '',
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        foreign key(capability_id) references pi_mcp_capabilities(id) on delete cascade
      )
    `);
    sqlite.run(`insert into pi_mcp_approval_grants_next
      (id, project_id, capability_id, capability_fingerprint, granted_by, reason, revoked_at, created_at, updated_at)
      select id, project_id, capability_id, capability_fingerprint, granted_by, reason, revoked_at, created_at, updated_at
      from pi_mcp_approval_grants`);
    sqlite.run("drop table pi_mcp_approval_grants");
    sqlite.run("alter table pi_mcp_approval_grants_next rename to pi_mcp_approval_grants");
    sqlite.run(`create unique index ux_pi_mcp_approval_grant_scope
      on pi_mcp_approval_grants(project_id, capability_id) where revoked_at=''`);
    sqlite.run(`create index idx_pi_mcp_approval_grants_capability
      on pi_mcp_approval_grants(capability_id, revoked_at)`);
    sqlite.run(`create trigger trg_pi_mcp_approval_grants_project_delete after delete on projects
      begin delete from pi_mcp_approval_grants where project_id=old.id and old.id<>''; end`);
  }
};
