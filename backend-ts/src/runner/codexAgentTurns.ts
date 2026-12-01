import { projectLocation } from "../nodes/projectLocation.ts";
import { releaseLiveRunEntries } from "../app/liveRunEntries.ts";
import { spawnSync } from "node:child_process";
import type { AgentTurn } from "../db/repositories/agentTurns.ts";
import { listAgentTurnsByRun } from "../db/repositories/agentTurns.ts";
import type { RunnerDatabase } from "../db/database.ts";
import type { ProviderEvent } from "../providers/types.ts";
import { codexDynamicExecObservation } from "../providers/codex/dynamicExec.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { objectValue, cleanString } from "../util/values.ts";
import type { RunnerIssueExecutionInput } from "./providerRuntime.ts";
import { bt } from "../i18n/text.ts";

export function interruptCodexAgentTurns(db: RunnerDatabase, runId: string, now: Date): void {
  db.sqlite.run(`update agent_turns set status='interrupted', ended_at=?,
    duration_ms=max(0, round((julianday(?) - julianday(started_at))*86400000))
    where run_id=? and origin='core_run' and provider='codex' and status='running'`,
  [now.toISOString(), now.toISOString(), runId]);
  releaseLiveRunEntries(db, runId);
}

export function createCodexAgentTurns(
  input: RunnerIssueExecutionInput, runId: string, sequence: number, persist: (row: AgentTurn) => void
): (event: ProviderEvent) => void {
  const db = input.database;
  const rows = new Map<string, AgentTurn>();
  const seen = new Map<string, Set<string>>();
  let branch = "";
  const location = projectLocation(input.cwd);
  let cwd = location.path;
  let loaded = false;
  return event => {
    if (!db || event.provider !== "codex") return;
    if (!loaded) {
      for (const row of listAgentTurnsByRun(db, runId)) rows.set(row.id, row);
      loaded = true;
    }
    const raw = payload(event);
    const thread = objectValue(raw.thread);
    branch = cleanString(objectValue(thread.gitInfo).branch) || branch;
    cwd = cleanString(thread.cwd) || cwd;
    const sessionId = event.session?.sessionId;
    const turnId = event.session?.turnId;
    if (!sessionId || !turnId) return;
    const method = event.raw?.method ?? event.runEvent?.source.method;
    const terminal = method === "turn/completed" || event.runEvent?.terminal === true;
    if (!terminal && !["turn/start", "turn/started", "turn/completed", "item/completed", "thread/tokenUsage/updated"].includes(method ?? "")) return;
    const id = `codex:${sessionId}:${turnId}`;
    let row = rows.get(id);
    if (row && row.status !== "running") return;
    const isNew = !row;
    if (!row) {
      const attempt = db.sqlite.query<{ attempt_id: string }, [string, number]>(
        "select attempt_id from run_attempts where issue_run_id=? and sequence=?"
      ).get(runId, sequence);
      const remote = db.sqlite.query<{ node_id: string }, [string]>(
        "select node_id from remote_runs where issue_run_id=? order by created_at desc limit 1"
      ).get(runId);
      if (!branch && !remote && !location.nodeId) {
        const git = spawnSync("git", ["-C", cwd, "symbolic-ref", "--short", "HEAD"], { encoding: "utf8", timeout: 1000 });
        if (git.status === 0) branch = git.stdout.trim();
      }
      row = { id, origin: "core_run", run_id: runId, attempt_id: attempt?.attempt_id ?? null,
        issue_id: input.issueId, provider: "codex", session_id: sessionId, turn_id: turnId,
        node_id: remote?.node_id ?? location.nodeId, cwd, branch, status: "running", started_at: new Date().toISOString(),
        ended_at: "", duration_ms: null, user_text: boundedText(input.prompt), final_message: "",
        commands_json: "[]", files_changed_json: "[]", usage_json: "{}", error: "" };
      rows.set(id, row);
    }
    if (method === "item/completed") {
      const item = objectValue(raw.item);
      const itemId = cleanString(item.id);
      const items = seen.get(id) ?? new Set<string>();
      seen.set(id, items);
      if (itemId && items.has(itemId)) return;
      if (itemId) items.add(itemId);
      accumulateItem(row, item);
    }
    if (method === "thread/tokenUsage/updated") {
      const usage = objectValue(raw.tokenUsage);
      row.usage_json = JSON.stringify(usage.last ?? event.runEvent?.cost ?? usage);
    }
    if (terminal) {
      const outcome = event.runEvent?.outcome ?? event.status;
      row.status = ["completed", "succeeded", "success"].includes(outcome ?? "") ? "completed"
        : ["interrupted", "cancelled", "canceled"].includes(outcome ?? "") ? "interrupted" : "failed";
      row.ended_at = new Date().toISOString();
      row.duration_ms = Math.max(0, Date.parse(row.ended_at) - Date.parse(row.started_at));
      row.error = boundedText(event.error ?? "");
    }
    // A durable start identifies a process-lost turn. Summaries remain in memory until completion.
    if (isNew || terminal) persist({ ...row });
  };
}

