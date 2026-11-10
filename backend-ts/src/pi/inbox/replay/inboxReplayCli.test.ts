import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SourceEventLine } from "../sourceEvent.ts";
import type { SegmentLabel } from "./labelSheet.ts";
import type { ReplayMetrics } from "./replayMetrics.ts";

/** scripts/inbox-replay.ts run / baseline / report end to end, on constructed data only. */
const BACKEND = resolve(import.meta.dir, "../../../..");
const SCRIPT = join(BACKEND, "scripts/inbox-replay.ts");
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const at = (sec: number) => new Date(Date.parse("2026-10-30T09:00:00.000Z") + sec * 1000).toISOString();
function event(id: string, sec: number, chat: string, sender: string, text: string): SourceEventLine {
  return {
    type: "event", id, occurred_at: at(sec), chat: { key: chat, type: "direct", label: chat }, thread_key: "",
    sender: { key: sender, name: sender }, is_self: sender === "u-self", text, truncated: false,
    reply_target: { conversation_id: chat }, hints: {}, url: null
  };
}

const EVENTS = [
  event("m1", 0, "chat-a", "u-alice", "明天能开会吗？"),
  event("m2", 45, "chat-a", "u-alice", "下午也可以吗？"),
  event("m3", 80, "chat-a", "u-self", "可以"),
  event("m4", 900, "chat-b", "u-bob", "收到")
];
const LABELS: SegmentLabel[] = [
  { segment_id: "a-1", conclusion: "reply_draft", event_ids: ["m1", "m2"], project: "", note: "" },
  { segment_id: "b-1", conclusion: "ignore", event_ids: ["m4"], project: "", note: "chitchat" }
];

function jsonl(rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "xuanwu-replay-cli-"));
  roots.push(root);
  const dir = join(root, "data");
  mkdirSync(dir);
  writeFileSync(join(dir, "events.jsonl"), jsonl(EVENTS));
  writeFileSync(join(dir, "labels.jsonl"), jsonl(LABELS));
  const tables = join(root, "export", "zhuque-tables");
  mkdirSync(tables, { recursive: true });
  writeFileSync(join(tables, "source_events.jsonl"), jsonl(EVENTS.map((item, index) => ({ id: index + 1, external_id: item.id, batch_id: 1 }))));
  writeFileSync(join(tables, "tasks.jsonl"), jsonl([
    { id: 1, kind: "reply", assignee: "me", status: "draft", event_ids: "[1]", batch_id: 1, created_at: at(120) },
    { id: 2, kind: "reply", assignee: "me", status: "draft", event_ids: "[2]", batch_id: 1, created_at: at(121) }
  ]));
  writeFileSync(join(tables, "actions.jsonl"), "");
  return { root, dir, out: join(root, "out"), exportDir: join(root, "export") };
}

function cli(...args: string[]) {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], { cwd: BACKEND, stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test("run (fake model, two quiet windows) + baseline + report produce the 10.3 metrics", () => {
  const { dir, out, exportDir } = fixture();
  const run = cli("run", "--dir", dir, "--out", out, "--quiet-sec", "30,60", "--max-wait-sec", "600");
  expect(run.stderr).toBe("");
  expect(run.code).toBe(0);
  expect(run.stdout).toContain("xuanwu-q30-w600: decisions");
  expect(existsSync(join(out, "runs", "xuanwu-q60-w600", "state"))).toBe(true);
  expect(cli("baseline", "--dir", dir, "--export", exportDir, "--out", out).code).toBe(0);

  const report = cli("report", "--dir", dir, "--out", out);
  expect(report.code).toBe(0);
  expect(report.stdout).toContain("| 指标 | 门禁 | zhuque | xuanwu q30 w600 | xuanwu q60 w600 |");
  const metrics = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as ReplayMetrics[];
  const byVariant = new Map(metrics.map((item) => [item.variant, item]));
  // q30: m1 is triaged alone before m2 arrives → two reply drafts for one segment.
  expect(byVariant.get("xuanwu q30 w600")).toMatchObject({ duplicates: 1, self_errors: 0, coverage: { rate: 1 } });
  expect(byVariant.get("xuanwu q60 w600")).toMatchObject({ duplicates: 0, accuracy: { correct: 2, total: 2 } });
  expect(byVariant.get("zhuque")).toMatchObject({ duplicates: 1, project_checked: 0, usage: null });
  expect(readFileSync(join(out, "report.md"), "utf8")).toContain("混淆矩阵");

  // A rerun of the same variant needs --replace.
  expect(cli("run", "--dir", dir, "--out", out, "--quiet-sec", "60").code).toBe(2);
  expect(cli("run", "--dir", dir, "--out", out, "--quiet-sec", "60", "--replace").code).toBe(0);
});

test("refuses an output directory inside the repository and writes nothing there", () => {
  const { dir } = fixture();
  const inside = join(BACKEND, `.replay-guard-${process.pid}`);
  for (const command of ["run", "report"]) {
    const result = cli(command, "--dir", dir, "--out", inside);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("refusing to write private replay data inside the repository");
  }
  expect(existsSync(inside)).toBe(false);
});

test("run --with-corrections 可与默认回放并存", () => {
  const { dir, out } = fixture();
  for (const extra of [[], ["--with-corrections"]]) {
    expect(cli("run", "--dir", dir, "--out", out, ...extra).code).toBe(0);
  }
  const runs = join(out, "runs");
  expect(existsSync(join(runs, "xuanwu-q120-w600", "predictions.json"))).toBe(true);
  const corrected = JSON.parse(readFileSync(join(runs, "xuanwu-q120-w600-corrections", "predictions.json"), "utf8"));
  expect(corrected.params.with_corrections).toBe(true);
});
