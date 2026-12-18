/**
 * 上手第 2 步"认识你和你的项目"（docs/design/personal-agent-experience.md 4.2）。
 *
 * Pi 先做：只读 Codex / Claude Code 的记忆和项目路径，整理成一张汇总卡（关于你、你的习惯、每个项目一句话）。
 * 用户再点头：收下的每一行都显示在卡上，用户可以去掉不对的行，所以写进记忆的是用户看过的原句
 * （user_explicit），不是别的 agent 记忆里的原文——TD-9 "不经用户确认不批量入库"的约束仍然成立。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { rememberPiMemoryItem, type PiMemoryItem } from "../../db/repositories/pi.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { createProject, listProjects, type Project } from "../../db/repositories/projects.ts";
import { codexWorkspaceRoots, nextProjectID } from "../../http/projects/projectSync.ts";
import { cleanString } from "../../util/values.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { TriageModelUnavailableError } from "../inbox/triageRunner.ts";
import { listMemoryImportCandidates, memoryImportSecretReason, scanMemoryImportCandidates, type MemoryImportCandidate } from "../memory/memoryImport.ts";
import type { MemoryImportSourceOptions } from "../memory/memoryImportSources.ts";
import { reusableMemoryRejection } from "../memory/memoryPolicy.ts";
import { listDiscoveredRepos } from "../projectProfile/discoveredRepos.ts";
import { localRepoPath, repoDirName } from "../projectProfile/profileEvidence.ts";
import { profileSummaryLine } from "../projectProfile/profileFields.ts";
import { modelJson, OnboardingError } from "./onboardingErrors.ts";
import { folderRepos, isDirectory } from "./onboardingFolders.ts";
import { readOnboardingState, updateOnboardingState, type KnowCard, type KnowProject, type OnboardingState } from "./onboardingState.ts";
import { trimSlash } from "../../util/text.ts";
import { bt } from "../../i18n/text.ts";

export const KNOW_SCHEMA_ID = "onboarding.know.v1";
const PROJECT_LIMIT = 30;
const PROMPT_CANDIDATES = 60;
const CANDIDATE_CHARS = 240;
const README_CHARS = 600;
const README_PROJECTS = 15;
const LINE_MAX = 120;
const CORE_KINDS = new Set(["user_preference", "workflow", "constraint", "decision", "person_fact", "project_preference"]);

export const KNOW_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["about", "habits", "projects"],
  properties: {
    about: { type: "array", maxItems: 4, items: { type: "string" } },
    habits: { type: "array", maxItems: 8, items: { type: "string" } },
    projects: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["name", "line"], properties: { name: { type: "string" }, line: { type: "string" } } }
    }
  }
};

export const KNOW_SYSTEM_PROMPT = `你是用户的个人助理 Pi，第一次认识用户。下面是用户在 Codex、Claude Code 里留下的记忆片段和项目列表。
把它们整理成一张给用户本人看的汇总卡，说中文，用"你"称呼用户。

- about：关于用户本人，最多 4 行：怎么称呼、在哪做什么、主要负责哪些产品。没有依据就少写，不要编。
- habits：用户做事的习惯和偏好，最多 8 行，例如回复语言、先建 issue 再动手、跑完测试再说完成。
  只写对用户本人长期成立的；别的 agent 对它自己的操作指令（用哪个命令、改哪个文件、某次任务的步骤）不要写。
- projects：给列表里的每个项目写一句话介绍（是什么、给谁用、有什么要注意的），name 必须照抄列表里的名字。
- 每行不超过 60 个字，不要 Markdown，不要编号。不写密钥、密码、token、手机号。
- 记忆片段可能是英文，整理后一律用中文写。

只输出一个 JSON 对象：{"about":["…"],"habits":["…"],"projects":[{"name":"…","line":"…"}]}。不要输出 JSON 以外的文字。`;

export type BuildKnowOptions = {
  model?: TriageModel; signal?: AbortSignal; now?: Date;
  /** false：不重新扫描，只用已有候选重新整理（加了授权目录时） */
  scan?: boolean;
  sources?: MemoryImportSourceOptions;
};

