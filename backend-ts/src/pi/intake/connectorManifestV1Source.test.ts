import { describe, expect, test } from "bun:test";
import { resolveSourceRuntime, type ConnectorSourceSpec } from "./connectorManifestV1Source.ts";
import { issuesAfter, pathsAfter, sampleV1PollSource } from "./connectorManifestV1TestFixtures.ts";

const issue = (path: string, message: string) => ({ path, message });

describe("connector manifest v1: source", () => {
  test("source must be an object with a safe command", () => {
    expect(pathsAfter((m) => { m.source = "run"; })).toEqual(["source"]);
    expect(pathsAfter((m) => { delete m.source.command; })).toEqual(["source.command"]);
    expect(issuesAfter((m) => { m.source.command = { executable: "bun", args: ["{{input.cursor}}"] }; }))
      .toEqual([issue("source.command.args[0]", "template references unknown input field: cursor")]);
    expect(pathsAfter((m) => { m.source.command = { executable: "bun && rm" }; })).toEqual(["source.command.executable"]);
  });

  test("mode must be stream or poll", () => {
    expect(issuesAfter((m) => { m.source = sampleV1PollSource(); })).toEqual([]);
    expect(issuesAfter((m) => { m.source.mode = "push"; })).toEqual([issue("source.mode", "must be stream or poll")]);
  });

  test("poll interval_ms is limited to 10s..1d", () => {
    for (const interval_ms of [10_000, 86_400_000, undefined]) {
      expect(issuesAfter((m) => { m.source = { ...sampleV1PollSource(), interval_ms }; })).toEqual([]);
    }
    for (const interval_ms of [9_999, 86_400_001, 1.5, "60000"]) {
      expect(issuesAfter((m) => { m.source = { ...sampleV1PollSource(), interval_ms }; }))
        .toEqual([issue("source.interval_ms", "must be an integer between 10000 and 86400000")]);
    }
  });

  test("poll timeout_ms is a positive integer bounded by timeout.max_ms", () => {
    expect(pathsAfter((m) => { m.source = { ...sampleV1PollSource(), timeout_ms: -1 }; })).toEqual(["source.timeout_ms"]);
    expect(issuesAfter((m) => {
      m.timeout = { max_ms: 30_000 }; m.setup = null;
      m.source = { ...sampleV1PollSource(), timeout_ms: 40_000 };
    })).toEqual([issue("source.timeout_ms", "must not exceed timeout.max_ms")]);
  });

  test("stream stop_grace_ms is limited to 1s..120s", () => {
    for (const stop_grace_ms of [1_000, 120_000, undefined]) {
      expect(issuesAfter((m) => { m.source.stop_grace_ms = stop_grace_ms; })).toEqual([]);
    }
    for (const stop_grace_ms of [999, 120_001, 0]) {
      expect(issuesAfter((m) => { m.source.stop_grace_ms = stop_grace_ms; }))
        .toEqual([issue("source.stop_grace_ms", "must be an integer between 1000 and 120000")]);
    }
  });

  test("mode-specific fields are rejected in the other mode", () => {
    expect(issuesAfter((m) => { m.source.interval_ms = 60_000; m.source.timeout_ms = 1_000; })).toEqual([
      issue("source.interval_ms", "not allowed when mode is stream"),
      issue("source.timeout_ms", "not allowed when mode is stream")
    ]);
    expect(issuesAfter((m) => { m.source = { ...sampleV1PollSource(), stop_grace_ms: 5_000 }; }))
      .toEqual([issue("source.stop_grace_ms", "not allowed when mode is poll")]);
  });

  test("default_tier maps chat types to tiers", () => {
    expect(issuesAfter((m) => {
      m.source.default_tier = { direct: "triage", group: "excluded", email_thread: "context_only", other: "context_only" };
    })).toEqual([]);
    expect(issuesAfter((m) => { delete m.source.default_tier; })).toEqual([]);
    expect(issuesAfter((m) => { m.source.default_tier = { channel: "triage", group: "loud" }; })).toEqual([
      issue("source.default_tier.channel", "chat type must be direct, group, email_thread, or other"),
      issue("source.default_tier.group", "must be triage, context_only, or excluded")
    ]);
    expect(pathsAfter((m) => { m.source.default_tier = ["triage"]; })).toEqual(["source.default_tier"]);
  });

  test("history is optional and needs a safe command", () => {
    expect(issuesAfter((m) => { delete m.source.history; m.source.catch_up = "none"; })).toEqual([]);
    expect(pathsAfter((m) => { m.source.history = { command: { executable: "a;b" }, timeout_ms: "1" }; }))
      .toEqual(["source.history.command.executable", "source.history.timeout_ms"]);
    expect(pathsAfter((m) => { m.source.history = true; })).toEqual(["source.history"]);
  });

  test("send is optional, needs a safe command, and idempotent is boolean", () => {
    expect(issuesAfter((m) => { delete m.source.send; })).toEqual([]);
    expect(issuesAfter((m) => { m.source.send.idempotent = false; })).toEqual([]);
    expect(issuesAfter((m) => { delete m.source.send.idempotent; })).toEqual([]);
    expect(pathsAfter((m) => { m.source.send = { command: { executable: "bun", args: ["{{input.text}}"] }, idempotent: "yes" }; }))
      .toEqual(["source.send.command.args[0]", "source.send.idempotent"]);
  });

  test("catch_up is none, history or cursor; history needs source.history", () => {
    for (const catch_up of ["none", "history", "cursor", undefined]) {
      expect(issuesAfter((m) => { m.source.catch_up = catch_up; })).toEqual([]);
    }
    expect(issuesAfter((m) => { m.source.catch_up = "replay"; })).toEqual([issue("source.catch_up", "must be none, history, or cursor")]);
    expect(issuesAfter((m) => { delete m.source.history; })).toEqual([issue("source.catch_up", "history requires source.history")]);
  });
});

describe("resolveSourceRuntime", () => {
  const command = { executable: "bun" };

  test("fills documented defaults", () => {
    expect(resolveSourceRuntime({ mode: "poll", command })).toEqual({ mode: "poll", interval_ms: 300_000, catch_up: "none" });
    expect(resolveSourceRuntime({ mode: "stream", command })).toEqual({ mode: "stream", stop_grace_ms: 15_000, catch_up: "none" });
  });

  test("keeps declared values", () => {
    const poll: ConnectorSourceSpec = { mode: "poll", command, interval_ms: 60_000, timeout_ms: 5_000, catch_up: "cursor" };
    expect(resolveSourceRuntime(poll)).toEqual({ mode: "poll", interval_ms: 60_000, timeout_ms: 5_000, catch_up: "cursor" });
    expect(resolveSourceRuntime({ mode: "stream", command, stop_grace_ms: 20_000, catch_up: "history" }))
      .toEqual({ mode: "stream", stop_grace_ms: 20_000, catch_up: "history" });
  });
});
