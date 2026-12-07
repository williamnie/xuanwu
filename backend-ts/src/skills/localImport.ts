// TD-8 B3：从本机 Claude Code、Codex、Pi 的 skills 目录（只读）筛选导入知识型技能。
// 只复制文字文件（.md/.txt/.yaml/.yml/.json，单文件 ≤ 256KB，整个技能 ≤ 2MB）；脚本、二进制、隐藏文件、符号链接全部丢弃，
// 丢弃清单返回给用户。复制前做秘密扫描，命中的文件拦下，用户改掉源文件后才能导入。
// 带 runtime manifest 的源技能去掉 manifest，作为知识型导入；可执行版本须按 ADR-0058 的流程安装。
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, relative, sep } from "node:path";
import type { RunnerDatabase } from "../db/database.ts";
import { createPiActionEvent } from "../db/repositories/pi.ts";
import { getProject } from "../db/repositories/projects.ts";
import { publicManagedSkill, verifyLibrarySkill } from "./libraryService.ts";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_TOTAL_BYTES, isSecretFileName } from "./managedSource.ts";
import { changeManagedSkill, currentSkillRevision, installManagedSkill, readSkillCatalog } from "./managedStore.ts";
import { SkillLibraryError, type ManagedSkill, type SkillScope } from "./managedTypes.ts";
import { normalizeID, parseFrontMatter } from "./registry.ts";
import { decodeKnowledgeText, isImportableSkillPath, isSkillScriptPath, KNOWLEDGE_TEXT_EXTENSIONS } from "./skillKind.ts";
import { scriptSecretLine } from "./scriptSecretScan.ts";
import { cleanString } from "../util/values.ts";
import { bt } from "../i18n/text.ts";

export type LocalSkillAgent =
  | "claude"
  | "codex"
  | "codex-superpowers"
  | "codex-plugins"
  | "agents"
  | "pi"
  | "project-claude"
  | "project-pi";
export type LocalImportOptions = { home?: string };
type ImportRoot = { agent: LocalSkillAgent; path: string; display: string; scope: SkillScope; project_id: string };
type FileIssue = { path: string; reason: string };
type ImportPlan = {
  directory: string;
  skill?: string;
  files: Record<string, string>;
  dropped: FileIssue[];
  blocked: FileIssue[];
  problems: string[];
  has_runtime_manifest: boolean;
  total_bytes: number;
  digest: string;
  frontMatter: Record<string, unknown>;
};

const MAX_CANDIDATES_PER_ROOT = 200;
const MAX_DEPTH = 6;
const MAX_ENTRIES = 512;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "__pycache__", "venv", ".git"]);
const ALLOWED_HIDDEN_SKILL_ROOT_DIRS = new Set([".system"]);
export const EXECUTABLE_IMPORT_NOTICE = () => (bt("b.skills.localImport.1"));

/** 扫描来源（只读）：~/.claude/skills、~/.codex（含 skills / superpowers / plugins）、~/.agents/skills、~/.pi/agent/skills，以及项目目录下的 .claude/skills 与 .pi/skills。 */
export function localSkillImportRoots(db: RunnerDatabase, projectID: string | undefined, options: LocalImportOptions = {}): ImportRoot[] {
  const home = options.home ?? homedir();
  const customCodexHome = options.home === undefined ? Bun.env.CODEX_HOME?.trim() : "";
  const codexHome = customCodexHome || join(home, ".codex");
  const codexDisplay = customCodexHome || "~/.codex";
  const roots: ImportRoot[] = [
    { agent: "claude", path: join(home, ".claude", "skills"), display: "~/.claude/skills", scope: "instance", project_id: "" },
    { agent: "codex", path: join(codexHome, "skills"), display: `${codexDisplay}/skills`, scope: "instance", project_id: "" },
    { agent: "codex-superpowers", path: join(codexHome, "superpowers", "skills"), display: `${codexDisplay}/superpowers/skills`, scope: "instance", project_id: "" },
    { agent: "codex-plugins", path: join(codexHome, "plugins", "cache"), display: `${codexDisplay}/plugins/cache`, scope: "instance", project_id: "" },
    { agent: "agents", path: join(home, ".agents", "skills"), display: "~/.agents/skills", scope: "instance", project_id: "" },
    { agent: "pi", path: join(home, ".pi", "agent", "skills"), display: "~/.pi/agent/skills", scope: "instance", project_id: "" }
  ];
  if (projectID) {
    const project = getProject(db, projectID);
    if (!project) throw new SkillLibraryError(404, bt("b.skills.localImport.2"));
    if (project.cwd) {
      roots.push(
        { agent: "project-claude", path: join(project.cwd, ".claude", "skills"), display: `${project.name || project.id}/.claude/skills`, scope: "project", project_id: project.id },
        { agent: "project-pi", path: join(project.cwd, ".pi", "skills"), display: `${project.name || project.id}/.pi/skills`, scope: "project", project_id: project.id }
      );
    }
  }
  return roots;
}

