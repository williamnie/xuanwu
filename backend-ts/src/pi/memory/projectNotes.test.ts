import { expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { getPiMemoryItem, updatePiMemoryItem } from "../../db/repositories/pi.ts";
import { retrievePiMemoryContext } from "./memoryContext.ts";
import { ensureRunMemorySnapshot } from "./runMemoryContext.ts";
import { pickProjectNotes } from "./projectNotePick.ts";
import { checkDrafts } from "./projectNotePrompt.ts";
import { noteSourceRows, projectNotes, runProjectNotes } from "./projectNotes.ts";

const open = useTestDatabase("project-notes-");
const NOW = new Date("2026-12-04T12:00:00Z");
const draft = (text: string, sources: number[], extra = {}) => ({ topic: "测试", text, why: "踩过坑", when: "改结算时", sources, ...extra });

async function fixture(notes = ["对账要先锁表", "716 pass", "结算表按月分区"]) {
  const db = await open();
  db.sqlite.run("insert into projects (id, name, cwd, created_at, updated_at) values ('shop', '商店', '/srv/shop', ?, ?)", [NOW.toISOString(), NOW.toISOString()]);
  notes.forEach((content, index) => addNote(db, index + 1, content));
  return db;
}
function addNote(db: RunnerDatabase, id: number, content: string, file = "/home/demo/.codex/memories/MEMORY.md") {
  db.sqlite.run(`insert into pi_memory_import_candidates (id, machine, origin, file, section, content_hash, content, suggested_kind, project_hint, status, block_reason, memory_id, scanned_at)
    values (?, 'local', 'codex', ?, '知识', ?, ?, 'workflow', '/srv/shop', 'imported', '', ?, ?)`, [id, file, `h${id}`, content, `raw${id}`, NOW.toISOString()]);
  db.sqlite.run(`insert into pi_memory_items (id, scope, scope_id, kind, content, source_type, source_id, authority, memory_key, created_at, updated_at)
    values (?, 'global', '', 'agent_memory', ?, 'agent_memory_import', ?, 'source_inferred', ?, ?, ?)`, [`raw${id}`, content, String(id), `agent.${id}`, NOW.toISOString(), NOW.toISOString()]);
  db.sqlite.run("update pi_memory_items set scope='project', scope_id='shop' where id=?", [`raw${id}`]);
}
/** 依次给出每次调用的输出，并记下收到的提示词。 */
function scripted(...outputs: unknown[]) {
  const prompts: string[] = [];
  return { prompts, model: async (request: { systemPrompt: string; userPrompt: string }) => {
    prompts.push(`${request.systemPrompt}\n${request.userPrompt}`);
    return { output: typeof outputs[0] === "string" ? outputs.shift() as string : JSON.stringify(outputs.shift() ?? []) };
  } };
}
const active = (db: RunnerDatabase) => projectNotes(db, "shop").filter(item => !item.disabled);
async function seeded() {
  const db = await fixture();
  const first = [draft("对账前先锁表", [1]), draft("结算表按月分区", [3])];
  const script = scripted(first, first);
  expect(await runProjectNotes(db, { now: NOW, model: script.model })).toMatchObject({ projects: 1, notes: 3, added: 2, failed: 0 });
  return { db, script };
}

test("existing imported notes are distilled once, with sources, and raw notes stay out of automatic context", async () => {
  const { db, script } = await seeded();
  expect(script.prompts[0]).toContain("716 pass");
  expect(active(db).map(item => item.content)).toEqual([
    "对账前先锁表\n为什么：踩过坑\n什么时候用：改结算时", "结算表按月分区\n为什么：踩过坑\n什么时候用：改结算时"]);
  expect(noteSourceRows(db, active(db)[0]!)).toMatchObject([{ id: 1, content: "对账要先锁表", gone: 0 }]);
  expect(retrievePiMemoryContext(db, { projectID: "shop", taskDescription: "改结算，对账先锁表" }).memory_items).toEqual([]);
  const again = scripted();
  expect(await runProjectNotes(db, { now: NOW, model: again.model })).toMatchObject({ projects: 0 });
  expect(again.prompts).toEqual([]);
});

test("new notes only change what they touch; user-edited and user-disabled notes are left alone", async () => {
  const { db } = await seeded();
  const [locked, partition] = active(db);
  updatePiMemoryItem(db, locked!.id, { content: "对账前锁表，跑完马上放" });
  addNote(db, 4, "分区改成按周");
  const script = scripted([draft("结算表按周分区", [4])], [
    draft("结算表按周分区", [4], { id: 1 }), draft("编造的", [99], { id: 0 }), { id: 7, remove: true }]);
  expect(await runProjectNotes(db, { now: NOW, model: script.model })).toMatchObject({ added: 0, updated: 1, removed: 0 });
  expect(script.prompts[0]).not.toContain("716 pass");
  expect(JSON.parse(script.prompts[1]!.split("<xuanwu-source>\n")[1]!.split("\n</xuanwu-source>")[0]!)).toMatchObject({
    existing: [{ id: 1, text: "结算表按月分区" }], blocked: ["对账前锁表，跑完马上放"] });
  expect(getPiMemoryItem(db, partition!.id)).toMatchObject({ citation_id: "3,4", content: expect.stringContaining("按周分区") });
  expect(getPiMemoryItem(db, locked!.id)!.content).toBe("对账前锁表，跑完马上放");
  updatePiMemoryItem(db, partition!.id, { disabled: 1 });
  addNote(db, 5, "分区还是按周");
  const next = scripted([draft("结算表按周分区", [5])], []);
  // 唯一没被用户动过的已停用：合并时没有可改的，也不再写回用户停用的那条。
  expect((await runProjectNotes(db, { now: NOW, model: next.model })).added).toBe(0);
  expect(next.prompts[1]).toContain("结算表按周分区");
  expect(getPiMemoryItem(db, partition!.id)!.disabled).toBe(1);
});

test("a failed project is retried an hour later and writes nothing half-done", async () => {
  const db = await fixture();
  expect(await runProjectNotes(db, { now: NOW, model: scripted("坏的", "还是坏的").model })).toMatchObject({ failed: 1, added: 0 });
  expect(projectNotes(db, "shop")).toEqual([]);
  const early = scripted();
  await runProjectNotes(db, { now: new Date(NOW.getTime() + 60_000), model: early.model });
  expect(early.prompts).toEqual([]);
  const first = [draft("对账前先锁表", [1])];
  expect(await runProjectNotes(db, { now: new Date(NOW.getTime() + 3_700_000), model: scripted("坏的", first, first).model })).toMatchObject({ failed: 0, added: 1 });
});

test("notes whose sources are all gone are disabled, and distilled again if the sources return", async () => {
  const { db } = await seeded();
  updatePiMemoryItem(db, "raw1", { disabled: 1 }, { historyReason: "source_gone" });
  expect(await runProjectNotes(db, { now: NOW, model: scripted().model })).toMatchObject({ removed: 1 });
  expect(active(db).map(item => item.citation_id)).toEqual(["3"]);
  updatePiMemoryItem(db, "raw1", { disabled: 0 }, { historyReason: "source_back" });
  const back = scripted([draft("对账前先锁表", [1])], [draft("对账前先锁表", [1], { id: 0 })]);
  expect(await runProjectNotes(db, { now: NOW, model: back.model })).toMatchObject({ notes: 1, added: 1 });
});

test("drafts without real sources, a use case, or with secrets are dropped", () => {
  const output = [draft("好的", [1, 9]), draft("没出处", [9]), { ...draft("没场景", [1]), when: "" }, draft("登录用 password=abc123456", [1])];
  expect(checkDrafts("```json\n" + JSON.stringify(output) + "\n```", new Set([1]))).toMatchObject([{ text: "好的", sources: [1] }]);
});

test("a task's memory snapshot carries only the notes picked for it, at most eight, and a failed pick never blocks it", async () => {
  const db = await fixture(Array.from({ length: 12 }, (_, i) => `笔记 ${i}`));
  const many = Array.from({ length: 12 }, (_, i) => draft(`须知${i + 1}号`, [i + 1]));
  await runProjectNotes(db, { now: NOW, model: scripted(many, many).model });
  const issue = (id: number) => {
    db.sqlite.run("insert into issues (id, project_id, title, description, status, created_at, updated_at) values (?, 'shop', '改结算', '按周', 'in_progress', ?, ?)", [id, NOW.toISOString(), NOW.toISOString()]);
    db.sqlite.run("insert into issue_runs (id, issue_id, attempt, status, started_at) values (?, ?, 1, 'running', ?)", [`run${id}`, id, NOW.toISOString()]);
    return id;
  };
  const script = scripted("[3, 12, 99]");
  await pickProjectNotes(db, issue(1), { model: script.model });
  await pickProjectNotes(db, 1, { model: script.model });
  expect(script.prompts).toHaveLength(1);
  // 挑出的须知进本次 Run 的记忆快照，供玄武验收时用；不再拼进执行者 Prompt。
  const notesOf = (id: number) => ensureRunMemorySnapshot(db, id, `run${id}`).memory.memory_items.map(item => item.content).join("\n");
  const picked = notesOf(1);
  expect(picked).toContain("须知3号");
  expect(picked).toContain("须知12号");
  expect(picked).not.toContain("须知1号");
  await pickProjectNotes(db, issue(2), { model: scripted("[1,2,3,4,5,6,7,8,9,10]").model });
  expect(notesOf(2).match(/须知\d+号/g)).toHaveLength(8);
  await pickProjectNotes(db, issue(3), { model: async () => { throw new Error("timeout"); } });
  expect(notesOf(3)).not.toMatch(/须知\d+号/);
});
