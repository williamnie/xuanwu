import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCodexRolloutTerminalStatus } from "./rolloutTerminalStatus.ts";

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function writeRollout(threadID: string, lines: unknown[], ageMs = 10_000): { codexHome: string; now: Date } {
  const codexHome = mkdtempSync(join(tmpdir(), "codex-rollout-term-"));
  tempDirs.push(codexHome);
  // threadID 是 UUIDv7，按 2026-12-10 的时间戳路径落盘
  const dir = join(codexHome, "sessions", "2026", "12", "10");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-2026-12-10T10-52-05-${threadID}.jsonl`);
  writeFileSync(file, lines.map((item) => JSON.stringify(item)).join("\n") + "\n", "utf8");
  const now = new Date("2026-12-10T03:11:34.000Z");
  const mtime = new Date(now.getTime() - ageMs);
  utimesSync(file, mtime, mtime);
  return { codexHome, now };
}

describe("readCodexRolloutTerminalStatus", () => {
  // UUIDv7 对应 2026-12-10T02:52:05Z
  const threadID = "01a25ddd-7b51-7210-af0c-e4b5f5712133";

  test("识别已静默的 turn_aborted 为 interrupted", () => {
    const { codexHome, now } = writeRollout(threadID, [
      { type: "event_msg", payload: { type: "turn_started" } },
      { type: "event_msg", payload: { type: "turn_aborted", reason: "interrupted" } }
    ]);
    expect(readCodexRolloutTerminalStatus(threadID, { codexHome, now })).toBe("interrupted");
  });

  test("识别 task_complete / turn_complete 为 completed，新 turn_started 覆盖旧终态", () => {
    const done = writeRollout(threadID, [
      { type: "event_msg", payload: { type: "turn_started" } },
      { type: "event_msg", payload: { type: "task_complete" } }
    ]);
    expect(readCodexRolloutTerminalStatus(threadID, done)).toBe("completed");

    const resumed = writeRollout(threadID, [
      { type: "event_msg", payload: { type: "turn_aborted", reason: "interrupted" } },
      { type: "event_msg", payload: { type: "turn_started" } }
    ]);
    expect(readCodexRolloutTerminalStatus(threadID, resumed)).toBeNull();
  });

  test("刚写入未满静默窗口的文件不误判为已终止", () => {
    const recent = writeRollout(threadID, [
      { type: "event_msg", payload: { type: "turn_aborted", reason: "interrupted" } }
    ], 500);
    expect(readCodexRolloutTerminalStatus(threadID, recent)).toBeNull();
  });
});