export type LocalSkillCategory = "dingtalk" | "dev" | "docs" | "browser" | "ops" | "other";

export async function listLocalSkillImportCandidates(db: RunnerDatabase, input: { project_id?: string }, options: LocalImportOptions = {}) {
  const catalog = readSkillCatalog(dirname(db.path)).skills;
  const roots = localSkillImportRoots(db, input.project_id, options);
  const grouped = new Map<string, Array<{ sourceLabel: string; view: ReturnType<typeof candidateView> }>>();
  let duplicateCount = 0;
  for (const root of roots) {
    for (const name of await skillDirectoryNames(root)) {
      const plan = await buildImportPlan(join(root.path, name));
      if (!plan) continue;
      const view = candidateView(root, name, plan, catalog);
      const id = importID(plan);
      const key = id ? `${root.scope}:${root.project_id}:${id}` : `invalid:${root.scope}:${root.project_id}:${plan.directory}`;
      const list = grouped.get(key) ?? [];
      list.push({ sourceLabel: `${root.display}/${name}`, view });
      grouped.set(key, list);
    }
  }
  const candidates = [];
  for (const group of grouped.values()) {
    const sourcesFound = [...new Set(group.map(item => item.sourceLabel))];
    duplicateCount += Math.max(0, group.length - 1);
    const chosen = pickPreferredCandidate(group);
    candidates.push({ ...chosen.view, sources_found: sourcesFound });
  }
  return {
    candidates,
    duplicate_count: duplicateCount,
    sources: roots.map(root => ({ agent: root.agent, display: root.display, scope: root.scope }))
  };
}

function pickPreferredCandidate<T extends { view: ReturnType<typeof candidateView> }>(group: T[]): T {
  return (
    group.find(item => item.view.origin_matched)
    ?? group.find(item => item.view.status === "update_available")
    ?? group.find(item => item.view.importable)
    ?? group[0]!
  );
}

