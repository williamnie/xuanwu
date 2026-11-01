// v1 manifest 测试夹具：全部为构造数据，不含任何真实账号或渠道 ID。
import type { CliManifestValidationIssue } from "./cliConnectorManifest.ts";
import { validateConnectorManifestV1 } from "./connectorManifestV1.ts";

export type ManifestDraft = Record<string, any>;

export function sampleV1Manifest(): ManifestDraft {
  return {
    manifest_version: "pi-cli-connector.v1",
    id: "fixture-chat",
    name: "Fixture Chat",
    kind: "cli",
    version: "0.1.0",
    description: "Constructed source plugin used by unit tests.",
    requires: [{ bin: "fixture-cli", check: { executable: "fixture-cli", args: ["version"] }, install_doc: "https://example.invalid/docs" }],
    setup: { command: { executable: "bun", args: ["install", "--frozen-lockfile"] }, timeout_ms: 60000 },
    auth: {
      type: "custom",
      check: { executable: "fixture-cli", args: ["auth", "status"] },
      login: { executable: "fixture-cli", args: ["auth", "login", "--device"] }
    },
    settings: [
      { key: "FIXTURE_KINDS", label: "Kinds", type: "multi", options: ["direct", "group"], default: ["direct"] },
      { key: "FIXTURE_GROUPS", label: "Groups", type: "list", default: [] },
      { key: "FIXTURE_MODE", label: "Mode", type: "select", options: ["fast", "safe"], default: "safe" },
      { key: "FIXTURE_VERBOSE", label: "Verbose", type: "bool", default: false },
      { key: "FIXTURE_TOKEN", label: "Token", type: "secret", required: true },
      { key: "FIXTURE_SELF_ID", label: "Self ID", type: "text", required: true, role: "self_id" }
    ],
    source: {
      mode: "stream",
      command: { executable: "bun", args: ["run.ts"] },
      stop_grace_ms: 20000,
      default_tier: { direct: "triage", group: "context_only" },
      history: { command: { executable: "bun", args: ["history.ts"] }, timeout_ms: 30000 },
      send: { command: { executable: "bun", args: ["send.ts"] }, timeout_ms: 30000, idempotent: true },
      catch_up: "history"
    }
  };
}

export function sampleV1PollSource(): ManifestDraft {
  return { mode: "poll", command: { executable: "bun", args: ["poll.ts"] }, interval_ms: 60000, timeout_ms: 20000 };
}

export function issuesAfter(mutate: (manifest: ManifestDraft) => void): CliManifestValidationIssue[] {
  const manifest = sampleV1Manifest();
  mutate(manifest);
  return validateConnectorManifestV1(manifest);
}

export function pathsAfter(mutate: (manifest: ManifestDraft) => void): string[] {
  return issuesAfter(mutate).map((issue) => issue.path);
}
