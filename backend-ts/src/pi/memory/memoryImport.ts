// TD-9 第 4.2、4.3 节：导入候选的扫描、忽略与"收进来"。
// 每一条都要用户逐条（或多选）点过才入库，不提供不经筛选的批量入库入口：
// 别的 agent 的记忆里有不少"对它自己的指令"，不经用户确认进库就绕过了铁律。
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiMemoryItemByKey, rememberPiMemoryItem, type PiMemoryItem } from "../../db/repositories/pi.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import { cleanString } from "../../util/values.ts";
import { containsSensitiveMemoryContent, reusableMemoryRejection, USER_IMPORT_SOURCE } from "./memoryPolicy.ts";
import {
  isMemoryImportKind,
  MEMORY_IMPORT_KINDS,
  readMemoryImportSources,
  type MemoryImportOrigin,
  type MemoryImportSourceOptions,
  type MemoryImportSourceResult
} from "./memoryImportSources.ts";

export const MEMORY_IMPORT_STATUSES = ["new", "imported", "ignored", "blocked"] as const;
export type MemoryImportStatus = (typeof MEMORY_IMPORT_STATUSES)[number];

export type MemoryImportCandidate = {
  id: number;
  origin: MemoryImportOrigin;
  file: string;
  section: string;
  content_hash: string;
  content: string;
  suggested_kind: string;
  project_hint: string;
  status: MemoryImportStatus;
  block_reason: string;
  memory_id: string;
  scanned_at: string;
};

export type MemoryImportScanResult = {
  sources: Array<Omit<MemoryImportSourceResult, "items"> & { items: number }>;
  candidates: MemoryImportCandidate[];
  counts: Record<MemoryImportStatus, number>;
};

export class MemoryImportError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// 朱雀 looksSecret 的规则：宁可多拦，拦下的用户改掉源文件再扫。
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /(?:password|passwd|pwd|api[_-]?key|secret|token|密码|口令)\s*(?:[:：=]|是)\s*["'`]?[^\s"'`，。]{6,}/i
];

/** 看着像密钥、密码：朱雀 looksSecret 的规则 + 玄武记忆写入的敏感内容规则（入库时同样会拒绝）。 */
export function memoryImportSecretReason(text: string): string {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return "looks like a secret (key, token or password)";
  if (containsSensitiveMemoryContent(text)) return "memory content contains sensitive data";
  return "";
}

/** 正文归一化（折叠空白）后的 sha256；同一内容在不同文件里哈希相同。 */
export function memoryImportContentHash(content: string): string {
  return createHash("sha256").update(content.replace(/\s+/g, " ").trim()).digest("hex");
}

export function memoryImportKey(origin: MemoryImportOrigin, contentHash: string): string {
  return `import.${origin}.${contentHash.slice(0, 12)}`;
}

/**
 * 重新读一遍源（只读），合并进候选表：
 * - 同一次扫描里同来源、同内容只留第一条（memory_summary 常从 MEMORY.md 摘抄）；
 * - 新出现的内容如果同来源同哈希已被忽略 / 收过，沿用那个决定（"已忽略的同一内容不再出现"）；
 * - 像秘密的标 blocked；
 * - 源里已经没有的 new / blocked 行删掉，imported / ignored 行永久保留。
 */
