#!/usr/bin/env bun
/**
 * Inbox replay tooling (ADR-XW-0098 TD-1 §10).
 *
 *   bun scripts/inbox-replay.ts convert --input <zhuque dingtalk jsonl> --self-id <id> [--self-name <name>] --out <dir>
 *   bun scripts/inbox-replay.ts sheet   --dir <dir>          # (re)write labels.md, keeping filled labels
 *   bun scripts/inbox-replay.ts collect --dir <dir>          # parse labels.md → labels.jsonl + summary
 *
 *   bun scripts/inbox-replay.ts run --dir <dir> --out <out> [--model fake|pi] [--state-dir <xuanwu state dir>]
 *       [--quiet-sec 120] [--max-wait-sec 600] [--sweep] [--group-tier triage|context_only]
 *       [--self-id <id>] [--self-name <name>] [--time-zone Asia/Shanghai] [--with-corrections] [--replace]
 *     Replays events.jsonl through inboxIngest + scheduler + triage under a virtual clock, one fresh
 *     database per (quiet_sec, max_wait_sec); writes <out>/runs/<variant>/predictions.json.
 *     --sweep runs quiet_sec ∈ {30,60,120,300} × max_wait_sec ∈ {300,600} (§10.3); both flags also take lists.
 *     --model pi uses the PI triage model, projects and triage rules of --state-dir (opened read-only).
 *   bun scripts/inbox-replay.ts baseline --dir <dir> --export <zhuque export dir> --out <out>
 *     Zhuque baseline (a) from its exported tasks / actions → <out>/runs/zhuque/predictions.json.
 *   bun scripts/inbox-replay.ts report --dir <dir> --out <out>
 *     Scores every <out>/runs/*\/predictions.json against labels.jsonl → <out>/report.md + report.json.
 *
 * All outputs contain private messages: keep <dir> and <out> outside the repository.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildRunnerPaths } from "../src/config/paths.ts";
import { openDatabase } from "../src/db/database.ts";
import { listProjects } from "../src/db/repositories/projects.ts";
import type { InboxTier } from "../src/db/repositories/inbox/inboxTypes.ts";
import { createPiTriageModel } from "../src/pi/inbox/triageModel.ts";
import { readTriageRules } from "../src/pi/inbox/triageRules.ts";
import type { TriageModel } from "../src/pi/inbox/triageRunner.ts";
import { assertOutsideRepository, ReplayOutputInsideRepositoryError } from "../src/pi/inbox/replay/outputGuard.ts";
import {
  REPLAY_PREDICTIONS_VERSION, renderReplayReport, scoreReplay, type ReplayPredictions, type ReplayProject
} from "../src/pi/inbox/replay/replayMetrics.ts";
import { createFakeTriageModel, replayStateDir, runReplay } from "../src/pi/inbox/replay/replayRun.ts";
import { zhuqueBaselinePredictions, type ZhuqueBaselineInput } from "../src/pi/inbox/replay/zhuqueBaseline.ts";
import { validateSourceEventLine, type SourceEventLine } from "../src/pi/inbox/sourceEvent.ts";
import { convertZhuqueRows, type ZhuqueSourceRow } from "../src/pi/inbox/replay/zhuqueExport.ts";
import { cutReplaySegments } from "../src/pi/inbox/replay/segments.ts";
import { parseLabelSheet, renderLabelSheet, type SegmentLabel } from "../src/pi/inbox/replay/labelSheet.ts";

const EVENTS_FILE = "events.jsonl";
const SHEET_FILE = "labels.md";
const LABELS_FILE = "labels.jsonl";
const PREDICTIONS_FILE = "predictions.json";
const PROJECTS_FILE = "projects.json";
const SWEEP_QUIET_SEC = [30, 60, 120, 300];
const SWEEP_MAX_WAIT_SEC = [300, 600];
const REPO_ROOT = resolve(import.meta.dir, "../..");

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const args = parseArgs(rest, new Set(["sweep", "replace", "with-corrections"]));
  if (command === "convert") return convert(args);
  if (command === "sheet") return sheet(args);
  if (command === "collect") return collect(args);
  if (command === "run") return run(args);
  if (command === "baseline") return baseline(args);
  if (command === "report") return report(args);
  fail("usage: inbox-replay.ts convert|sheet|collect|run|baseline|report (see file header)");
}

function convert(args: Map<string, string[]>): void {
  const input = required(args, "input");
  const out = outputDir(required(args, "out"));
  const rows = readJsonl(input) as ZhuqueSourceRow[];
  const { events, skipped } = convertZhuqueRows(rows, {
    selfIds: args.get("self-id") ?? [],
    selfNames: args.get("self-name") ?? []
  });
  for (const event of events) {
    const check = validateSourceEventLine(event);
    if (!check.ok) fail(`converted event ${event.id} is invalid: ${check.reason}`);
  }
  writeFileSync(join(out, EVENTS_FILE), events.map((event) => JSON.stringify(event)).join("\n") + "\n", { mode: 0o600 });
  const chats = new Set(events.map((event) => event.chat.key));
  const self = events.filter((event) => event.is_self).length;
  console.log(`events: ${events.length} (self ${self}, others ${events.length - self}), chats: ${chats.size}, skipped: ${skipped.length}`);
  for (const item of skipped) console.log(`  skipped ${item.external_id || "(no id)"}: ${item.reason}`);
  console.log(`wrote ${join(out, EVENTS_FILE)}`);
  sheet(new Map([["dir", [out]]]));
}

function sheet(args: Map<string, string[]>): void {
  const dir = outputDir(required(args, "dir"));
  const segments = cutReplaySegments(readEvents(dir));
  const sheetPath = join(dir, SHEET_FILE);
  const existing = new Map<string, SegmentLabel>();
  if (existsSync(sheetPath)) {
    for (const label of parseLabelSheet(readFileSync(sheetPath, "utf8"), segments).labels) existing.set(label.segment_id, label);
  }
  writeFileSync(sheetPath, renderLabelSheet(segments, { existing }), { mode: 0o600 });
  console.log(`segments: ${segments.length}, already labelled: ${existing.size}`);
  console.log(`edit ${sheetPath}, then run: bun scripts/inbox-replay.ts collect --dir ${dir}`);
}

function collect(args: Map<string, string[]>): void {
  const dir = outputDir(required(args, "dir"));
  const segments = cutReplaySegments(readEvents(dir));
  const parsed = parseLabelSheet(readFileSync(join(dir, SHEET_FILE), "utf8"), segments);
  writeFileSync(join(dir, LABELS_FILE), parsed.labels.map((label) => JSON.stringify(label)).join("\n") + "\n", { mode: 0o600 });
  const counts = new Map<string, number>();
  for (const label of parsed.labels) counts.set(label.conclusion, (counts.get(label.conclusion) ?? 0) + 1);
  console.log(`labelled ${parsed.labels.length}/${segments.length}, unlabelled ${parsed.unlabeled.length}, errors ${parsed.errors.length}`);
  for (const [conclusion, count] of [...counts].sort()) console.log(`  ${conclusion}: ${count}`);
  for (const error of parsed.errors) console.log(`  error ${error.segment_id}: ${error.message}`);
  console.log(`wrote ${join(dir, LABELS_FILE)}`);
  if (parsed.errors.length > 0) process.exitCode = 1;
}

async function run(args: Map<string, string[]>): Promise<void> {
  const dir = inputDir(required(args, "dir"));
  const events = readEvents(dir);
  const correctionLabels = args.has("with-corrections") ? readJsonl(join(dir, LABELS_FILE)) as SegmentLabel[] : undefined;
  const out = outputDir(required(args, "out"));
  const modelKind = args.get("model")?.[0] ?? "fake";
  if (modelKind !== "fake" && modelKind !== "pi") fail("--model must be fake or pi");
  const groupTier = args.get("group-tier")?.[0];
  if (groupTier !== undefined && groupTier !== "triage" && groupTier !== "context_only") fail("--group-tier must be triage or context_only");
  const sweep = args.has("sweep");
  const quiet = numberList(args, "quiet-sec", sweep ? SWEEP_QUIET_SEC : [120]);
  const maxWait = numberList(args, "max-wait-sec", sweep ? SWEEP_MAX_WAIT_SEC : [600]);

  let model: TriageModel = createFakeTriageModel();
  let modelLabel = "fake";
  let projects: ReplayProject[] = [];
  let rules = { compiled: "", hash: "" };
  const stateDir = args.get("state-dir")?.[0];
  let live: Awaited<ReturnType<typeof openDatabase>> | undefined;
  if (stateDir) {
    // Read-only: a replay must never migrate or write the live database.
    live = await openDatabase({ readonlyImportPath: buildRunnerPaths({ stateDir: resolve(stateDir) }).dbPath });
    projects = listProjects(live).map((project) => ({ id: project.id, name: project.name }));
    rules = readTriageRules(dirname(live.path));
  }
  if (modelKind === "pi") {
    if (!live) fail("--model pi requires --state-dir (PI model configuration and credentials)");
    model = createPiTriageModel(live);
    modelLabel = "pi";
  }
  writeFileSync(join(out, PROJECTS_FILE), JSON.stringify(projects, null, 2) + "\n", { mode: 0o600 });

  const selfName = args.get("self-name")?.[0];
  try {
    for (const quietSec of quiet) {
      for (const maxWaitSec of maxWait) {
        const name = `xuanwu-q${quietSec}-w${maxWaitSec}${correctionLabels ? "-corrections" : ""}`;
        const runDir = join(out, "runs", name);
        if (existsSync(runDir)) {
          if (!args.has("replace")) fail(`${runDir} exists; pass --replace to rerun it`);
          rmSync(runDir, { recursive: true, force: true });
        }
        mkdirSync(runDir, { mode: 0o700, recursive: true });
        const started = Date.now();
        const { predictions } = await runReplay(events, {
          stateDir: replayStateDir(runDir), quietSec, maxWaitSec, model, modelLabel, projects, rules, correctionLabels,
          selfIds: args.get("self-id") ?? [],
          pluginDefaultTiers: groupTier ? { group: groupTier as InboxTier } : undefined,
          self: selfName ? { displayName: selfName } : undefined,
          timeZone: args.get("time-zone")?.[0]
        });
        writeJson(join(runDir, PREDICTIONS_FILE), predictions);
        const usage = predictions.usage;
        console.log(`${name}: decisions ${predictions.decisions.length}, triaged messages ${predictions.triage_event_ids.length}, ` +
          `model calls ${usage?.calls ?? 0}, ${((Date.now() - started) / 1000).toFixed(1)}s`);
        for (const note of predictions.notes) console.log(`  note: ${note}`);
      }
    }
  } finally {
    live?.close();
  }
  console.log(`next: bun scripts/inbox-replay.ts report --dir ${required(args, "dir")} --out ${out}`);
}

function baseline(args: Map<string, string[]>): void {
  const events = readEvents(inputDir(required(args, "dir")));
  const exportDir = resolve(required(args, "export"));
  const tables = join(exportDir, "zhuque-tables");
  if (!existsSync(tables)) fail(`${tables} not found (expected a Zhuque data export)`);
  const table = (name: string) => readJsonl(join(tables, `${name}.jsonl`));
  const optional = (name: string) => existsSync(join(tables, `${name}.jsonl`)) ? table(name) : undefined;
  const input: ZhuqueBaselineInput = {
    sourceEvents: table("source_events") as ZhuqueBaselineInput["sourceEvents"],
    tasks: table("tasks") as ZhuqueBaselineInput["tasks"],
    actions: table("actions") as ZhuqueBaselineInput["actions"],
    batches: optional("triage_batches") as ZhuqueBaselineInput["batches"],
    debugEntries: optional("triage_debug_entries") as ZhuqueBaselineInput["debugEntries"]
  };
  const predictions = zhuqueBaselinePredictions(input, events, { selfIds: args.get("self-id") ?? [] });
  const runDir = join(outputDir(required(args, "out")), "runs", "zhuque");
  mkdirSync(runDir, { mode: 0o700, recursive: true });
  writeJson(join(runDir, PREDICTIONS_FILE), predictions);
  console.log(`zhuque: decisions ${predictions.decisions.length}, triaged messages ${predictions.triage_event_ids.length}`);
  for (const note of predictions.notes) console.log(`  note: ${note}`);
}

function report(args: Map<string, string[]>): void {
  const dir = inputDir(required(args, "dir"));
  const out = outputDir(required(args, "out"));
  const events = readEvents(dir);
  const labelsPath = join(dir, LABELS_FILE);
  const labels = existsSync(labelsPath) ? readJsonl(labelsPath) as SegmentLabel[] : [];
  if (labels.length === 0) console.log(`warning: no labels in ${labelsPath}; accuracy, project and false-positive metrics are empty`);
  const projectsPath = join(out, PROJECTS_FILE);
  const projects = existsSync(projectsPath) ? JSON.parse(readFileSync(projectsPath, "utf8")) as ReplayProject[] : [];
  const runsDir = join(out, "runs");
  const runs = existsSync(runsDir) ? readdirSync(runsDir).filter((name) => existsSync(join(runsDir, name, PREDICTIONS_FILE))) : [];
  if (runs.length === 0) fail(`no ${PREDICTIONS_FILE} under ${runsDir}; run \`run\` or \`baseline\` first`);
  const predictions = runs.map((name) => {
    const value = JSON.parse(readFileSync(join(runsDir, name, PREDICTIONS_FILE), "utf8")) as ReplayPredictions;
    if (value.version !== REPLAY_PREDICTIONS_VERSION) fail(`${name}: unsupported predictions version ${String(value.version)}`);
    return value;
  }).sort(variantOrder);
  const metrics = predictions.map((item) => scoreReplay(item, events, labels, { projects }));
  const markdown = renderReplayReport(metrics);
  writeFileSync(join(out, "report.md"), markdown, { mode: 0o600 });
  writeJson(join(out, "report.json"), metrics);
  console.log(markdown);
  console.log(`wrote ${join(out, "report.md")} and report.json`);
}

/** zhuque first, then xuanwu variants by quiet_sec and max_wait_sec. */
function variantOrder(a: ReplayPredictions, b: ReplayPredictions): number {
  const key = (item: ReplayPredictions) => [item.variant === "zhuque" ? 0 : 1, Number(item.params.quiet_sec ?? 0), Number(item.params.max_wait_sec ?? 0)];
  const [x, y] = [key(a), key(b)];
  for (let index = 0; index < x.length; index++) if (x[index] !== y[index]) return x[index]! - y[index]!;
  return a.variant.localeCompare(b.variant);
}

