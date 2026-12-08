import type { RunnerDatabase } from "../database.ts";
import {
  type AssistantTool,
  type ToolAuditMetadata,
  type ToolEnvelopeMetadata,
  type ToolJsonSchema,
  type ToolPermission,
  type ToolProvider,
  type ToolProviderKind
} from "../../pi/tools/toolProviderEnvelope.ts";

type ProviderRow = {
  audit_json: string;
  created_at: string;
  default_timeout_ms: number;
  description: string;
  id: string;
  kind: ToolProviderKind;
  metadata_json: string;
  name: string;
  status: "enabled" | "disabled" | "degraded";
  updated_at: string;
  version: string;
};

type ToolRow = {
  audit_json: string;
  created_at: string;
  description: string;
  input_schema_json: string;
  metadata_json: string;
  name: string;
  output_schema_json: string;
  permission: ToolPermission;
  provider_id: string;
  timeout_ms: number;
  updated_at: string;
};

type StoredToolProvider = ToolProvider & { created_at: string; updated_at: string };
type StoredAssistantTool = AssistantTool & { created_at: string; updated_at: string };

export function listStoredToolProviders(db: RunnerDatabase): StoredToolProvider[] {
  return db.sqlite.query<ProviderRow, []>(
    "select * from assistant_tool_providers order by id asc"
  ).all().map(providerFromRow);
}

export function listStoredAssistantTools(db: RunnerDatabase): StoredAssistantTool[] {
  return db.sqlite.query<ToolRow, []>(
    "select * from assistant_tools order by provider_id asc, name asc"
  ).all().map(toolFromRow);
}

export function getStoredAssistantTool(
  db: RunnerDatabase,
  providerID: string,
  name: string
): StoredAssistantTool | null {
  const row = db.sqlite.query<ToolRow, [string, string]>(
    "select * from assistant_tools where provider_id=? and name=?"
  ).get(providerID, name);
  return row ? toolFromRow(row) : null;
}

function providerFromRow(row: ProviderRow): StoredToolProvider {
  return {
    audit: jsonValue<ToolAuditMetadata>(row.audit_json, { redact: [] }),
    created_at: row.created_at,
    default_timeout_ms: row.default_timeout_ms || undefined,
    description: row.description,
    id: row.id,
    kind: row.kind,
    metadata: jsonValue<ToolEnvelopeMetadata>(row.metadata_json, {}),
    name: row.name,
    status: row.status,
    updated_at: row.updated_at,
    version: row.version || undefined
  };
}

function toolFromRow(row: ToolRow): StoredAssistantTool {
  return {
    audit: jsonValue<ToolAuditMetadata>(row.audit_json, { redact: [] }),
    created_at: row.created_at,
    description: row.description,
    input_schema: jsonValue<ToolJsonSchema>(row.input_schema_json, {}),
    metadata: jsonValue<ToolEnvelopeMetadata>(row.metadata_json, {}),
    name: row.name,
    output_schema: optionalJsonSchema(row.output_schema_json),
    permission: row.permission,
    provider_id: row.provider_id,
    timeout_ms: row.timeout_ms || undefined,
    updated_at: row.updated_at
  };
}

function optionalJsonSchema(raw: string): ToolJsonSchema | undefined {
  const value = jsonValue<ToolJsonSchema>(raw, {});
  return Object.keys(value).length === 0 ? undefined : value;
}

export function jsonValue<T>(raw: string, fallback: T): T {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value as T : fallback;
  } catch {
    return fallback;
  }
}
