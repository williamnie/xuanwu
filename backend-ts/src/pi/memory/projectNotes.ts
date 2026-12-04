/**
 * ADR-XW-0103 §8.5：项目须知。
 * 从 Codex、Claude 导入的笔记先由玄武按项目提炼，再给任务用；原始笔记只供查询。
 * - 有没提炼过的笔记就在后台做，已有的须知只改有变化的；中断后从没做完的项目接着做；
 * - 用户改过、停用、确认或置顶的，程序不再动，也不会再写一条意思相同的；
 * - 依据的笔记全都没了，须知停用。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiMemoryItem, getPiMemoryItem, updatePiMemoryItem, type PiMemoryItem } from "../../db/repositories/pi.ts";
import { brainModelConfigured, createBrainModel } from "../brain/brainModel.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { bt } from "../../i18n/text.ts";
import { assignImportedProjects, SOURCE_GONE } from "./agentMemoryCleanup.ts";
import { AGENT_IMPORT_SOURCE, PROJECT_NOTE_KIND, PROJECT_NOTE_SOURCE } from "./memoryPolicy.ts";
import { batchPrompt, checkDrafts, mergePrompt, updatePrompt, type NoteChange, type NoteDraft } from "./projectNotePrompt.ts";

const BATCH_CHARS = 36_000;
const RETRY_MS = 3_600_000;
const CALL_TIMEOUT_MS = 300_000;
const RETRY_AT = "pi.project_notes.retry_at";
const HISTORY_REASON = "project_notes";

type Note = { memory_id: string; id: number; section: string; content: string };
type Options = { now?: Date; model?: TriageModel };

// 历史任务总结不参与：MEMORY.md 本来就是从它们提炼出来的。
const NOTE_FROM = `from pi_memory_items m join pi_memory_import_candidates c on c.id=cast(m.source_id as integer)
  where m.source_type='${AGENT_IMPORT_SOURCE}' and m.scope='project' and m.disabled=0 and c.file not like '%/rollout_summaries/%'`;
const PENDING = `${NOTE_FROM} and not exists(select 1 from project_note_sources s where s.memory_id=m.id and s.project_id=m.scope_id)`;

const running = new WeakMap<RunnerDatabase, Promise<unknown>>();

/** 调度器每轮调用：有事做就在后台跑，不占调度时间，同一时间只跑一个。 */
export function startProjectNotes(db: RunnerDatabase, options: Options = {}): void {
  if (running.has(db)) return;
  const task = runProjectNotes(db, options).catch(() => {}).finally(() => running.delete(db));
  running.set(db, task);
}

export async function runProjectNotes(db: RunnerDatabase, options: Options = {}) {
  const now = options.now ?? new Date();
  const result = { projects: 0, notes: 0, added: 0, updated: 0, removed: 0, failed: 0, error: "" };
  if (preference(db, RETRY_AT) > now.toISOString()) return result;
  if (!options.model && !brainModelConfigured(db, "project_notes")) return result;
  if (!preference(db, "pi.project_notes.assigned")) {
    assignImportedProjects(db, now);
    setPreference(db, "pi.project_notes.assigned", now.toISOString(), now);
  }
  const projects = db.sqlite.query<{ id: string; name: string }, []>(
    `select p.id, p.name from projects p where p.id in (select distinct m.scope_id ${PENDING}) order by p.id`).all();
  const model = options.model ?? createBrainModel(db, "project_notes", { maxTokens: 32_000, timeoutMs: CALL_TIMEOUT_MS });
  for (const project of projects) {
    try {
      const done = await distillProject(db, project, model, now);
      result.projects++;
      for (const key of ["notes", "added", "updated", "removed"] as const) result[key] += done[key];
    } catch (error) {
      result.failed++;
      result.error = error instanceof Error ? error.message : String(error);
    }
  }
  if (result.failed) setPreference(db, RETRY_AT, new Date(now.getTime() + RETRY_MS).toISOString(), now);
  const gone = retireUnsupported(db);
  result.removed += gone;
  if (projects.length || gone) {
    recordBrainEvent(db, { origin: "memory", kind: "project_notes", now, title: bt("b.pi.memory.projectNotes.1", result), detail: result });
  }
  return result;
}