function numberList(args: Map<string, string[]>, name: string, fallback: number[]): number[] {
  const raw = args.get(name);
  if (!raw) return fallback;
  const values = raw.flatMap((value) => value.split(",")).map((value) => Number(value.trim()));
  if (values.some((value) => !Number.isInteger(value) || value <= 0)) fail(`--${name} takes positive integers (comma-separated)`);
  return [...new Set(values)];
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}

function inputDir(path: string): string {
  return resolve(path);
}

function readEvents(dir: string): SourceEventLine[] {
  return readJsonl(join(dir, EVENTS_FILE)).map((line, index) => {
    const check = validateSourceEventLine(line);
    if (!check.ok) fail(`${EVENTS_FILE} line ${index + 1}: ${check.reason}`);
    return check.event;
  });
}

function readJsonl(path: string): unknown[] {
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "").map((line, index) => {
    try {
      return JSON.parse(line);
    } catch {
      return fail(`${path} line ${index + 1}: not JSON`);
    }
  });
}

function outputDir(path: string): string {
  let dir: string;
  try {
    dir = assertOutsideRepository(path, REPO_ROOT);
  } catch (error) {
    if (error instanceof ReplayOutputInsideRepositoryError) fail(error.message);
    throw error;
  }
  mkdirSync(dir, { mode: 0o700, recursive: true });
  return dir;
}

function parseArgs(argv: string[], switches = new Set<string>()): Map<string, string[]> {
  const args = new Map<string, string[]>();
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!;
    if (!flag.startsWith("--")) fail(`unexpected argument: ${flag}`);
    if (switches.has(flag.slice(2))) { args.set(flag.slice(2), ["true"]); continue; }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) fail(`missing value for ${flag}`);
    args.set(flag.slice(2), [...(args.get(flag.slice(2)) ?? []), value]);
    index++;
  }
  return args;
}

function required(args: Map<string, string[]>, name: string): string {
  const value = args.get(name)?.[0];
  if (!value) fail(`--${name} is required`);
  return value;
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

await main(process.argv.slice(2));
