/**
 * TD-7 第 4 节：Soul 存数据库（单行 `pi_soul` + `pi_soul_history`）。
 * 保存带 `expected_revision`，不一致抛 `PiSoulRevisionConflictError`（HTTP 409）；每次保存写历史；回滚产生新 revision。
 * 从未保存过时返回默认模板，revision 为 0。2026-11-11 起允许 Pi 提议修改 Soul，每次经 Action Gate 用户确认后写入。
 */
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../database.ts";
import { createPiActionEvent } from "./actions.ts";
import { cleanString } from "../../../util/values.ts";
import { assertSoulContent, DEFAULT_SOUL } from "../../../pi/soul/soul.ts";

export type PiSoul = {
  content: string;
  revision: number;
  updated_by: string;
  updated_at: string;
  /** 从未保存过，内容是默认模板 */
  is_default: boolean;
};

export type PiSoulHistoryEntry = {
  revision: number;
  content: string;
  updated_by: string;
  updated_at: string;
};

export type PiSoulWriteAudit = {
  actor: string;
  reason?: string;
  source?: string;
};

export class PiSoulRevisionConflictError extends Error {
  constructor(readonly expectedRevision: number, readonly actualRevision: number) {
    super(`soul revision conflict: expected ${expectedRevision}, actual ${actualRevision}`);
    this.name = "PiSoulRevisionConflictError";
  }
}

export class PiSoulHistoryNotFoundError extends Error {
  constructor(readonly revision: number) {
    super(`soul revision ${revision} not found`);
    this.name = "PiSoulHistoryNotFoundError";
  }
}

export function getPiSoul(db: RunnerDatabase): PiSoul {
  const row = db.sqlite.query<Record<string, unknown>, []>(
    "select content, revision, updated_by, updated_at from pi_soul where id=1"
  ).get();
  if (!row) return { content: DEFAULT_SOUL(), revision: 0, updated_by: "", updated_at: "", is_default: true };
  return {
    content: String(row.content ?? ""),
    revision: Number(row.revision),
    updated_by: String(row.updated_by ?? ""),
    updated_at: String(row.updated_at ?? ""),
    is_default: false
  };
}

export function savePiSoul(
  db: RunnerDatabase,
  input: { content: unknown; expected_revision: unknown },
  audit: PiSoulWriteAudit,
  now = new Date()
): PiSoul {
  const content = assertSoulContent(input.content);
  const expected = revisionInput(input.expected_revision, "expected_revision");
  return db.transaction(() => writeSoul(db, content, expected, audit, now, "pi_soul_updated")).immediate();
}

/** 回滚到某个历史版本：内容取该版本，产生新的 revision。 */
export function revertPiSoul(
  db: RunnerDatabase,
  input: { revision: unknown; expected_revision: unknown },
  audit: PiSoulWriteAudit,
  now = new Date()
): PiSoul {
  const target = revisionInput(input.revision, "revision");
  const expected = revisionInput(input.expected_revision, "expected_revision");
  return db.transaction(() => {
    const entry = getPiSoulHistoryEntry(db, target);
    if (!entry) throw new PiSoulHistoryNotFoundError(target);
    return writeSoul(db, entry.content, expected, { ...audit, reason: audit.reason || `revert to revision ${target}` }, now,
      "pi_soul_reverted", target);
  }).immediate();
}

export function listPiSoulHistory(db: RunnerDatabase, limit = 100): PiSoulHistoryEntry[] {
  return db.sqlite.query<Record<string, unknown>, [number]>(
    "select revision, content, updated_by, updated_at from pi_soul_history order by revision desc limit ?"
  ).all(Math.max(1, Math.min(500, Math.floor(limit)))).map(mapHistory);
}

export function getPiSoulHistoryEntry(db: RunnerDatabase, revision: number): PiSoulHistoryEntry | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>(
    "select revision, content, updated_by, updated_at from pi_soul_history where revision=?"
  ).get(revision);
  return row ? mapHistory(row) : null;
}

function writeSoul(
  db: RunnerDatabase,
  content: string,
  expected: number,
  audit: PiSoulWriteAudit,
  now: Date,
  eventType: "pi_soul_updated" | "pi_soul_reverted",
  revertedFrom?: number
): PiSoul {
  const current = getPiSoul(db);
  if (expected !== current.revision) throw new PiSoulRevisionConflictError(expected, current.revision);
  const next = current.revision + 1;
  const actor = cleanString(audit.actor) || "operator";
  const timestamp = now.toISOString();
  if (current.is_default) {
    db.sqlite.run("insert into pi_soul (id, content, revision, updated_by, updated_at) values (1, ?, ?, ?, ?)", [
      content, next, actor, timestamp
    ]);
  } else {
    db.sqlite.run("update pi_soul set content=?, revision=?, updated_by=?, updated_at=? where id=1 and revision=?", [
      content, next, actor, timestamp, current.revision
    ]);
    if (db.sqlite.query<{ changes: number }, []>("select changes() as changes").get()?.changes !== 1) {
      throw new PiSoulRevisionConflictError(expected, getPiSoul(db).revision);
    }
  }
  db.sqlite.run("insert or replace into pi_soul_history (revision, content, updated_by, updated_at) values (?, ?, ?, ?)", [
    next, content, actor, timestamp
  ]);
  createPiActionEvent(db, {
    action_id: `pi-soul:${next}:${crypto.randomUUID()}`,
    actor,
    event_type: eventType,
    reason: cleanString(audit.reason) || "Soul updated",
    // 审计只记长度与哈希，不复制正文。
    payload_json: JSON.stringify({
      schema_version: "xw.pi-soul-audit.v1",
      source: cleanString(audit.source) || "soul_http",
      before_revision: current.revision,
      after_revision: next,
      ...(revertedFrom === undefined ? {} : { reverted_from: revertedFrom }),
      chars: [...content].length,
      sha256: createHash("sha256").update(content).digest("hex")
    }),
    result_json: JSON.stringify({ status: "updated", revision: next })
  });
  return getPiSoul(db);
}

function mapHistory(row: Record<string, unknown>): PiSoulHistoryEntry {
  return {
    revision: Number(row.revision),
    content: String(row.content ?? ""),
    updated_by: String(row.updated_by ?? ""),
    updated_at: String(row.updated_at ?? "")
  };
}

function revisionInput(value: unknown, field: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error(`${field} must be a non-negative integer`);
}
