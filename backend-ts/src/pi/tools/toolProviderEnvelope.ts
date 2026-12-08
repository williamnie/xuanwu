import { cleanString, isRecord } from "../../util/values.ts";

const TOOL_PROVIDER_KINDS = ["builtin", "cli", "mcp", "http", "browser"] as const;
export const TOOL_PERMISSIONS = ["read", "write", "dangerous"] as const;
const TOOL_RESULT_STATUSES = ["succeeded", "failed", "timeout", "denied"] as const;

export type ToolProviderKind = (typeof TOOL_PROVIDER_KINDS)[number];
export type ToolPermission = (typeof TOOL_PERMISSIONS)[number];
export type ToolResultStatus = (typeof TOOL_RESULT_STATUSES)[number];
export type ToolJsonSchema = Record<string, unknown>;
export type ToolEnvelopeMetadata = Record<string, unknown>;

const PI_RUNTIME_TOOL_PROFILES = [
  "chat",
  "review",
  "acceptance",
  "recovery"
] as const;

export type PiRuntimeToolProfile = (typeof PI_RUNTIME_TOOL_PROFILES)[number];

export type PiRuntimeToolPolicy = {
  aliases: string[];
  family: string;
  profiles: PiRuntimeToolProfile[];
  risk_level: "low" | "medium" | "high";
};

export type ToolAuditMetadata = {
  redact: string[];
  actor?: string;
  category?: string;
  retention?: "ephemeral" | "standard" | "extended";
  tags?: string[];
  metadata?: ToolEnvelopeMetadata;
};

export type ToolProvider = {
  id: string;
  kind: ToolProviderKind;
  name: string;
  description?: string;
  status?: "enabled" | "disabled" | "degraded";
  version?: string;
  default_timeout_ms?: number;
  audit?: ToolAuditMetadata;
  metadata?: ToolEnvelopeMetadata;
};

export type AssistantTool = {
  name: string;
  provider_id: string;
  description: string;
  input_schema: ToolJsonSchema;
  output_schema?: ToolJsonSchema;
  permission: ToolPermission;
  timeout_ms?: number;
  audit: ToolAuditMetadata;
  metadata?: ToolEnvelopeMetadata;
};

export function assistantToolRuntimePolicy(tool: Pick<AssistantTool, "metadata" | "permission">): PiRuntimeToolPolicy {
  const metadata = isRecord(tool.metadata?.xuanwu_runtime) ? tool.metadata.xuanwu_runtime : {};
  const profiles = Array.isArray(metadata.profiles)
    ? metadata.profiles.filter((value): value is PiRuntimeToolProfile => (
      typeof value === "string" && (PI_RUNTIME_TOOL_PROFILES as readonly string[]).includes(value)
    ))
    : [];
  return {
    aliases: stringList(metadata.aliases),
    family: cleanString(metadata.family) || "uncategorized",
    profiles: [...new Set(profiles)],
    risk_level: riskLevel(metadata.risk_level, tool.permission)
  };
}

export type ToolResult = {
  invocation_id: string;
  status: ToolResultStatus;
  output?: unknown;
  error?: ToolResultError;
  started_at?: string;
  ended_at?: string;
  duration_ms?: number;
  audit?: ToolAuditMetadata;
  metadata?: ToolEnvelopeMetadata;
};

export type ToolResultError = {
  code?: string;
  message: string;
  details?: unknown;
};

export function isToolProviderKind(value: unknown): value is ToolProviderKind {
  return typeof value === "string" && (TOOL_PROVIDER_KINDS as readonly string[]).includes(value);
}

export function isToolPermission(value: unknown): value is ToolPermission {
  return typeof value === "string" && (TOOL_PERMISSIONS as readonly string[]).includes(value);
}

export function assistantToolKey(tool: Pick<AssistantTool, "provider_id" | "name">): string {
  return `${tool.provider_id}:${tool.name}`;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(cleanString).filter(Boolean))];
}

function riskLevel(value: unknown, permission: ToolPermission): PiRuntimeToolPolicy["risk_level"] {
  if (value === "low" || value === "medium" || value === "high") return value;
  if (permission === "read") return "low";
  if (permission === "dangerous") return "high";
  return "medium";
}