function accumulateItem(row: AgentTurn, item: Record<string, unknown>): void {
  if (item.type === "agentMessage") row.final_message = boundedFinalMessage(typeof item.text === "string" ? item.text : "");
  const command = item.type === "commandExecution" ? item : codexDynamicExecObservation(item);
  if (command) {
    const commands = JSON.parse(row.commands_json) as unknown[];
    commands.push({ command: redactSensitiveText(cleanString(command.command)),
      exit_code: command.exitCode ?? null, duration_ms: command.durationMs ?? null,
      output_tail: byteTail(redactSensitiveText(String(command.aggregatedOutput ?? "")),
        command.exitCode === 0 && command.status !== "failed" ? 2048 : 8192) });
    row.commands_json = JSON.stringify(commands);
  }
  if (item.type === "fileChange" && Array.isArray(item.changes)) {
    const files = JSON.parse(row.files_changed_json) as Array<{ path: string; additions: number; deletions: number }>;
    for (const value of item.changes) {
      const change = objectValue(value);
      const path = cleanString(change.path);
      if (!path) continue;
      let file = files.find(file => file.path === path);
      if (!file) { file = { path, additions: 0, deletions: 0 }; files.push(file); }
      for (const line of String(change.diff ?? "").split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++ ")) file.additions++;
        if (line.startsWith("-") && !line.startsWith("--- ")) file.deletions++;
      }
    }
    row.files_changed_json = JSON.stringify(files);
  }
}

/** 汇报的结论、测试结果和 RUNNER_OUTCOME 在末尾：超长时保留开头与结尾 1000 字，总长仍为 4000 字。 */
export function boundedFinalMessage(value: string): string {
  const chars = Array.from(redactSensitiveText(value));
  if (chars.length <= 4000) return chars.join("");
  const marker = bt("b.runner.codexAgentTurns.1");
  const tail = chars.slice(-1000).join("");
  return `${chars.slice(0, 4000 - 1000 - Array.from(marker).length).join("")}${marker}${tail}`;
}

function boundedText(value: string): string {
  return Array.from(redactSensitiveText(value)).slice(0, 4000).join("");
}

function byteTail(value: string, limit: number): string {
  const bytes = Buffer.from(value);
  if (bytes.length <= limit) return value;
  const marker = bt("b.runner.codexAgentTurns.2");
  let start = bytes.length - limit + Buffer.byteLength(marker);
  while ((bytes[start]! & 0xc0) === 0x80) start++;
  return marker + bytes.subarray(start).toString("utf8");
}

function payload(event: ProviderEvent): Record<string, unknown> {
  const raw = event.raw?.payload ?? event.payload;
  if (typeof raw !== "string") return objectValue(raw);
  try { return objectValue(JSON.parse(raw)); } catch { return {}; }
}
