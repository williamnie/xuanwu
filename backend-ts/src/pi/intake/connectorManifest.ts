// 按 manifest_version 分派的 connector manifest 解析入口（TD-2 4.1）。v0 行为不变。
import {
  jsonError, validateCliConnectorManifest,
  type CliConnectorManifest, type CliManifestValidationIssue
} from "./cliConnectorManifest.ts";
import { MANIFEST_VERSION_V1, validateConnectorManifestV1, type ConnectorManifestV1 } from "./connectorManifestV1.ts";
import { isRecord } from "../../util/values.ts";

export type ConnectorManifest = CliConnectorManifest | ConnectorManifestV1;
export type ConnectorManifestParseResult =
  { ok: true; manifest: ConnectorManifest } | { ok: false; issues: CliManifestValidationIssue[] };

export const MANIFEST_VERSION_V0 = "pi-cli-connector.v0";

export function parseConnectorManifest(value: unknown): ConnectorManifestParseResult {
  const issues = validateConnectorManifest(value);
  return issues.length === 0 ? { ok: true, manifest: value as ConnectorManifest } : { ok: false, issues };
}

export function parseConnectorManifestJson(text: string): ConnectorManifestParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, issues: [{ path: "$", message: jsonError(error) }] };
  }
  return parseConnectorManifest(parsed);
}

export function validateConnectorManifest(value: unknown): CliManifestValidationIssue[] {
  if (!isRecord(value)) return [{ path: "manifest", message: "must be an object" }];
  if (value.manifest_version === MANIFEST_VERSION_V0) return validateCliConnectorManifest(value);
  if (value.manifest_version === MANIFEST_VERSION_V1) return validateConnectorManifestV1(value);
  return [{ path: "manifest_version", message: `must be ${MANIFEST_VERSION_V0} or ${MANIFEST_VERSION_V1}` }];
}

export function isConnectorManifestV1(manifest: ConnectorManifest): manifest is ConnectorManifestV1 {
  return manifest.manifest_version === MANIFEST_VERSION_V1;
}
