import type { RunnerDatabase } from "../../db/database.ts";
import type { PiMemoryItem } from "../../db/repositories/pi.ts";
import { parseMemoryExperience } from "./memoryExperience.ts";
import { memoryRank, memoryVerifiedRank, triageTail, usableInTriage } from "./memoryRoles.ts";
import { AGENT_IMPORT_SOURCE, PROJECT_NOTE_SOURCE, containsSensitiveMemoryContent, retrievableMemoryContent, retrievableMemoryKind } from "./memoryPolicy.ts";
import { queryMemoryFts } from "./memoryFts.ts";
import { fuseHybridScore, getMemorySemanticScorer, type MemorySemanticScorer } from "./memoryHybridSearch.ts";

// 利用 scope 索引与跨会话部分索引取有界窗口，不扫描 history。
export const MEMORY_SCAN_LIMIT = 512;
const MEMORY_CANDIDATE_LIMIT = 24;
// 导入的笔记单独开窗口，再多也不会把用户自己的偏好挤出去。
const IMPORT_SCAN_LIMIT = 4096;
const ON_DEMAND_SOURCES = `('${AGENT_IMPORT_SOURCE}','${PROJECT_NOTE_SOURCE}')`;
const MEMORY_SCOPE_LIMIT = 10;
export const MEMORY_TECHNICAL_LIMIT = 3;
const MAX_CONTENT_CHARS = 16384;
const MAX_QUERY_CHARS = 4096;
const MAX_TERMS = 32;

export type MemoryTaskContext = {
  /** 仅 chat / proactive 开启跨会话最近 inbox_chat / person 窗口。 */
  includeRecentSocialMemory?: boolean;
  query?: string;
  taskDescription?: string;
  errorText?: string;
  filePaths?: string[];
  version?: string;
  kind?: string;
  /** 分拣的当前时间；给了就按 memoryRoles.usableInTriage 筛。 */
  triageNow?: Date;
  /** 查询工具用：把导入的工作笔记和项目须知也查一遍，默认不带。 */
  includeImported?: boolean;
  /** 任务开工前挑好的项目须知；给了就只取这几条。 */
  noteIDs?: string[];
  /** 可选覆盖语义打分器（未传时使用全局注册的 MemorySemanticScorer）。 */
  semanticScorer?: MemorySemanticScorer;
};
export type MemoryScope = { scope: string; scopeId?: string };
export type RankedMemory = { item: PiMemoryItem; score: number; reason: string };

// 小型词汇归一化用于候选召回；复杂适用性由同一 Pi 会话再筛选。
const SYNONYMS = [
  ["timeout", "timed out", "deadline exceeded", "etimedout", "超时", "逾时"],
  ["disconnect", "disconnected", "connection lost", "断线", "断连", "连接中断"],
  ["race", "race condition", "竞争", "竞态"],
  ["async", "asynchronous", "异步"],
  ["callback", "回调"],
  ["duplicate response", "write after end", "err_stream_write_after_end", "headers already sent", "重复写入", "重复响应"],
  ["permission denied", "eacces", "权限不足", "无权限"],
  ["out of memory", "oom", "内存不足", "内存耗尽"]
];
const STOP_WORDS = new Set(["the", "a", "an", "is", "in", "on", "to", "for", "of", "and", "or", "when", "only", "with", "still",
  "this", "that", "can", "be", "should", "fix", "error", "issue", "需要", "修复", "问题", "出现", "导致", "仍然", "可能", "执行", "请求",
  // 口语虚词：只靠它们命中的记忆不相关（2026-11-25 #1156 曾因「这个」注入无关放权规则）。
  "这个", "那个", "这些", "那些", "一下", "一个", "什么", "怎么", "为什么", "为啥", "是不是", "有没有", "可以", "现在",
  "然后", "因为", "所以", "如果", "的话", "就是", "还是", "已经", "不是", "没有", "看看", "帮你", "帮我", "我们", "你们"]);
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

