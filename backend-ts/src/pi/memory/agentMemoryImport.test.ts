import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../../testing/harness.ts";
import { writeUserSchedule } from "../contact/userSchedule.ts";
import { collectBriefFacts } from "../briefs/briefFacts.ts";
import { formatFacts } from "../briefs/briefFormat.ts";
import { listBrainEvents } from "../brain/brainLedger.ts";
import { confirmInferredMemory, rejectInferredMemory, deletePiMemoryItem, getPiMemoryItem, rememberPiMemoryItem } from "../../db/repositories/pi.ts";
import { createRemoteNode } from "../../db/repositories/nodes.ts";
import { NodeHub } from "../../nodes/hub.ts";
import { acceptMemoryImportCandidate, ignoreMemoryImportCandidate, listMemoryImportCandidates, scanMemoryImportCandidates } from "./memoryImport.ts";
import { memoryImportContentHash } from "./memoryImportSafety.ts";
import { reusableMemoryRejection } from "./memoryPolicy.ts";

const open = useTestDatabase("agent-import-");
const temp = useTempDirs("agent-import-home-");
const api = () => import("./agentMemoryImportScheduler.ts");
const night = new Date("2026-11-16T07:00:00Z"); // Los Angeles 11/15 23:00
async function fixture(lines = ["回答先给结论"]) {
  const db = await open();
  const home = await temp();
  const dir = join(home, ".codex/memories");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "memory_summary.md"), `## User preferences\n${lines.map(x => `- ${x}`).join("\n")}\n`);
  writeUserSchedule(db, { timezone: "America/Los_Angeles" });
  return { db, home, context: { database: db, localSkillHomeDir: home } };
}

test("23:00 local daily claim persists and concurrent cycles scan once; next date may scan", async () => {
  const f = await fixture();
  const { runAgentMemoryImportOnce } = await api();
  expect((await runAgentMemoryImportOnce(f.context, { now: new Date(night.getTime() - 1) })).status).toBe("skipped");
  const results = await Promise.all([runAgentMemoryImportOnce(f.context, { now: night }), runAgentMemoryImportOnce(f.context, { now: night })]);
  expect(results.map(r => r.status).sort()).toEqual(["completed", "skipped"]);
  expect((await runAgentMemoryImportOnce(f.context, { now: night })).status).toBe("skipped");
  expect(f.db.sqlite.query("select value from app_preferences where key='pi.agent_memory_import.last_date'").get()).toEqual({ value: "2026-11-15" });
  expect((await runAgentMemoryImportOnce(f.context, { now: new Date(night.getTime() + 86400000) })).imported).toBe(0);
  expect(listBrainEvents(f.db, { origin: "memory" })).toHaveLength(2);
});

test("new dedicated inferred memory retains candidate kind and machine/tool, and stays out of the brief", async () => {
  const f = await fixture();
  await (await api()).runAgentMemoryImportOnce(f.context, { now: night });
  const candidate = listMemoryImportCandidates(f.db)[0]!;
  expect(candidate).toMatchObject({ status: "imported", suggested_kind: "user_preference" });
  const item = getPiMemoryItem(f.db, candidate.memory_id)!;
  expect(item).toMatchObject({ kind: "agent_memory", source_type: "agent_memory_import", authority: "source_inferred", authorized_by: "", citation_label: "本机 · Codex" });
  const facts = collectBriefFacts(f.db, { kind: "morning", now: new Date("2026-11-16T17:00:00Z"), windowStart: "2026-11-16T03:00:00Z" });
  // 导入的是智能体的工作笔记，不是用户这一天的事：不进简报，在记忆页确认。
  expect(facts.people).toEqual([]);
  expect(formatFacts(facts)).not.toContain("本机 · Codex");
  expect(() => rememberPiMemoryItem(f.db, { ...item, authority: "user_explicit" })).toThrow("explicit user confirmation");
  expect(confirmInferredMemory(f.db, item.id, { confirmedBy: "manual_settings" }).authority).toBe("user_explicit");
});