async function distillProject(db: RunnerDatabase, project: { id: string; name: string }, model: TriageModel, now: Date) {
  const notes = db.sqlite.query<Note, [string]>(
    `select m.id as memory_id, c.id, c.section, m.content ${PENDING} and m.scope_id=? order by c.file, c.id`).all(project.id);
  // 输出读不懂时重试一次；再不行整个项目留到一小时后。
  const call = async (prompt: { systemPrompt: string; userPrompt: string }, allowed: Set<number>) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return checkDrafts((await model({ ...prompt, schema: {}, schemaId: "project_notes.v1", attempt,
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })).output, allowed);
      } catch (error) { if (attempt === 2) throw error; }
    }
  };
  const drafts: NoteDraft[] = [];
  for (const batch of batches(notes)) {
    const allowed = new Set(batch.map(note => note.id));
    drafts.push(...(await call(batchPrompt(project.name, batch), allowed)).filter(draft => !draft.remove).map(plain));
  }
  // 调用模型期间用户可能改了须知，所以合并前才读现状，写入时再核对一遍。
  const current = projectNotes(db, project.id);
  const open = current.filter(item => !item.disabled && !userTouched(db, item));
  const blocked = current.filter(item => userTouched(db, item)).map(item => item.content);
  const allowed = new Set(drafts.flatMap(draft => draft.sources));
  let changes: NoteChange[] = [];
  if (drafts.length) {
    changes = await call(open.length
      ? updatePrompt(project.name, open.map((item, index) => ({ id: index + 1, ...noteDraft(item) })), drafts, blocked)
      : mergePrompt(project.name, drafts, blocked), allowed);
    // 一大批条目合并后一条不剩，多半是输出坏了；条目少或用户都动过时，空结果是正常的。
    if (!open.length && !blocked.length && !changes.length && drafts.length >= 5) throw new Error("merge returned no usable notes");
  }
  return db.transaction(() => {
    const done = { notes: notes.length, added: 0, updated: 0, removed: 0 };
    for (const change of changes) {
      const shown = open.length ? open[change.id - 1] : undefined;
      if (open.length && change.id !== 0 && !shown) continue;
      if (!shown) {
        if (change.remove || open.length + done.added >= PROJECT_NOTE_HARD_LIMIT) continue;
        createPiMemoryItem(db, { id: crypto.randomUUID(), scope: "project", scope_id: project.id, kind: PROJECT_NOTE_KIND,
          content: noteContent(change), authority: "source_inferred", source_type: PROJECT_NOTE_SOURCE, source_id: project.id,
          memory_key: `project_note.${crypto.randomUUID()}`, confidence: "medium", layer: "long_term",
          citation_type: "import_candidates", citation_id: change.sources.join(","), citation_label: change.topic }, { now });
        done.added++;
        continue;
      }
      const item = getPiMemoryItem(db, shown.id);
      if (!item || item.disabled || item.revision !== shown.revision) continue;
      if (change.remove) {
        updatePiMemoryItem(db, item.id, { disabled: 1 }, { historyReason: HISTORY_REASON });
        done.removed++;
      } else {
        updatePiMemoryItem(db, item.id, { content: noteContent(change), citation_label: change.topic,
          citation_id: [...new Set([...noteSources(item), ...change.sources])].join(",") }, { historyReason: HISTORY_REASON });
        done.updated++;
      }
    }
    for (const note of notes) {
      db.sqlite.run(`insert into project_note_sources (memory_id, project_id, distilled_at) values (?, ?, ?)
        on conflict(memory_id) do update set project_id=excluded.project_id, distilled_at=excluded.distilled_at`,
      [note.memory_id, project.id, now.toISOString()]);
    }
    return done;
  }).immediate();
}