export async function importLocalSkill(
  db: RunnerDatabase,
  input: { agent: string; name: string; project_id?: string; scope?: SkillScope; enabled?: boolean },
  options: LocalImportOptions = {}
) {
  const root = localSkillImportRoots(db, input.project_id, options).find(item => item.agent === input.agent);
  if (!root) throw new SkillLibraryError(400, input.agent === "project-claude" || input.agent === "project-pi" ? bt("b.skills.localImport.3") : bt("b.skills.localImport.4"));
  if (!(await skillDirectoryNames(root)).includes(input.name)) throw new SkillLibraryError(404, bt("b.skills.localImport.5"));
  const plan = await buildImportPlan(join(root.path, input.name));
  if (!plan) throw new SkillLibraryError(404, bt("b.skills.localImport.5"));
  const scope = root.scope === "project" ? "project" : input.scope ?? "instance";
  const projectID = scope === "project" ? root.project_id || cleanString(input.project_id) : "";
  if (scope === "project") {
    if (!projectID) throw new SkillLibraryError(400, bt("b.skills.localImport.6"));
    if (!getProject(db, projectID)) throw new SkillLibraryError(404, bt("b.skills.localImport.2"));
  }
  if (plan.blocked.length > 0) {
    throw new SkillLibraryError(409, bt("b.skills.localImport.9", { value: plan.blocked.map(item => bt("b.skills.localImport.7", { path: item.path, reason: item.reason })).join(bt("b.skills.localImport.8")) }));
  }
  const id = importID(plan);
  if (plan.problems.length > 0 || !id) throw new SkillLibraryError(400, bt("b.skills.localImport.12", { value: plan.problems.join(bt("b.skills.localImport.10")) || bt("b.skills.localImport.11") }));
  const { "SKILL.md": rawContent, ...files } = plan.files;
  const content = normalizeSkillFrontMatterName(rawContent!, id);
  const source = { kind: "inline" as const, content, files, origin: { agent: root.agent, path: plan.directory, digest: plan.digest } };
  const existing = matchingInstalled(readSkillCatalog(dirname(db.path)).skills, id, scope, projectID);
  let skill: ManagedSkill;
  let operation: "installed" | "updated" | "unchanged";
  if (!existing) {
    skill = await installManagedSkill(dirname(db.path), { id, scope, project_id: projectID, source, enabled: input.enabled ?? true });
    operation = "installed";
  } else {
    const current = currentSkillRevision(existing).source.origin;
    if (!current || current.path !== plan.directory) throw new SkillLibraryError(409, bt("b.skills.localImport.13"));
    if (current.digest === plan.digest) { skill = existing; operation = "unchanged"; }
    else {
      skill = await changeManagedSkill(dirname(db.path), { key: existing.key, expected_revision: existing.revision, operation: "update", source });
      operation = "updated";
    }
  }
  const notices = importNotices(plan);
  createPiActionEvent(db, {
    action_id: `skill-local-import:${crypto.randomUUID()}`,
    actor: "user",
    error: "",
    event_type: "skill_local_imported",
    payload_json: JSON.stringify({ agent: root.agent, name: input.name, scope, project_id: projectID }),
    project_id: projectID,
    reason: "import knowledge skill from local agent directory",
    result_json: JSON.stringify({ id, key: skill.key, operation, file_count: Object.keys(plan.files).length, dropped_count: plan.dropped.length, stripped_runtime_manifest: plan.has_runtime_manifest })
  });
  return {
    operation,
    skill: { ...publicManagedSkill(skill), skill_kind: "knowledge" as const },
    copied_files: Object.keys(plan.files),
    dropped: plan.dropped,
    notices,
    verification: await verifyLibrarySkill(db, skill.key)
  };
}

function candidateView(root: ImportRoot, name: string, plan: ImportPlan, catalog: ManagedSkill[]) {
  const id = importID(plan);
  const installed = id ? matchingInstalled(catalog, id, root.scope, root.project_id) : undefined;
  const origin = installed ? currentSkillRevision(installed).source.origin : undefined;
  const originMatched = Boolean(installed && origin?.path === plan.directory);
  const status = !installed ? "new" : !originMatched ? "imported" : origin?.digest === plan.digest ? "imported" : "update_available";
  const problems = [...plan.problems, ...(id ? [] : [bt("b.skills.localImport.14")])];
  const rawDescription = cleanString(plan.frontMatter.description);
  const resolvedId = id || normalizeID(plan.frontMatter.name) || normalizeID(name);
  const scriptCount = Object.keys(plan.files).filter(isSkillScriptPath).length;
  return {
    agent: root.agent,
    source: root.display,
    name,
    id: resolvedId,
    description: truncate(rawDescription),
    summary: summarizeSkillDescription(rawDescription),
    category: classifySkillCategory(resolvedId, root.agent, rawDescription),
    scope: root.scope,
    project_id: root.project_id,
    file_count: Object.keys(plan.files).length,
    script_count: scriptCount,
    total_bytes: plan.total_bytes,
    status,
    origin_matched: originMatched,
    ...(installed ? { installed_key: installed.key } : {}),
    has_runtime_manifest: plan.has_runtime_manifest,
    notices: importNotices(plan),
    dropped: plan.dropped,
    blocked: plan.blocked,
    problems,
    importable: problems.length === 0 && plan.blocked.length === 0 && status !== "imported"
  };
}

function matchingInstalled(catalog: ManagedSkill[], id: string, scope: SkillScope, projectID: string): ManagedSkill | undefined {
  return catalog.find(item => item.id === id && item.scope === scope && (scope === "instance" || item.project_id === projectID));
}

function importID(plan: ImportPlan): string {
  const name = (cleanString(plan.frontMatter.name) || dirnameName(plan.directory)).toLowerCase();
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64 ? name : "";
}

