import { expect, test } from "bun:test";
import { runtimeMemoryRows } from "./core.ts";

const runtime = {
  idle_ttl_ms: 15_000,
  owners: [],
  process: {
    command: ["codex", "app-server"], contract: "codex-process-ownership.v1", observed_at: "2026-12-09T04:00:05.848Z",
    processes: [
      { command: "codex app-server", pgid: 95929, pid: 95929, ppid: process.pid, rss_bytes: 480_477_184 },
      { command: "codex mcp", pgid: 95929, pid: 96721, ppid: 95929, rss_bytes: 24_051_712 }
    ],
    root_pgid: 95929, root_pid: 95929, runner_pid: process.pid, started_at: "2026-12-09T04:00:05.848Z"
  }
} as unknown as Parameters<typeof runtimeMemoryRows>[1];

const agentic = { in_flight: 0, last_activity_at: "", worker_pid: 92761, worker_rss_bytes: 251_674_624, worker_started_at: "2026-12-09T03:55:12Z" };

test("drops cached Codex and agentic rows whose processes have exited", () => {
  const rows = runtimeMemoryRows("2026-12-09T03:54:57Z", runtime, agentic, [], () => null);
  expect(rows.map((row) => row.pid)).toEqual([process.pid]);
});

test("replaces stale cached sizes with the live resident size", () => {
  const live = new Map([[92761, 60_000_000], [95929, 300_000_000]]);
  const rows = runtimeMemoryRows("2026-12-09T03:54:57Z", runtime, agentic, [], (pid) => live.get(pid));
  expect(rows.map((row) => [row.pid, row.rss_bytes])).toEqual([
    [process.pid, rows[0]!.rss_bytes], [92761, 60_000_000], [95929, 300_000_000], [96721, 24_051_712]
  ]);
});
