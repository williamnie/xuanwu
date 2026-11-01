import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseCliConnectorManifestJson, validateCliConnectorManifest } from "./cliConnectorManifest.ts";
import {
  isConnectorManifestV1, parseConnectorManifest, parseConnectorManifestJson, validateConnectorManifest
} from "./connectorManifest.ts";
import { sampleV1Manifest } from "./connectorManifestV1TestFixtures.ts";

const V0_FIXTURE = join(import.meta.dir, "../../../../docs/fixtures/pi-cli-connector-manifest-v0.fixture.json");

describe("parseConnectorManifest dispatch", () => {
  test("v0 manifests parse exactly as the v0 parser does", async () => {
    const text = await Bun.file(V0_FIXTURE).text();
    const result = parseConnectorManifestJson(text);
    expect(result).toEqual(parseCliConnectorManifestJson(text));
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(isConnectorManifestV1(result.manifest)).toBe(false);
  });

  test("v0 rules stay strict: commands and health are still required", async () => {
    const v0 = JSON.parse(await Bun.file(V0_FIXTURE).text());
    delete v0.commands;
    delete v0.health;
    v0.source = sampleV1Manifest().source;
    expect(validateConnectorManifest(v0)).toEqual(validateCliConnectorManifest(v0));
    expect(validateConnectorManifest(v0).map((issue) => issue.path)).toEqual(["health", "commands"]);
  });

  test("v1 manifests dispatch to the v1 validator", () => {
    const result = parseConnectorManifest(sampleV1Manifest());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(isConnectorManifestV1(result.manifest)).toBe(true);
    expect(parseConnectorManifestJson(JSON.stringify(sampleV1Manifest())).ok).toBe(true);
  });

  test("v1 validation failures are reported", () => {
    const manifest = sampleV1Manifest();
    manifest.settings[4].default = "leaked";
    expect(parseConnectorManifest(manifest)).toEqual({
      ok: false,
      issues: [{ path: "settings[4].default", message: "secret settings must not have a default value" }]
    });
  });

  test("unknown or missing manifest_version is rejected", () => {
    const expected = [{ path: "manifest_version", message: "must be pi-cli-connector.v0 or pi-cli-connector.v1" }];
    expect(validateConnectorManifest({ ...sampleV1Manifest(), manifest_version: "pi-cli-connector.v9" })).toEqual(expected);
    const { manifest_version: _ignored, ...rest } = sampleV1Manifest();
    expect(validateConnectorManifest(rest)).toEqual(expected);
  });

  test("non-object input and malformed JSON fail with a root issue", () => {
    expect(validateConnectorManifest(null)).toEqual([{ path: "manifest", message: "must be an object" }]);
    const result = parseConnectorManifestJson("{ nope");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected parse failure");
    expect(result.issues[0]?.path).toBe("$");
  });
});