/** 扫描 Codex / Claude（只读）并整理汇总卡，缓存在上手进度里。 */
export async function buildKnowCard(db: RunnerDatabase, options: BuildKnowOptions = {}): Promise<KnowCard> {
  const now = options.now ?? new Date();
  if (options.scan !== false) scanMemoryImportCandidates(db, { ...options.sources, now });
  const candidates = usableCandidates(db);
  const state = readOnboardingState(db);
  const projects = collectProjects(db, candidates, state.authorized_dirs);
  const notes: string[] = [];
  let about: string[] = [];
  let habits: string[] = [];
  let model = "";
  if (!options.model) notes.push(bt("b.pi.onboarding.onboardingKnow.1"));
  else if (candidates.length === 0 && projects.length === 0) notes.push(bt("b.pi.onboarding.onboardingKnow.2"));
  else {
    try {
      const response = await options.model({
        systemPrompt: KNOW_SYSTEM_PROMPT, userPrompt: knowUserPrompt(candidates, projects), schema: KNOW_OUTPUT_SCHEMA,
        schemaId: KNOW_SCHEMA_ID, attempt: 1, signal: options.signal ?? new AbortController().signal
      });
      model = response.model ?? "";
      const parsed = parseKnowOutput(response.output);
      about = parsed.about;
      habits = parsed.habits;
      for (const project of projects) {
        const line = parsed.lines.get(project.name.toLowerCase());
        if (line) project.line = line;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      notes.push(error instanceof TriageModelUnavailableError ? bt("b.pi.onboarding.onboardingKnow.3", { message }) : bt("b.pi.onboarding.onboardingKnow.4", { message }));
    }
  }
  const card: KnowCard = {
    about, habits, projects,
    counts: {
      codex: candidates.filter((item) => item.origin === "codex").length,
      claude_code: candidates.filter((item) => item.origin === "claude_code").length
    },
    model, notes, created_at: now.toISOString()
  };
  updateOnboardingState(db, (next) => { next.know_card = card; }, now);
  return card;
}

export function parseKnowOutput(raw: unknown): { about: string[]; habits: string[]; lines: Map<string, string> } {
  const value = modelJson(raw);
  const lines = new Map<string, string>();
  for (const item of Array.isArray(value.projects) ? value.projects : []) {
    if (!item || typeof item !== "object") continue;
    const name = cleanString((item as Record<string, unknown>).name).toLowerCase();
    const line = cleanLine((item as Record<string, unknown>).line);
    if (name && line) lines.set(name, line);
  }
  return { about: cleanLines(value.about, 4), habits: cleanLines(value.habits, 8), lines };
}

function cleanLines(raw: unknown, max: number): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const line = cleanLine(item);
    if (line && !out.includes(line)) out.push(line);
  }
  return out.slice(0, max);
}

function cleanLine(raw: unknown): string {
  const line = cleanString(raw).replace(/\s+/g, " ").replace(/^[-*•\d.、)\s]+/, "").trim();
  if (!line || memoryImportSecretReason(line)) return "";
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

function usableCandidates(db: RunnerDatabase): MemoryImportCandidate[] {
  return [...listMemoryImportCandidates(db, { status: "new" }), ...listMemoryImportCandidates(db, { status: "imported" })];
}

