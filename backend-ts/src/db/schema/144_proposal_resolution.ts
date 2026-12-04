import type { SqlMigration } from "../migrations.ts";
import { proposalResolution } from "../repositories/pi/proposalResolution.ts";

/** ADR-XW-0103 S1：提案的了结方式。只加列并按 decided_by / decision_reason 回填，原值不动。 */
export const proposalResolutionMigration: SqlMigration = {
  id: "144_proposal_resolution",
  sql: "alter table pi_action_proposals add column resolution text not null default '';",
  apply(sqlite) {
    sqlite.run(this.sql);
    const rows = sqlite.query<{ id: string; status: string; decided_by: string; decision_reason: string; actions_json: string }, []>(
      "select id, status, decided_by, decision_reason, actions_json from pi_action_proposals where status<>'proposed'"
    ).all();
    const update = sqlite.query("update pi_action_proposals set resolution=? where id=?");
    for (const row of rows) {
      update.run(proposalResolution({
        status: row.status, decidedBy: row.decided_by, reason: row.decision_reason, actionTypes: actionTypes(row.actions_json)
      }), row.id);
    }
  }
};

function actionTypes(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.map((item) => String((item as { type?: unknown } | null)?.type ?? "")) : [];
  } catch { return []; }
}
