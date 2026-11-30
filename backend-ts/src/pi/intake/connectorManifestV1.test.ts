import { describe, expect, test } from "bun:test";
import { validateConnectorManifestV1 } from "./connectorManifestV1.ts";
import { issuesAfter, pathsAfter, sampleV1Manifest } from "./connectorManifestV1TestFixtures.ts";

const issue = (path: string, message: string) => ({ path, message });

describe("connector manifest v1: top level", () => {
  test("accepts the full constructed manifest", () => {
    expect(validateConnectorManifestV1(sampleV1Manifest())).toEqual([]);
  });

  test("commands are optional when source is present", () => {
    expect(issuesAfter((m) => { delete m.commands; })).toEqual([]);
  });

  test("accepts commands without source, reusing v0 command validation", () => {
    expect(issuesAfter((m) => {
      delete m.source;
      m.commands = [{
        name: "lookup", description: "Lookup", permission: "read",
        command: { executable: "fixture-cli", args: ["lookup", "{{input.query}}"] },
        input_schema: { type: "object", properties: { query: { type: "string" } } },
        output_schema: { type: "object" }, stdout: { mode: "json" }, exit_codes: { success: [0] }
      }];
    })).toEqual([]);
  });

  test("rejects a manifest with neither source nor commands", () => {
    expect(issuesAfter((m) => { delete m.source; })).toEqual([issue("manifest", "must declare source or commands")]);
  });

  test("v1 commands still go through v0 checks", () => {
    expect(issuesAfter((m) => { m.commands = []; })).toEqual([issue("commands", "must be a non-empty array")]);
    expect(pathsAfter((m) => {
      m.commands = [{ name: "x", description: "x", permission: "read", command: { executable: "sh -c" },
        input_schema: {}, output_schema: {}, stdout: { mode: "json" }, exit_codes: { success: [0] } }];
    })).toEqual(["commands[0].command.executable"]);
  });

  test("validates id, name, kind, version and manifest_version", () => {
    expect(issuesAfter((m) => {
      m.id = "Bad Id"; m.name = ""; m.kind = "native"; m.version = ""; m.manifest_version = "pi-cli-connector.v2";
    })).toEqual([
      issue("manifest_version", "must be pi-cli-connector.v1"),
      issue("id", "must use lowercase letters, digits, dot, underscore, or dash"),
      issue("name", "must be a non-empty string"),
      issue("kind", "must be cli"),
      issue("version", "must be a non-empty string")
    ]);
    expect(issuesAfter((m) => { delete m.version; })).toEqual([]);
  });

  test("health is optional in v1 but validated when present", () => {
    expect(issuesAfter((m) => { delete m.health; })).toEqual([]);
    expect(pathsAfter((m) => { m.health = { command: { executable: "fixture-cli" }, stdout: { mode: "text" }, exit_codes: { success: [0] } }; }))
      .toEqual(["health.stdout.mode"]);
  });

  test("rejects non-object manifests", () => {
    expect(validateConnectorManifestV1([])).toEqual([issue("manifest", "must be an object")]);
  });
});

describe("connector manifest v1: auth", () => {
  test("auth.check and auth.login accept safe command templates", () => {
    expect(issuesAfter((m) => { delete m.auth.login; })).toEqual([]);
  });

  test("auth.check and auth.login reject shell syntax and input templates", () => {
    expect(issuesAfter((m) => {
      m.auth.check = { executable: "fixture-cli;rm", args: [] };
      m.auth.login = { executable: "fixture-cli", args: ["{{input.user}}"] };
    })).toEqual([
      issue("auth.check.executable", "must be a safe executable name or path without shell syntax"),
      issue("auth.login.args[0]", "template references unknown input field: user")
    ]);
  });

  test("keeps v0 auth.type validation", () => {
    expect(pathsAfter((m) => { m.auth.type = "magic"; })).toEqual(["auth.type"]);
  });
});

describe("connector manifest v1: requires", () => {
  test("bin is required and must be a safe executable", () => {
    expect(issuesAfter((m) => { m.requires = [{ bin: "fixture-cli" }]; })).toEqual([]);
    expect(pathsAfter((m) => { m.requires = [{}, { bin: "a b" }, "x"]; })).toEqual(["requires[0].bin", "requires[1].bin", "requires[2]"]);
  });

  test("check is a safe template and install_doc a string", () => {
    expect(pathsAfter((m) => {
      m.requires = [{ bin: "fixture-cli", check: { executable: "$(x)" }, install_doc: 3 }];
    })).toEqual(["requires[0].check.executable", "requires[0].install_doc"]);
    expect(pathsAfter((m) => { m.requires = {}; })).toEqual(["requires"]);
  });

  test("update names an npm package, an optional brew formula and a safe self command", () => {
    expect(issuesAfter((m) => {
      m.requires = [{ bin: "fixture-cli", update: { npm: "@scope/fixture-cli", brew: "owner/tap/fixture-cli", self: { executable: "fixture-cli", args: ["upgrade", "-y"] } } }];
    })).toEqual([]);
    expect(pathsAfter((m) => {
      m.requires = [
        { bin: "a", update: "x" },
        { bin: "b", update: { npm: "Bad Name" } },
        { bin: "c", update: { npm: "ok", brew: "rm -rf", self: { executable: "$(x)" } } }
      ];
    })).toEqual(["requires[0].update", "requires[1].update.npm", "requires[2].update.brew", "requires[2].update.self.executable"]);
  });
});

describe("connector manifest v1: setup", () => {
  test("setup may be null or omitted", () => {
    expect(issuesAfter((m) => { m.setup = null; })).toEqual([]);
    expect(issuesAfter((m) => { delete m.setup; })).toEqual([]);
  });

  test("setup needs a safe command and a positive timeout", () => {
    expect(pathsAfter((m) => { m.setup = { command: { executable: "bun|sh" }, timeout_ms: 0 }; }))
      .toEqual(["setup.command.executable", "setup.timeout_ms"]);
    expect(pathsAfter((m) => { m.setup = "bun install"; })).toEqual(["setup"]);
  });

  test("setup timeout respects timeout.max_ms", () => {
    expect(issuesAfter((m) => { m.timeout = { max_ms: 1000 }; m.setup.timeout_ms = 2000; m.source.history.timeout_ms = 500; m.source.send.timeout_ms = 500; }))
      .toEqual([issue("setup.timeout_ms", "must not exceed timeout.max_ms")]);
  });
});