export function scanMemoryImportCandidates(
  db: RunnerDatabase, options: MemoryImportSourceOptions & { now?: Date } = {}
): MemoryImportScanResult {
  const sources = readMemoryImportSources(options);
  const scannedAt = (options.now ?? new Date()).toISOString();
  db.transaction(() => {
    const seen = new Set<string>();
    // 本次扫描实际见到的行。按 id 判断，不能按 scanned_at：两次扫描落在同一毫秒时时间戳相同，消失的候选会删不掉。
    const touched: number[] = [];
    for (const source of sources) {
      for (const item of source.items) {
        const hash = memoryImportContentHash(item.content);
        const dedupe = `${source.origin}\0${hash}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        const existing = db.sqlite.query<{ id: number }, [string, string, string, string]>(
          "select id from pi_memory_import_candidates where origin=? and file=? and section=? and content_hash=?"
        ).get(source.origin, item.file, item.section, hash);
        if (existing) {
          db.sqlite.run("update pi_memory_import_candidates set scanned_at=?, suggested_kind=?, project_hint=? where id=?",
            [scannedAt, item.kind, item.project, existing.id]);
          touched.push(existing.id);
          continue;
        }
        const decided = db.sqlite.query<{ status: string; memory_id: string }, [string, string]>(
          `select status, memory_id from pi_memory_import_candidates
           where origin=? and content_hash=? and status in ('imported','ignored') order by id limit 1`
        ).get(source.origin, hash);
        const blockReason = decided ? "" : memoryImportSecretReason(item.content);
        const status = decided?.status ?? (blockReason ? "blocked" : "new");
        db.sqlite.run(`insert into pi_memory_import_candidates
          (origin, file, section, content_hash, content, suggested_kind, project_hint, status, block_reason, memory_id, scanned_at)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [source.origin, item.file, item.section, hash, item.content, item.kind, item.project, status, blockReason,
          decided?.memory_id ?? "", scannedAt]);
        touched.push(Number(db.sqlite.query<{ id: number }, []>("select last_insert_rowid() as id").get()!.id));
      }
    }
    // 源里已经没有的待筛选 / 拦下行删掉；用户的决定（imported / ignored）不删。
    db.sqlite.run(`delete from pi_memory_import_candidates where status in ('new','blocked')
      and id not in (select value from json_each(?))`, [JSON.stringify(touched)]);
  }).immediate();
  return {
    sources: sources.map(({ items, ...source }) => ({ ...source, items: items.length })),
    candidates: listMemoryImportCandidates(db, { status: "new" }),
    counts: memoryImportCounts(db)
  };
}

export function listMemoryImportCandidates(db: RunnerDatabase, filter: { status?: string } = {}): MemoryImportCandidate[] {
  const status = cleanString(filter.status);
  if (status && !(MEMORY_IMPORT_STATUSES as readonly string[]).includes(status)) {
    throw new MemoryImportError(400, `status must be one of ${MEMORY_IMPORT_STATUSES.join(", ")}`);
  }
  const rows = status
    ? db.sqlite.query<Record<string, unknown>, [string]>("select * from pi_memory_import_candidates where status=? order by origin, file, id").all(status)
    : db.sqlite.query<Record<string, unknown>, []>("select * from pi_memory_import_candidates order by origin, file, id").all();
  return rows.map(mapCandidate);
}

export function memoryImportCounts(db: RunnerDatabase): Record<MemoryImportStatus, number> {
  const counts = Object.fromEntries(MEMORY_IMPORT_STATUSES.map((status) => [status, 0])) as Record<MemoryImportStatus, number>;
  for (const row of db.sqlite.query<{ status: string; count: number }, []>(
    "select status, count(*) as count from pi_memory_import_candidates group by status"
  ).all()) {
    if ((MEMORY_IMPORT_STATUSES as readonly string[]).includes(row.status)) counts[row.status as MemoryImportStatus] = row.count;
  }
  return counts;
}

export function getMemoryImportCandidate(db: RunnerDatabase, id: number): MemoryImportCandidate | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>("select * from pi_memory_import_candidates where id=?").get(id);
  return row ? mapCandidate(row) : null;
}

/** 忽略：同来源同内容以后扫描都不再作为待筛选出现。已收进来的不能忽略（去记忆页停用或遗忘）。 */
export function ignoreMemoryImportCandidate(db: RunnerDatabase, id: number): MemoryImportCandidate {
  return db.transaction(() => {
    const candidate = mustGetCandidate(db, id);
    if (candidate.status === "imported") throw new MemoryImportError(409, "already imported; disable or forget it on the memory page");
    db.sqlite.run("update pi_memory_import_candidates set status='ignored' where origin=? and content_hash=? and status in ('new','blocked','ignored')",
      [candidate.origin, candidate.content_hash]);
    return mustGetCandidate(db, id);
  }).immediate();
}

export type AcceptMemoryImportInput = {
  /** 收之前改过的正文；不给则用源里的原文。 */
  content?: string;
  /** 收之前改的 kind；不给则用建议的 kind。 */
  kind?: string;
  /** 确认的用户；接口固定为 manual_settings，与记忆页其他写入一致。 */
  authorizedBy: string;
};

