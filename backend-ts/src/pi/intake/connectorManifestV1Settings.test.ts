import { describe, expect, test } from "bun:test";
import { issuesAfter, pathsAfter } from "./connectorManifestV1TestFixtures.ts";

const issue = (path: string, message: string) => ({ path, message });
const withSetting = (setting: Record<string, unknown>) => issuesAfter((m) => { m.settings = [setting]; });

describe("connector manifest v1: settings", () => {
  test("settings must be an array of objects", () => {
    expect(pathsAfter((m) => { m.settings = {}; })).toEqual(["settings"]);
    expect(pathsAfter((m) => { m.settings = [1]; })).toEqual(["settings[0]"]);
  });

  test("key must be an env-style, unique, non-reserved name", () => {
    expect(withSetting({ key: "lower", label: "x", type: "text" })).toEqual([issue("settings[0].key", "must be an uppercase environment variable name")]);
    for (const key of ["PATH", "HOME", "LANG", "TZ", "XUANWU_CURSOR", "XUANWU_SOURCE"]) {
      expect(withSetting({ key, label: "x", type: "text" })).toEqual([issue("settings[0].key", "must not use a host-reserved name")]);
    }
    expect(issuesAfter((m) => { m.settings = [{ key: "A", label: "a", type: "text" }, { key: "A", label: "b", type: "text" }]; }))
      .toEqual([issue("settings[1].key", "must be unique")]);
    expect(issuesAfter((m) => { m.env = [{ name: "A" }]; m.settings = [{ key: "A", label: "a", type: "text" }]; }))
      .toEqual([issue("settings[0].key", "must not duplicate an env[] name")]);
  });

  test("label is required; description and required are typed", () => {
    expect(withSetting({ key: "A", label: "a", type: "text", description: "d", required: true })).toEqual([]);
    expect(withSetting({ key: "A", type: "text", description: 1, required: "yes" })).toEqual([
      issue("settings[0].label", "must be a non-empty string"),
      issue("settings[0].description", "must be a string"),
      issue("settings[0].required", "must be a boolean")
    ]);
  });

  test("type must be one of the six supported kinds", () => {
    for (const type of ["text", "list", "select", "multi", "bool", "secret"]) {
      const options = type === "select" || type === "multi" ? ["a"] : undefined;
      expect(withSetting({ key: "A", label: "a", type, options })).toEqual([]);
    }
    expect(withSetting({ key: "A", label: "a", type: "number" }))
      .toEqual([issue("settings[0].type", "must be text, list, select, multi, bool, or secret")]);
  });

  test("select and multi require non-empty unique options; others forbid options", () => {
    expect(withSetting({ key: "A", label: "a", type: "select" }))
      .toEqual([issue("settings[0].options", "must be a non-empty array of non-empty strings")]);
    expect(withSetting({ key: "A", label: "a", type: "multi", options: ["x", ""] }))
      .toEqual([issue("settings[0].options", "must be a non-empty array of non-empty strings")]);
    expect(withSetting({ key: "A", label: "a", type: "multi", options: ["x", "x"] }))
      .toEqual([issue("settings[0].options", "must not contain duplicates")]);
    expect(withSetting({ key: "A", label: "a", type: "text", options: ["x"] }))
      .toEqual([issue("settings[0].options", "only allowed for select or multi")]);
  });

  test("secret settings must not have a default value", () => {
    expect(withSetting({ key: "A_TOKEN", label: "t", type: "secret" })).toEqual([]);
    for (const value of ["s3cr3t", "", null]) {
      expect(withSetting({ key: "A_TOKEN", label: "t", type: "secret", default: value }))
        .toEqual([issue("settings[0].default", "secret settings must not have a default value")]);
    }
  });

  test("default values must match the setting type", () => {
    expect(withSetting({ key: "A", label: "a", type: "text", default: "x" })).toEqual([]);
    expect(withSetting({ key: "A", label: "a", type: "text", default: 1 })).toEqual([issue("settings[0].default", "must be a string")]);
    expect(withSetting({ key: "A", label: "a", type: "bool", default: true })).toEqual([]);
    expect(withSetting({ key: "A", label: "a", type: "bool", default: "true" })).toEqual([issue("settings[0].default", "must be a boolean")]);
    expect(withSetting({ key: "A", label: "a", type: "list", default: ["x"] })).toEqual([]);
    expect(withSetting({ key: "A", label: "a", type: "list", default: "x" })).toEqual([issue("settings[0].default", "must be a string array")]);
    expect(withSetting({ key: "A", label: "a", type: "select", options: ["x", "y"], default: "y" })).toEqual([]);
    expect(withSetting({ key: "A", label: "a", type: "select", options: ["x"], default: "z" })).toEqual([issue("settings[0].default", "must be one of options")]);
    expect(withSetting({ key: "A", label: "a", type: "select", options: ["x"], default: ["x"] })).toEqual([issue("settings[0].default", "must be a string")]);
    expect(withSetting({ key: "A", label: "a", type: "multi", options: ["x", "y"], default: ["y"] })).toEqual([]);
    expect(withSetting({ key: "A", label: "a", type: "multi", options: ["x"], default: ["z"] }))
      .toEqual([issue("settings[0].default", "must only contain values from options")]);
    expect(withSetting({ key: "A", label: "a", type: "multi", options: ["x"], default: [1] }))
      .toEqual([issue("settings[0].default", "must be a string array")]);
  });

  test("role only accepts self_id on text or list settings", () => {
    expect(withSetting({ key: "A", label: "a", type: "text", role: "self_id" })).toEqual([]);
    expect(withSetting({ key: "A", label: "a", type: "list", role: "self_id" })).toEqual([]);
    expect(withSetting({ key: "A", label: "a", type: "text", role: "owner" })).toEqual([issue("settings[0].role", "must be self_id")]);
    for (const [type, extra] of [["secret", {}], ["bool", {}], ["select", { options: ["x"] }], ["multi", { options: ["x"] }]] as const) {
      expect(withSetting({ key: "A", label: "a", type, role: "self_id", ...extra }))
        .toEqual([issue("settings[0].role", "self_id requires type text or list")]);
    }
  });
});