const PROJECT_NOTE_HARD_LIMIT = 80;
const plain = ({ topic, text, why, when, sources }: NoteChange): NoteDraft => ({ topic, text, why, when, sources });

function batches(notes: Note[]): Note[][] {
  const output: Note[][] = [];
  let size = Infinity;
  for (const note of notes) {
    if (size > BATCH_CHARS) { output.push([]); size = 0; }
    output.at(-1)!.push(note);
    size += note.content.length;
  }
  return output;
}

/** 依据的笔记全都停用或删除的须知停用，并把这些笔记当成没提炼过：以后又出现时会重新提炼。 */
function retireUnsupported(db: RunnerDatabase): number {
  return db.transaction(() => {
    let gone = 0;
    for (const item of db.sqlite.query<{ id: string }, []>(`select id from pi_memory_items where source_type='${PROJECT_NOTE_SOURCE}' and disabled=0`).all()) {
      const note = getPiMemoryItem(db, item.id)!;
      const sources = JSON.stringify(noteSources(note));
      const alive = db.sqlite.query(`select 1 from pi_memory_import_candidates c join pi_memory_items m on m.id=c.memory_id
        where c.id in (select value from json_each(?)) and m.disabled=0 limit 1`).get(sources);
      if (alive || userTouched(db, note)) continue;
      updatePiMemoryItem(db, note.id, { disabled: 1 }, { historyReason: SOURCE_GONE });
      db.sqlite.run(`delete from project_note_sources where memory_id in (
        select memory_id from pi_memory_import_candidates where id in (select value from json_each(?)))`, [sources]);
      gone++;
    }
    return gone;
  }).immediate();
}

export function projectNotes(db: RunnerDatabase, projectID: string): PiMemoryItem[] {
  return db.sqlite.query<{ id: string }, [string]>(`select id from pi_memory_items
    where scope='project' and scope_id=? and source_type='${PROJECT_NOTE_SOURCE}' order by created_at, rowid`).all(projectID)
    .map(row => getPiMemoryItem(db, row.id)!);
}

/** 程序自己的改动都带原因；没有原因的改动来自用户。 */
function userTouched(db: RunnerDatabase, item: PiMemoryItem): boolean {
  if (item.pinned || item.authority !== "source_inferred") return true;
  return Boolean(db.sqlite.query(`select 1 from pi_memory_history where memory_id=? and operation<>'create'
    and coalesce(json_extract(correction_json,'$.reason'),'') not in ('${HISTORY_REASON}','${SOURCE_GONE}') limit 1`).get(item.id));
}

export function noteSources(item: Pick<PiMemoryItem, "citation_id">): number[] {
  return item.citation_id.split(",").map(Number).filter(id => Number.isSafeInteger(id) && id > 0);
}

const WHY = "\n为什么：";
const WHEN = "\n什么时候用：";
function noteContent(note: NoteDraft): string {
  return `${note.text}${note.why ? WHY + note.why : ""}${WHEN}${note.when}`;
}
function noteDraft(item: PiMemoryItem): NoteDraft {
  const [head = "", when = ""] = item.content.split(WHEN);
  const [text = "", why = ""] = head.split(WHY);
  return { topic: item.citation_label, text, why, when, sources: noteSources(item) };
}

export function noteSourceRows(db: RunnerDatabase, item: PiMemoryItem) {
  return db.sqlite.query<{ id: number; origin: string; file: string; section: string; content: string; gone: number }, [string]>(`
    select c.id, c.origin, c.file, c.section, c.content, coalesce(m.disabled, 1) as gone from pi_memory_import_candidates c
    left join pi_memory_items m on m.id=c.memory_id where c.id in (select value from json_each(?)) order by c.id`).all(JSON.stringify(noteSources(item)));
}

function preference(db: RunnerDatabase, key: string): string {
  return db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(key)?.value ?? "";
}
function setPreference(db: RunnerDatabase, key: string, value: string, now: Date): void {
  db.sqlite.run(`insert into app_preferences (key,value,updated_at) values (?,?,?)
    on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at`, [key, value, now.toISOString()]);
}