/** Pi SDK 要求 SKILL.md frontmatter 中的 name 为小写；导入副本时仅规范化大小写，不改源文件。 */
function normalizeSkillFrontMatterName(content: string, id: string): string {
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(content);
  if (!match) return content;
  const replaced = match[2]!.replace(/^(\s*name\s*:\s*)(["']?)([^"'\r\n]+)\2(\s*)$/m, (line, prefix, _quote, raw, suffix) =>
    raw.trim().toLowerCase() === id && raw.trim() !== id ? `${prefix}${id}${suffix}` : line
  );
  return replaced === match[2] ? content : `${match[1]}${replaced}${match[3]}${content.slice(match[0].length)}`;
}

function dirnameName(path: string): string {
  return path.split(/[\\/]+/).at(-1) ?? "";
}

/** 来源根目录下的技能目录（支持嵌套与指向目录的符号链接；除 .system 外跳过隐藏目录）。 */
async function skillDirectoryNames(root: ImportRoot): Promise<string[]> {
  const names: string[] = [];
  const visited = new Set<string>();
  async function walk(current: string, relPrefix: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || names.length >= MAX_CANDIDATES_PER_ROOT) return;
    const real = await realpath(current).catch(() => undefined);
    if (!real || visited.has(real)) return;
    visited.add(real);
    let entries: string[];
    try { entries = await readdir(current); } catch { return; }
    for (const entry of entries.sort()) {
      if (names.length >= MAX_CANDIDATES_PER_ROOT) return;
      if (SKIPPED_DIRECTORIES.has(entry)) continue;
      if (entry.startsWith(".") && !ALLOWED_HIDDEN_SKILL_ROOT_DIRS.has(entry)) continue;
      const full = join(current, entry);
      const info = await stat(full).catch(() => undefined);
      if (!info?.isDirectory()) continue;
      const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
      const skillFile = await lstat(join(full, "SKILL.md")).catch(() => undefined);
      if (skillFile?.isFile()) {
        names.push(rel);
        continue;
      }
      await walk(full, rel, depth + 1);
    }
  }
  await walk(root.path, "", 0);
  return names;
}

async function buildImportPlan(entry: string): Promise<ImportPlan | undefined> {
  const resolved = await realpath(entry).catch(() => undefined);
  if (!resolved) return undefined;
  const directory: string = resolved;
  const skillInfo = await lstat(join(directory, "SKILL.md")).catch(() => undefined);
  if (!skillInfo?.isFile()) return undefined;
  const plan: ImportPlan = { directory, files: {}, dropped: [], blocked: [], problems: [], has_runtime_manifest: false, total_bytes: 0, digest: "", frontMatter: {} };
  let entries = 0;
  async function walk(current: string, depth: number): Promise<void> {
    for (const name of (await readdir(current)).sort()) {
      const path = join(current, name);
      const rel = relative(directory, path).split(sep).join("/");
      if (++entries > MAX_ENTRIES) { plan.problems.push(bt("b.skills.localImport.16", { MAX_ENTRIES })); return; }
      const info = await lstat(path);
      if (name.startsWith(".")) { plan.dropped.push({ path: rel, reason: bt("b.skills.localImport.17") }); continue; }
      if (info.isSymbolicLink()) { plan.dropped.push({ path: rel, reason: bt("b.skills.localImport.18") }); continue; }
      if (info.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(name)) plan.dropped.push({ path: `${rel}/`, reason: bt("b.skills.localImport.19") });
        else if (depth >= MAX_DEPTH) plan.dropped.push({ path: `${rel}/`, reason: bt("b.skills.localImport.20") });
        else await walk(path, depth + 1);
        continue;
      }
      if (!info.isFile()) { plan.dropped.push({ path: rel, reason: bt("b.skills.localImport.21") }); continue; }
      await planFile(plan, path, rel, info.size);
    }
  }
  await walk(directory, 0);
  const skill = plan.files["SKILL.md"];
  if (skill === undefined) plan.problems.push(bt("b.skills.localImport.22"));
  else {
    plan.frontMatter = parseFrontMatter(skill);
    if (!cleanString(plan.frontMatter.description)) plan.problems.push(bt("b.skills.localImport.23"));
  }
  if (plan.total_bytes > IMPORT_MAX_TOTAL_BYTES) plan.problems.push(bt("b.skills.localImport.24"));
  plan.digest = digestPlan(plan.files);
  return plan;
}