test("ignores accepted, ignored and secret candidates; identical content across tools imports once", async () => {
  const f = await fixture(["已忽略内容", "已收下内容", "新内容", "password=secret-value"]);
  const candidates = scanMemoryImportCandidates(f.db, { home: f.home }).candidates;
  ignoreMemoryImportCandidate(f.db, candidates.find(c => c.content === "已忽略内容")!.id);
  acceptMemoryImportCandidate(f.db, candidates.find(c => c.content === "已收下内容")!.id, { authorizedBy: "manual_settings" });
  const dir = join(f.home, ".claude/projects/-demo/memory");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "fact.md"), "---\ntype: user\n---\n新内容\n");
  const result = await (await api()).runAgentMemoryImportOnce(f.context, { now: night });
  expect(result.imported).toBe(1);
  expect(listMemoryImportCandidates(f.db).filter(c => c.content === "新内容").every(c => c.status === "imported")).toBe(true);
  expect(f.db.sqlite.query("select count(*) as n from pi_memory_items").get()).toEqual({ n: 2 });
});

test("online node failure is counted, offline node not scanned, successful node imports with label", async () => {
  const f = await fixture([]);
  const hub = new NodeHub();
  createRemoteNode(f.db, { name: "offline" });
  const good = createRemoteNode(f.db, { name: "工作站" }).node;
  const bad = createRemoteNode(f.db, { name: "broken" }).node;
  const detach = [good, bad].map(node => hub.attach(node.id, { close() {}, write(frame) {
    const command = JSON.parse(frame.replace(/^data: /, ""));
    queueMicrotask(() => hub.receive(node.id, [{ type: "res", id: command.id, ok: node.id === good.id,
      error: "fixture scan failed", result: { version: 1, truncated: false, candidates: [{ origin: "claude_code", kind: "workflow", file: "/memory.md", section: "", project: "", content: "使用隔离测试", content_hash: memoryImportContentHash("使用隔离测试") }] } }]));
    return true;
  } }));
  try {
    const result = await (await api()).runAgentMemoryImportOnce({ ...f.context, nodeHub: hub }, { now: night });
    expect(result).toMatchObject({ machines: 3, imported: 1, failed: 1 });
    expect(listBrainEvents(f.db, { origin: "memory" })[0]!.detail).toMatchObject({ machines: 3, imported: 1, failed: 1 });
    expect(getPiMemoryItem(f.db, listMemoryImportCandidates(f.db)[0]!.memory_id)!.citation_label).toBe("工作站 · Claude");
  } finally { detach.forEach(fn => fn()); }
});

test("dedicated policy does not loosen Inbox or permit explicit automatic writes", () => {
  const input = { content: "回答先给结论", kind: "agent_memory", authority: "source_inferred", source: "agent_memory_import", memoryKey: `agent.${"a".repeat(64)}`, scope: "global", confidence: "medium" };
  expect(reusableMemoryRejection(input)).toBeUndefined();
  expect(reusableMemoryRejection({ ...input, source: "inbox_triage" })).toBeDefined();
  expect(reusableMemoryRejection({ ...input, kind: "workflow" })).toBeDefined();
  expect(reusableMemoryRejection({ ...input, authority: "user_explicit" })).toBeDefined();
});