export function technicalMemory(item: Pick<PiMemoryItem, "kind" | "authority"> & { content?: string }): boolean {
  return item.authority === "evidence_backed" || ["debugging_pattern", "resolution"].includes(item.kind) ||
    Boolean(item.content && parseMemoryExperience(item.content));
}

export function memoryExpired(item: Pick<PiMemoryItem, "expires_at">, nowISO = new Date().toISOString()): boolean {
  const expiresAt = item.expires_at ? Date.parse(item.expires_at) : Number.NaN;
  return Number.isFinite(expiresAt) && expiresAt <= Date.parse(nowISO);
}

function memoryTaskText(input: MemoryTaskContext): string {
  return [input.query, input.errorText, ...(input.filePaths ?? []).slice(0, 8), input.taskDescription]
    .filter((value): value is string => typeof value === "string").map((value) => value.slice(0, MAX_QUERY_CHARS))
    .join("\n").slice(0, MAX_QUERY_CHARS);
}

function terms(text: string): string[] {
  const lower = text.toLowerCase();
  const aliases = SYNONYMS.filter((group) => group.some((word) => containsTerm(lower, word))).flat();
  const words = lower.match(/[a-z0-9_][a-z0-9_./:-]+|[\p{Script=Han}]{2,}/gu) ?? [];
  const segmented = words.flatMap((word) => /\p{Script=Han}/u.test(word)
    ? Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)) : [word]);
  return [...new Set([...aliases, ...segmented].filter((word) => !STOP_WORDS.has(word)))].slice(0, MAX_TERMS);
}

function matches(text: string, needles: string[]): string[] {
  const lower = text.toLowerCase();
  return needles.filter((word) => containsTerm(lower, word));
}

function containsTerm(text: string, term: string): boolean {
  if (/\p{Script=Han}/u.test(term)) return text.includes(term);
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?=$|[^a-z0-9_])`, "i").test(text);
}

function versionMatches(recorded: string, input: MemoryTaskContext): boolean {
  const current = (input.version || memoryTaskText(input)).toLowerCase();
  const versions = recorded.toLowerCase().match(/\bv?\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.-]+)?\b|\b[a-f0-9]{7,40}\b/g);
  // 非结构化版本说明无法推断兼容范围；要求调用方提供相同版本说明。
  if (!versions?.length) return Boolean(input.version?.trim()) && input.version!.trim().toLowerCase() === recorded.trim().toLowerCase();
  const currentVersions = current.match(/\bv?\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.-]+)?\b|\b[a-f0-9]{7,40}\b/g) ?? [];
  const recordedSet = new Set(versions.map((version) => version.replace(/^v/, "")));
  const currentSet = new Set(currentVersions.map((version) => version.replace(/^v/, "")));
  return recordedSet.size === currentSet.size && [...recordedSet].every((version) => currentSet.has(version));
}

function applicabilityMatches(appliesWhen: string, task: string): boolean {
  const [positive, ...negative] = appliesWhen.split(/(?:不适用(?:于)?|除外|excluding|except|not applicable(?: to)?)/i);
  if (negative.some((clause) => excludedClauseMatches(clause, task))) return false;
  // 版本已单独校验，不能只因版本字面量相同而召回无关经验。
  const anchors = terms(positive).filter((word) => !/\d+\.\d+/.test(word));
  if (anchors.length === 0 || matches(task, anchors).length === 0) return false;
  // 显式否定、反向条件不能仅因词相同而命中。
  let remaining = positive.toLowerCase();
  for (const group of SYNONYMS) {
    if (!group.some((word) => containsTerm(positive.toLowerCase(), word))) continue;
    if (group.some((word) => new RegExp(`(?:no |not |without |非|无|没有|不)[^,;。；\\n]{0,8}${word}`, "i").test(task))) return false;
    if (!group.some((word) => containsTerm(task.toLowerCase(), word))) return false;
    for (const word of [...group].sort((a, b) => b.length - a.length)) remaining = remaining.replaceAll(word, " ");
  }
  const conditions = [...segmenter.segment(remaining)].filter((word) => word.isWordLike)
    .map((word) => word.segment).filter((word) => word.length > 1 && !STOP_WORDS.has(word));
  if (conditions.some((word) => negatedTerm(task, word))) return false;
  // 显式限定仍需满足；普通自然语言只负责召回候选，不要求中英文逐词相等。
  const restrictions = [...remaining.matchAll(/(?:\bonly\b|仅限于?|仅适用于?|只适用于?|仅在)([^,;。；\n]+)/gi)];
  return restrictions.every(([, clause]) => [...segmenter.segment(clause!)].filter((word) => word.isWordLike)
    .map((word) => word.segment).filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    .every((word) => containsTerm(task.toLowerCase(), word)));
}

function excludedClauseMatches(clause: string, task: string): boolean {
  // campaign B 等带单字母/数字的标识必须整体匹配；丢掉 B 会误排除 campaign A。
  const identifiers = clause.match(/\b[a-z][a-z0-9_-]*[ \t]+(?:[a-z]|\d+)\b/gi) ?? [];
  let remaining = clause;
  for (const identifier of identifiers) {
    if (containsTerm(task.toLowerCase().replace(/[ \t]+/g, " "), identifier.toLowerCase().replace(/[ \t]+/g, " "))) return true;
    remaining = remaining.replace(identifier, " ");
  }
  return matches(task, terms(remaining)).length > 0;
}

function negatedTerm(task: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:no |not |without |非|无|没有|不)[^,;。；\\n]{0,8}${escaped}`, "i").test(task);
}