/** 收进来：authority=user_explicit（用户逐条确认过），memory_key = import.<origin>.<哈希前 12 位>。 */
export function acceptMemoryImportCandidate(
  db: RunnerDatabase, id: number, input: AcceptMemoryImportInput
): { candidate: MemoryImportCandidate; memory: PiMemoryItem } {
  const candidate = mustGetCandidate(db, id);
  if (candidate.status === "imported") throw new MemoryImportError(409, "candidate is already imported");
  if (candidate.status === "blocked") {
    throw new MemoryImportError(400, `candidate is blocked (${candidate.block_reason}); edit the source file and scan again`);
  }
  if (candidate.status === "ignored") throw new MemoryImportError(409, "candidate is ignored");
  const content = input.content === undefined ? candidate.content : cleanString(input.content);
  if (content === "") throw new MemoryImportError(400, "memory content is required");
  const secret = memoryImportSecretReason(content);
  if (secret) throw new MemoryImportError(400, secret);
  const kind = input.kind === undefined ? candidate.suggested_kind : cleanString(input.kind);
  if (!isMemoryImportKind(kind)) throw new MemoryImportError(400, `kind must be one of ${MEMORY_IMPORT_KINDS.join(", ")}`);
  const authorizedBy = cleanString(input.authorizedBy);
  if (!authorizedBy) throw new MemoryImportError(400, "import requires the confirming user");
  const project = matchProject(db, candidate.project_hint);
  const scope = project ? "project" : "global";
  const scopeID = project?.id ?? "";
  const memoryKey = memoryImportKey(candidate.origin, candidate.content_hash);
  const rejection = reusableMemoryRejection({
    content, kind, memoryKey, scope, confidence: "high", source: USER_IMPORT_SOURCE, userAuthorized: true,
    authority: "user_explicit"
  });
  if (rejection) throw new MemoryImportError(400, rejection);
  const existing = getPiMemoryItemByKey(db, scope, scopeID, memoryKey);
  let memory: PiMemoryItem;
  try {
    memory = rememberPiMemoryItem(db, {
      id: existing?.id ?? crypto.randomUUID(),
      scope, scope_id: scopeID, memory_key: memoryKey, kind, content,
      layer: "long_term", confidence: "high",
      authority: "user_explicit", authorized_by: authorizedBy, authorized_at: new Date().toISOString(),
      source_type: `import:${candidate.origin}`, source_id: String(candidate.id),
      citation_type: "file", citation_id: candidate.file, citation_label: `${originLabel(candidate.origin)} · ${candidate.section}`
    });
  } catch (error) {
    throw new MemoryImportError(400, error instanceof Error ? error.message : String(error));
  }
  db.sqlite.run(`update pi_memory_import_candidates set status='imported', memory_id=?
    where id=? or (origin=? and content_hash=? and status='new')`, [memory.id, candidate.id, candidate.origin, candidate.content_hash]);
  return { candidate: mustGetCandidate(db, id), memory };
}

function originLabel(origin: MemoryImportOrigin): string {
  return origin === "codex" ? "Codex" : "Claude Code";
}

/** project_hint 等于某个玄武项目的工作目录或在其下时取该项目（取最长的匹配）；远程项目不参与。 */
function matchProject(db: RunnerDatabase, hint: string): { id: string; cwd: string } | null {
  const path = trimSlash(cleanString(hint));
  if (!path.startsWith("/")) return null;
  let best: { id: string; cwd: string } | null = null;
  for (const project of listProjects(db)) {
    const cwd = trimSlash(cleanString(project.cwd));
    if (!cwd.startsWith("/")) continue;
    if ((path === cwd || path.startsWith(`${cwd}/`)) && (!best || cwd.length > best.cwd.length)) best = { id: project.id, cwd };
  }
  return best;
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function mustGetCandidate(db: RunnerDatabase, id: number): MemoryImportCandidate {
  const candidate = getMemoryImportCandidate(db, id);
  if (!candidate) throw new MemoryImportError(404, "import candidate not found");
  return candidate;
}

function mapCandidate(row: Record<string, unknown>): MemoryImportCandidate {
  return {
    id: Number(row.id),
    origin: String(row.origin) as MemoryImportOrigin,
    file: String(row.file),
    section: String(row.section ?? ""),
    content_hash: String(row.content_hash),
    content: String(row.content),
    suggested_kind: String(row.suggested_kind),
    project_hint: String(row.project_hint ?? ""),
    status: String(row.status) as MemoryImportStatus,
    block_reason: String(row.block_reason ?? ""),
    memory_id: String(row.memory_id ?? ""),
    scanned_at: String(row.scanned_at)
  };
}