test("confirmed content is never overwritten and rejected content is never revived", async () => {
  const f = await fixture();
  const { runAgentMemoryImportOnce } = await api();
  await runAgentMemoryImportOnce(f.context, { now: night });
  const first = listMemoryImportCandidates(f.db)[0]!;
  const item = confirmInferredMemory(f.db, first.memory_id, { confirmedBy: "manual_settings", content: "用户修正后的正文" });
  const dir = join(f.home, ".claude/projects/-demo/memory");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "copy.md"), "回答先给结论");
  expect((await runAgentMemoryImportOnce(f.context, { now: new Date(night.getTime() + 86400000) })).imported).toBe(0);
  expect(getPiMemoryItem(f.db, item.id)).toMatchObject({ authority: "user_explicit", content: "用户修正后的正文", revision: item.revision });
  const other = await fixture(["使用独立测试库"]);
  await runAgentMemoryImportOnce(other.context, { now: night });
  const rejected = rejectInferredMemory(other.db, listMemoryImportCandidates(other.db)[0]!.memory_id);
  other.db.sqlite.run("update pi_memory_import_candidates set status='new'");
  expect((await runAgentMemoryImportOnce(other.context, { now: new Date(night.getTime() + 86400000) })).imported).toBe(0);
  expect(getPiMemoryItem(other.db, rejected.id)).toMatchObject({ disabled: 1, revision: rejected.revision });
});

test("repository rejects wrong dedicated source/kind and automatic explicit authority", async () => {
  const f = await fixture();
  const input = { id: crypto.randomUUID(), content: "测试内容", scope: "global", memory_key: `agent.${"b".repeat(64)}`,
    kind: "agent_memory", source_type: "agent_memory_import", authority: "source_inferred" };
  expect(() => rememberPiMemoryItem(f.db, { ...input, kind: "workflow" })).toThrow();
  expect(() => rememberPiMemoryItem(f.db, { ...input, source_type: "inbox_triage" })).toThrow();
  expect(() => rememberPiMemoryItem(f.db, { ...input, authority: "user_explicit" })).toThrow();
});

test("same content already manually accepted from another tool is not imported again", async () => {
  const f = await fixture();
  const candidate = scanMemoryImportCandidates(f.db, { home: f.home }).candidates[0]!;
  const accepted = acceptMemoryImportCandidate(f.db, candidate.id, { authorizedBy: "manual_settings" });
  const dir = join(f.home, ".claude/projects/-demo/memory");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "copy.md"), "回答先给结论");
  expect((await (await api()).runAgentMemoryImportOnce(f.context, { now: night })).imported).toBe(0);
  expect(listMemoryImportCandidates(f.db).every(c => c.memory_id === accepted.memory.id)).toBe(true);
});

test("agentic cycle invokes the nightly importer using its clock and home context", async () => {
  const f = await fixture();
  const { runAgenticCycle } = await import("../../runner/piAutoManageScheduler.cycles.ts");
  const phases: string[] = [];
  await runAgenticCycle({ ...f.context, watchdogNow: night, runSupervisor: false,
    runProjectCycle: async () => {}, scheduleTimingObserver: timing => { phases.push(timing.phase); } });
  expect(phases).toContain("agent_memory_import");
  expect(listMemoryImportCandidates(f.db)[0]!.status).toBe("imported");
});


test("forgotten manual import stays forgotten when another tool provides the same content", async () => {
  const f = await fixture();
  const candidate = scanMemoryImportCandidates(f.db, { home: f.home }).candidates[0]!;
  const accepted = acceptMemoryImportCandidate(f.db, candidate.id, { authorizedBy: "manual_settings" });
  deletePiMemoryItem(f.db, accepted.memory.id);
  const dir = join(f.home, ".claude/projects/-demo/memory");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "copy.md"), "回答先给结论");
  expect((await (await api()).runAgentMemoryImportOnce(f.context, { now: night })).imported).toBe(0);
  expect(f.db.sqlite.query("select count(*) as n from pi_memory_items").get()).toEqual({ n: 0 });
});

test("processed candidate keeps its original classification when source metadata later changes", async () => {
  const f = await fixture();
  await (await api()).runAgentMemoryImportOnce(f.context, { now: night });
  await writeFile(join(f.home, ".codex/memories/memory_summary.md"), "## General Tips\n- 回答先给结论\n");
  scanMemoryImportCandidates(f.db, { home: f.home });
  expect(listMemoryImportCandidates(f.db)[0]!.suggested_kind).toBe("user_preference");
});