/** 导入前后给用户看的说明：带 runtime manifest 的去掉了 manifest；带脚本的说明脚本怎么运行。 */
function importNotices(plan: ImportPlan): string[] {
  const scripts = Object.keys(plan.files).filter(isSkillScriptPath).length;
  return [
    ...(plan.has_runtime_manifest ? [EXECUTABLE_IMPORT_NOTICE()] : []),
    ...(scripts ? [bt("b.skills.localImport.25", { scripts })] : [])
  ];
}

async function planFile(plan: ImportPlan, path: string, rel: string, size: number): Promise<void> {
  const extension = extname(rel).toLowerCase();
  if (rel === "manifest.json") { plan.has_runtime_manifest = true; plan.dropped.push({ path: rel, reason: bt("b.skills.localImport.26") }); return; }
  // ADR-XW-0101：脚本与 LICENSE / NOTICE 随技能一起导入（仍要求是文字、过秘密扫描）；运行时经 host_shell，非只读命令要批准。
  if (!KNOWLEDGE_TEXT_EXTENSIONS.has(extension) && !isImportableSkillPath(rel)) { plan.dropped.push({ path: rel, reason: bt("b.skills.localImport.27") }); return; }
  if (size > IMPORT_MAX_FILE_BYTES) { plan.dropped.push({ path: rel, reason: bt("b.skills.localImport.28") }); return; }
  const text = decodeKnowledgeText(await readFile(path));
  if (text === undefined) { plan.dropped.push({ path: rel, reason: bt("b.skills.localImport.27") }); return; }
  const name = rel.split("/").at(-1)!;
  const secret = isSecretFileName(name) ? bt("b.skills.localImport.29") : scriptSecretLine(text);
  if (secret) { plan.blocked.push({ path: rel, reason: secret }); return; }
  plan.files[rel] = text;
  plan.total_bytes += Buffer.byteLength(text);
}

function digestPlan(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const path of Object.keys(files).sort()) hash.update(path).update("\0").update(files[path]!).update("\0");
  return hash.digest("hex");
}

function truncate(value: string): string {
  return value.length > 300 ? `${value.slice(0, 297)}...` : value;
}

/** 提炼给人看的一句话用途说明：去掉写给模型看的触发词、路由边界与命令前缀尾巴。 */
export function summarizeSkillDescription(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const cutPatterns = [
    /\s*(?:Use when|Use this when|Trigger when|Do not use|Don't use|Default to|Prefer |Also use for|中文触发|触发词包括|不做|命令前缀|前缀：|CLI 契约评审|适用场景包括)/i
  ];
  let head = cleaned;
  for (const pattern of cutPatterns) {
    const match = pattern.exec(head);
    if (match && match.index > 6) head = head.slice(0, match.index).trim();
  }
  // 保留第一句（中文句号或英文句号+空格），若过短再补第二句。
  const firstBreak = head.search(/。(?!$)|\.\s+/);
  if (firstBreak >= 12) head = head.slice(0, firstBreak + 1).trim();
  head = head.replace(/[；;，,：:\s]+$/, "");
  return head.length > 110 ? `${head.slice(0, 107)}...` : head;
}

/** 按技能 ID、来源与说明自动归类，方便前端分组浏览与按组勾选。 */
export function classifySkillCategory(id: string, agent: LocalSkillAgent, description: string): LocalSkillCategory {
  const lowerId = id.toLowerCase();
  const text = `${lowerId} ${description.toLowerCase()}`;
  if (lowerId.startsWith("dingtalk-") || text.includes("钉钉") || text.includes("dingtalk")) return "dingtalk";
  if (/(?:chrome|browser|playwright|iphone|ios|web-access)/.test(lowerId)) return "browser";
  if (
    agent === "codex-superpowers"
    || /(?:xuanwu|figma|frontend|react|vercel|github|yeet|review|debug|plan|test-driven|worktree|skill-creator|skill-installer|plugin|babysit|seagull|subagent|brainstorm|verification)/.test(lowerId)
  ) return "dev";
  if (/(?:notion|pdf|presentation|spreadsheet|artifact-template|template|page|site|visualize|doc|write|language-|story|pet)/.test(lowerId)) return "docs";
  if (/(?:sing-box|vps|deploy|payment|log|account|ocs|openai-docs|imagegen|aquarium|ikaga|douyin|statusline)/.test(lowerId)) return "ops";
  return "other";
}