export function rankMemoryCandidates(
  db: RunnerDatabase, scopes: MemoryScope[], input: MemoryTaskContext, projectID?: string,
  filter: (item: PiMemoryItem) => boolean = () => true
) {
  const task = memoryTaskText(input);
  const needles = terms(task);
  const ranked: RankedMemory[] = [];
  let scanned = 0;
  let scanLimited = false;
  const excluded = { ineligible: 0, version_mismatch: 0, applicability_mismatch: 0, unrelated: 0 };
  const nowISO = new Date().toISOString();
  // 旧全局偏好曾用空 scope_id，仍按 runner 全局偏好读取。
  const windows = scopes.flatMap((scope) => scope.scope === "global" && (!scope.scopeId || scope.scopeId === "runner")
    ? [{ scope: "global", scopeId: "runner" }, { scope: "global", scopeId: "" }] : [scope]);
  const onDemand = input.includeImported || Boolean(input.noteIDs);
  const selectedWindows: Array<{ scope: MemoryScope | null; imported: boolean }> = windows.slice(0, MEMORY_SCOPE_LIMIT).flatMap((scope) => [
    ...(input.noteIDs ? [] : [{ scope, imported: false }]), ...(onDemand ? [{ scope, imported: true }] : [])]);
  if (input.includeRecentSocialMemory) selectedWindows.push({ scope: null, imported: false });
  const seen = new Set<string>();
  const ftsHits = task && !input.noteIDs
    ? queryMemoryFts(db, {
      query: task,
      scopes: windows.slice(0, MEMORY_SCOPE_LIMIT),
      includeImported: Boolean(input.includeImported),
      includeRecentSocial: Boolean(input.includeRecentSocialMemory),
      limit: 64
    })
    : [];
  const ftsRankById = new Map(ftsHits.map((hit) => [hit.memory_id, hit.rank]));
  const eligiblePool: Array<{
    item: PiMemoryItem;
    experience: ReturnType<typeof parseMemoryExperience>;
    technical: boolean;
    searchable: string;
    hits: string[];
    keywordScore: number;
    fromFts: boolean;
  }> = [];

  const considerItem = (item: PiMemoryItem & { suppressed: number }, fromSocialWindow: boolean, fromFts: boolean) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    // TD-4 第 6 节：到期记忆不进入检索，但仍保留给记忆页和整理流程。
    if (item.disabled || item.suppressed || !item.content || memoryExpired(item, nowISO) ||
      !retrievableMemoryKind(item.kind) || !retrievableMemoryContent(item.kind, item.content) ||
      containsSensitiveMemoryContent(item.content) || (input.kind && item.kind !== input.kind)) { excluded.ineligible++; return; }
    if (!filter(item) || (input.noteIDs && !input.noteIDs.includes(item.id))) return;
    const experience = parseMemoryExperience(item.content);
    const technical = technicalMemory(item);
    if (technical && (!projectID || item.scope !== "project" || item.scope_id !== projectID ||
      item.confidence === "low" || !experience || !task)) { excluded.ineligible++; return; }
    if (technical && !versionMatches(experience!.version, input)) { excluded.version_mismatch++; return; }
    if (technical && !applicabilityMatches(experience!.applies_when, task)) { excluded.applicability_mismatch++; return; }
    // failed_attempts、验证记录和来源不是正向召回信号。
    const searchable = experience ? `${experience.applies_when}\n${experience.symptom}\n${experience.root_cause}\n${experience.resolution}` : `${item.kind}\n${item.content}`;
    const hits = matches(searchable, needles);
    if (!technical && input.query?.trim() && searchable.toLowerCase().includes(input.query.trim().toLowerCase())) {
      hits.push(input.query.trim().slice(0, 128));
    }
    const keywordScore = hits.length + (experience ? matches(experience.symptom, needles).length * 2 : 0);
    if (fromSocialWindow && hits.length === 0 && !ftsRankById.has(item.id)) { excluded.unrelated++; return; }
    eligiblePool.push({ item, experience, technical, searchable, hits, keywordScore, fromFts });
  };

  for (const { scope, imported } of selectedWindows) {
    const limit = imported ? IMPORT_SCAN_LIMIT : MEMORY_SCAN_LIMIT;
    const sourceSQL = `source_type ${imported ? "in" : "not in"} ${ON_DEMAND_SOURCES}`;
    const windowSQL = scope
      ? `select rowid as memory_rowid from pi_memory_items indexed by idx_pi_memory_scope where scope=? and scope_id=? and ${sourceSQL} order by updated_at desc, rowid desc limit ?`
      : "select rowid as memory_rowid from pi_memory_items indexed by idx_pi_memory_recent_social where scope in ('inbox_chat', 'person') order by updated_at desc, rowid desc limit ?";
    // LIMIT 位于排序/文本匹配之前，查询工作量不随历史条数增长。超出窗口通过元数据明确告知。
    const pool = db.sqlite.query<PiMemoryItem & { suppressed: number }, [string, string, number] | [number]>(`with window as materialized (
      ${windowSQL})
      select m.id, m.scope, m.scope_id, m.kind,
        case when length(m.content)<=${MAX_CONTENT_CHARS} then m.content else '' end as content,
        m.source_type, m.source_id, m.confidence, m.pinned, m.disabled, m.memory_type, m.layer,
        m.authority, m.authorized_by, m.authorized_at, m.memory_key, m.occurrence_count, m.last_seen_at,
        m.expires_at, m.managed_by, m.citation_type, m.citation_id, m.citation_label, m.citation_url, m.revision, m.created_at, m.updated_at,
        exists(select 1 from pi_memory_suppressions s where s.scope=m.scope and s.scope_id=m.scope_id and s.memory_key=m.memory_key) as suppressed
      from window w join pi_memory_items m on m.rowid=w.memory_rowid order by m.updated_at desc, m.rowid desc`)
      .all(...(scope ? [scope.scope, scope.scopeId ?? "runner", limit + 1] as [string, string, number]
        : [limit + 1] as [number]));
    scanLimited ||= pool.length > limit;
    scanned += Math.min(pool.length, limit);
    for (const item of pool.slice(0, limit)) considerItem(item, !scope, false);
  }

  // FTS5 补充召回：把超出 512 条时间窗口但高 BM25 相关的历史老记忆补进候选池。
  const extraFtsIds = ftsHits.map((hit) => hit.memory_id).filter((id) => !seen.has(id));
  if (extraFtsIds.length > 0) {
    const marks = extraFtsIds.map(() => "?").join(",");
    const ftsRows = db.sqlite.query<PiMemoryItem & { suppressed: number }, string[]>(`
      select m.id, m.scope, m.scope_id, m.kind,
        case when length(m.content)<=${MAX_CONTENT_CHARS} then m.content else '' end as content,
        m.source_type, m.source_id, m.confidence, m.pinned, m.disabled, m.memory_type, m.layer,
        m.authority, m.authorized_by, m.authorized_at, m.memory_key, m.occurrence_count, m.last_seen_at,
        m.expires_at, m.managed_by, m.citation_type, m.citation_id, m.citation_label, m.citation_url, m.revision, m.created_at, m.updated_at,
        exists(select 1 from pi_memory_suppressions s where s.scope=m.scope and s.scope_id=m.scope_id and s.memory_key=m.memory_key) as suppressed
      from pi_memory_items m where m.id in (${marks})
    `).all(...extraFtsIds);
    for (const item of ftsRows) considerItem(item, false, true);
  }

  // 可插拔语义打分器（未注册时跳过，保持零额外延迟）。
  const semanticScorer = input.semanticScorer ?? getMemorySemanticScorer();
  const semanticRankById = new Map<string, number>();
  if (semanticScorer && task && eligiblePool.length > 0) {
    const semanticHits = semanticScorer({
      query: task,
      candidates: eligiblePool.map(({ item }) => ({
        id: item.id, content: item.content, kind: item.kind, scope: item.scope, scope_id: item.scope_id
      })),
      limit: MEMORY_CANDIDATE_LIMIT * 2
    }).filter((hit) => Number.isFinite(hit.score) && hit.score > 0)
      .sort((a, b) => b.score - a.score);
    semanticHits.forEach((hit, index) => semanticRankById.set(hit.id, index + 1));
  }

  for (const entry of eligiblePool) {
    const { item, experience, technical, hits, keywordScore } = entry;
    const bm25Rank = ftsRankById.get(item.id);
    const semanticRank = semanticRankById.get(item.id);
    const matchedAny = hits.length > 0 || bm25Rank !== undefined || semanticRank !== undefined;
    if (input.triageNow && !usableInTriage(item, matchedAny ? Math.max(1, hits.length) : 0, input.triageNow)) {
      excluded.unrelated++;
      continue;
    }
    if (task && !matchedAny && (technical || input.query?.trim())) { excluded.unrelated++; continue; }
    if (technical && hits.length === 0) { excluded.unrelated++; continue; }
    const score = fuseHybridScore({ keywordScore, bm25Rank, semanticRank });
    const signals = [
      hits.length ? `task terms ${hits.slice(0, 4).join(", ")}` : "",
      bm25Rank !== undefined ? `bm25#${bm25Rank}` : "",
      semanticRank !== undefined ? `semantic#${semanticRank}` : ""
    ].filter(Boolean);
    ranked.push({
      item,
      score,
      reason: technical
        ? `${signals.join("; ")}; project and version matched; applies_when text overlaps; Pi must verify applicability`
        : signals.length ? `${signals.join("; ")} matched` : ""
    });
  }
  // TD-4 第 8 节：权威等级是首要排序键；同级内非技术记忆在前，再按相关度。
  ranked.sort((a, b) => (input.triageNow ? triageTail(a) - triageTail(b) : 0) || compareRankedMemory(a, b));
  return { candidates: ranked.slice(0, MEMORY_CANDIDATE_LIMIT), scanned, scanLimited, excluded,
    omittedByCandidateLimit: Math.max(0, ranked.length - MEMORY_CANDIDATE_LIMIT) };
}

/** 统一查询跨 scope 合并时沿用同一排序。 */
export function compareRankedMemory(a: RankedMemory, b: RankedMemory): number {
  return memoryRank(a.item) - memoryRank(b.item) ||
    Number(technicalMemory(a.item)) - Number(technicalMemory(b.item)) || b.score - a.score ||
    memoryVerifiedRank(a.item) - memoryVerifiedRank(b.item) || b.item.pinned - a.item.pinned || b.item.updated_at.localeCompare(a.item.updated_at) || a.item.id.localeCompare(b.item.id);
}
