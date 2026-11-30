import type { RunnerDatabase } from "../../database.ts";
import { now, requiredString } from "./common.ts";
import { cleanString } from "../../../util/values.ts";

type PiMcpApprovalGrant = {
  capability_fingerprint: string;
  capability_id: string;
  created_at: string;
  granted_by: string;
  id: string;
  project_id: string;
  reason: string;
  revoked_at: string;
  updated_at: string;
};

const COLUMNS = `id, project_id, capability_id, capability_fingerprint, granted_by,
  reason, revoked_at, created_at, updated_at`;

export function listPiMcpApprovalGrants(
  db: RunnerDatabase,
  filter: { capabilityID?: string; projectID?: string; activeOnly?: boolean } = {}
): PiMcpApprovalGrant[] {
  const conditions: string[] = [];
  const values: string[] = [];
  if (cleanString(filter.projectID)) {
    conditions.push("project_id=?");
    values.push(cleanString(filter.projectID));
  }
  if (cleanString(filter.capabilityID)) {
    conditions.push("capability_id=?");
    values.push(cleanString(filter.capabilityID));
  }
  if (filter.activeOnly !== false) conditions.push("revoked_at=''");
  const where = conditions.length > 0 ? ` where ${conditions.join(" and ")}` : "";
  return db.sqlite.query<Record<string, unknown>, string[]>(
    `select ${COLUMNS} from pi_mcp_approval_grants${where} order by created_at desc, id desc`
  ).all(...values).map(mapGrant);
}

/** 先找项目级授权，再找实例级（project_id=''）授权。 */
export function getActivePiMcpApprovalGrant(
  db: RunnerDatabase,
  projectID: string,
  capabilityID: string
): PiMcpApprovalGrant | null {
  const scopes = cleanString(projectID) ? [cleanString(projectID), ""] : [""];
  for (const scope of scopes) {
    const row = db.sqlite.query<Record<string, unknown>, [string, string]>(
      `select ${COLUMNS} from pi_mcp_approval_grants where project_id=? and capability_id=? and revoked_at=''
       order by created_at desc, id desc limit 1`
    ).get(scope, cleanString(capabilityID));
    if (row) return mapGrant(row);
  }
  return null;
}

export function revokePiMcpApprovalGrant(db: RunnerDatabase, id: string): boolean {
  const timestamp = now();
  const result = db.sqlite.run(
    "update pi_mcp_approval_grants set revoked_at=?, updated_at=? where id=? and revoked_at=''",
    [timestamp, timestamp, requiredString(id, "id")]
  );
  return result.changes > 0;
}

export function grantPiMcpCapabilityApproval(db: RunnerDatabase, input: {
  capabilityFingerprint: string;
  capabilityID: string;
  grantedBy: string;
  /** '' = 实例级 */
  projectID: string;
  reason?: string;
}): PiMcpApprovalGrant {
  const projectID = cleanString(input.projectID);
  const capabilityID = requiredString(input.capabilityID, "capability_id");
  const timestamp = now();
  db.sqlite.run("update pi_mcp_approval_grants set revoked_at=?, updated_at=? where project_id=? and capability_id=? and revoked_at=''",
    [timestamp, timestamp, projectID, capabilityID]);
  const id = crypto.randomUUID();
  db.sqlite.run(`insert into pi_mcp_approval_grants
    (id, project_id, capability_id, capability_fingerprint, granted_by, reason, revoked_at, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, '', ?, ?)`, [
    id,
    projectID,
    capabilityID,
    requiredString(input.capabilityFingerprint, "capability_fingerprint"),
    requiredString(input.grantedBy, "granted_by"),
    cleanString(input.reason),
    timestamp,
    timestamp
  ]);
  return mapGrant(db.sqlite.query<Record<string, unknown>, [string]>(`select ${COLUMNS} from pi_mcp_approval_grants where id=?`).get(id)!);
}

export function revokePiMcpApprovalGrants(
  db: RunnerDatabase,
  filter: { capabilityID?: string; projectID?: string; serverID?: string },
  timestamp = now()
): number {
  const conditions = ["revoked_at=''"];
  const values: string[] = [];
  if (cleanString(filter.projectID)) {
    conditions.push("project_id=?");
    values.push(cleanString(filter.projectID));
  }
  if (cleanString(filter.capabilityID)) {
    conditions.push("capability_id=?");
    values.push(cleanString(filter.capabilityID));
  }
  if (cleanString(filter.serverID)) {
    conditions.push("capability_id in (select id from pi_mcp_capabilities where server_id=?)");
    values.push(cleanString(filter.serverID));
  }
  if (values.length === 0) return 0;
  const result = db.sqlite.run(
    `update pi_mcp_approval_grants set revoked_at=?, updated_at=? where ${conditions.join(" and ")}`,
    [timestamp, timestamp, ...values]
  );
  return result.changes;
}

function mapGrant(row: Record<string, unknown>): PiMcpApprovalGrant {
  return {
    capability_fingerprint: requiredString(row.capability_fingerprint, "capability_fingerprint"),
    capability_id: requiredString(row.capability_id, "capability_id"),
    created_at: requiredString(row.created_at, "created_at"),
    granted_by: requiredString(row.granted_by, "granted_by"),
    id: requiredString(row.id, "id"),
    project_id: cleanString(row.project_id),
    reason: cleanString(row.reason),
    revoked_at: cleanString(row.revoked_at),
    updated_at: requiredString(row.updated_at, "updated_at")
  };
}