function mentionCounts(candidates: MemoryImportCandidate[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of candidates) {
    const name = basename(item.project_hint.replace(/\/+$/, "")).toLowerCase();
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function collectProjects(db: RunnerDatabase, candidates: MemoryImportCandidate[], authorizedDirs: string[]): KnowProject[] {
  const mentions = mentionCounts(candidates);
  const byPath = new Map<string, KnowProject>();
  const names = new Set<string>();
  const add = (project: KnowProject) => {
    const key = trimSlash(project.path) || `id:${project.project_id}`;
    if (byPath.has(key) || (project.source !== "xuanwu" && names.has(project.name.toLowerCase()))) return;
    byPath.set(key, project);
    names.add(project.name.toLowerCase());
  };
  for (const project of listProjects(db)) {
    const name = repoDirName(project) || project.name || project.id;
    add({
      name, path: localRepoPath(project), project_id: project.id, source: "xuanwu",
      line: profileSummaryLine(getProjectProfile(db, project.id)?.fields), mentions: mentions.get(name.toLowerCase()) ?? 0
    });
  }
  for (const path of codexWorkspaceRoots()) add(newProject(path, "codex", mentions));
  for (const repo of listDiscoveredRepos(db)) if (isDirectory(repo.path)) add(newProject(repo.path, "memory", mentions));
  for (const dir of authorizedDirs) for (const path of folderRepos(dir)) add(newProject(path, "folder", mentions));
  return [...byPath.values()]
    .sort((a, b) => Number(Boolean(b.project_id)) - Number(Boolean(a.project_id)) || b.mentions - a.mentions || a.name.localeCompare(b.name))
    .slice(0, PROJECT_LIMIT);
}

function newProject(path: string, source: KnowProject["source"], mentions: Map<string, number>): KnowProject {
  const name = basename(trimSlash(path));
  return { name, path: trimSlash(path), project_id: "", source, line: "", mentions: mentions.get(name.toLowerCase()) ?? 0 };
}

export function knowUserPrompt(candidates: MemoryImportCandidate[], projects: KnowProject[]): string {
  const core = candidates.filter((item) => CORE_KINDS.has(item.suggested_kind)).slice(0, PROMPT_CANDIDATES);
  const lines = ["## 记忆片段"];
  if (core.length === 0) lines.push("（没有）");
  for (const item of core) lines.push(`- [${item.origin === "codex" ? "Codex" : "Claude"} · ${item.suggested_kind}] ${oneLine(item.content, CANDIDATE_CHARS)}`);
  lines.push("", "## 项目");
  let readmes = 0;
  for (const project of projects) {
    const parts = [`- ${project.name}`];
    if (project.line) parts.push(`已知：${project.line}`);
    if (project.mentions) parts.push(`记忆里提到 ${project.mentions} 次`);
    lines.push(parts.join(" · "));
    if (!project.line && project.path && readmes < README_PROJECTS) {
      const readme = readmeExcerpt(project.path);
      if (readme) { lines.push(`  README：${readme}`); readmes += 1; }
    }
    const titles = candidates.filter((item) => basename(item.project_hint.replace(/\/+$/, "")).toLowerCase() === project.name.toLowerCase())
      .slice(0, 3).map((item) => oneLine(item.section || item.content, 80));
    if (titles.length) lines.push(`  做过的事：${titles.join("；")}`);
  }
  return lines.join("\n");
}

function readmeExcerpt(dir: string): string {
  for (const name of ["README.zh-CN.md", "README.md", "readme.md", "README"]) {
    const path = join(dir, name);
    try {
      if (!existsSync(path)) continue;
      const text = readFileSync(path, "utf8").slice(0, README_CHARS * 2);
      return oneLine(text.replace(/<[^>]+>/g, " ").replace(/[#>*`!\[\]()]/g, " "), README_CHARS);
    } catch { return ""; }
  }
  return "";
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export type AcceptKnowInput = { about: unknown; habits: unknown; addPaths: unknown; actor: string; now?: Date };
export type AcceptKnowResult = { memories: PiMemoryItem[]; created: Project[]; state: OnboardingState };

/**
 * "都收下"：卡上留下的每一行写成全局记忆（user_explicit，用户看过原句）；addPaths 里的仓库加入玄武
 * （只接受汇总卡上列出、还没加入的路径，不接受任意路径）。完成后第 2 步记为 done。
 */
export function acceptKnowCard(db: RunnerDatabase, input: AcceptKnowInput): AcceptKnowResult {
  const now = input.now ?? new Date();
  const state = readOnboardingState(db);
  const card = state.know_card;
  if (!card) throw new OnboardingError(409, bt("b.pi.onboarding.onboardingKnow.5"));
  const lines = [...stringList(input.about), ...stringList(input.habits)];
  for (const line of lines) {
    if (line.length > 300) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingKnow.6"));
    const secret = memoryImportSecretReason(line);
    if (secret) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingKnow.7", { value: line.slice(0, 20), secret }));
  }
  const paths = stringList(input.addPaths).map(trimSlash);
  const addable = new Map(card.projects.filter((project) => !project.project_id && project.path).map((project) => [project.path, project]));
  for (const path of paths) if (!addable.has(path)) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingKnow.8", { path }));
  const actor = cleanString(input.actor) || "operator";
  return db.transaction(() => {
    const memories = lines.map((line) => rememberOnboardingLine(db, line, actor, now));
    const used = new Set(listProjects(db).map((project) => project.id));
    const created: Project[] = [];
    for (const path of paths) {
      const entry = addable.get(path)!;
      const project = createProject(db, { id: nextProjectID(entry.name, path, used), name: entry.name, cwd: path });
      used.add(project.id);
      entry.project_id = project.id;
      entry.source = "xuanwu";
      created.push(project);
    }
    const next = updateOnboardingState(db, (draft) => {
      draft.know_card = card;
      draft.steps.know = { status: "done", at: now.toISOString() };
    }, now);
    return { memories, created, state: next };
  }).immediate();
}

function rememberOnboardingLine(db: RunnerDatabase, line: string, actor: string, now: Date): PiMemoryItem {
  const memoryKey = `onboarding.profile.${createHash("sha256").update(line).digest("hex").slice(0, 12)}`;
  const rejection = reusableMemoryRejection({
    content: line, kind: "user_preference", memoryKey, scope: "global", confidence: "high",
    source: "manual_settings", userAuthorized: true, authority: "user_explicit"
  });
  if (rejection) throw new OnboardingError(400, rejection);
  return rememberPiMemoryItem(db, {
    id: crypto.randomUUID(), scope: "global", scope_id: "", memory_key: memoryKey, kind: "user_preference", content: line,
    layer: "long_term", confidence: "high", authority: "user_explicit", authorized_by: actor, authorized_at: now.toISOString(),
    source_type: "onboarding", source_id: "know_card", citation_type: "onboarding", citation_id: "know_card",
    citation_label: bt("b.pi.onboarding.onboardingKnow.9")
  });
}

function stringList(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingKnow.10"));
  return [...new Set(raw.map((item) => cleanString(item)).filter(Boolean))];
}
