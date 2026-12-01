import { loadSkillsFromDir, VERSION } from "@earendil-works/pi-coding-agent";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { RunnerDatabase } from "../db/database.ts";
import { getProject, type Project } from "../db/repositories/projects.ts";
import { loadAssistantToolRegistrySnapshot } from "../pi/tools/toolRegistrySnapshot.ts";
import { libraryRegistryOptions, managedSkillPolicy } from "./libraryContext.ts";
import { readSkillRegistry, resolveSkillEntry } from "./registry.ts";
import { currentSkillRevision, readSkillCatalog, revisionPath, validateManagedSkill, visibleManagedSkills } from "./managedStore.ts";
import { assertSkillResourcePath, within } from "./managedSource.ts";
import { SkillLibraryError, type ManagedSkill } from "./managedTypes.ts";
import { buildSkillPromptContext } from "./promptContext.ts";
import { hasBuiltinSkillHandler } from "./runtime.ts";
import { readSkillRuntimeManifest } from "./runtimeManifest.ts";
import { decodeKnowledgeText, isKnowledgeTextPath, skillKindOf, type SkillKind } from "./skillKind.ts";
import { bt } from "../i18n/text.ts";

export function libraryProject(db: RunnerDatabase, projectID?: string): Project | undefined {
  if (!projectID) return undefined;
  const project = getProject(db, projectID);
  if (!project) throw new SkillLibraryError(404, bt("b.skills.libraryService.1"));
  return project;
}

function libraryTools(db: RunnerDatabase) {
  return loadAssistantToolRegistrySnapshot(db).tools.map(tool => ({
    aliases: typeof tool.metadata?.capability_id === "string" ? [tool.metadata.capability_id] : [],
    name: tool.name, permission: tool.permission, provider_id: tool.provider_id
  }));
}

export function listSkillLibrary(db: RunnerDatabase, projectID?: string) {
  const project = libraryProject(db, projectID), stateDir = dirname(db.path);
  const catalog = readSkillCatalog(stateDir);
  const registry = readSkillRegistry({ ...libraryRegistryOptions(db, project), availableTools: libraryTools(db) });
  const installed = visibleManagedSkills(stateDir, projectID);
  const authorized = new Set(buildSkillPromptContext(db, { project }).audit.authorized_skill_ids);
  return {
    generation: catalog.generation,
    pi_version: VERSION,
    project_id: projectID || "",
    installed: installed.map(item => ({ ...publicManagedSkill(item), skill_kind: managedSkillKind(stateDir, item), effective_enabled: item.enabled && authorized.has(item.id) && installed.find(candidate => candidate.id === item.id)?.key === item.key })),
    discovered: registry.items.map(({ instructions: _instructions, ...item }) => item),
    diagnostics: registry.diagnostics,
    supported_sources: ["git", "local", "inline"]
  };
}

export function publicManagedSkill(skill: ManagedSkill) {
  const current = currentSkillRevision(skill);
  return {
    key: skill.key, id: skill.id, scope: skill.scope, project_id: skill.project_id,
    enabled: skill.enabled, revision: skill.revision, digest: current.digest,
    ...(skill.cleanup_pending ? { cleanup_pending: true } : {}),
    source: publicSource(current.source), resolved_ref: current.resolved_ref || "", installed_at: current.installed_at,
    revisions: skill.revisions.map(item => ({ revision: item.revision, digest: item.digest, installed_at: item.installed_at, source: publicSource(item.source), resolved_ref: item.resolved_ref || "" }))
  };
}

function publicSource(source: ManagedSkill["revisions"][number]["source"]) {
  const { content: _content, files: _files, ...publicFields } = source;
  return publicFields;
}

/** 托管技能的类别：看当前版本目录里是否有有效 runtime manifest（与 registry 的推导一致）。 */
export function managedSkillKind(stateDir: string, skill: ManagedSkill): SkillKind {
  try {
    const directory = revisionPath(stateDir, currentSkillRevision(skill));
    return skillKindOf(readSkillRuntimeManifest({ manifestPath: join(directory, "manifest.json"), publicPath: path => path }, []));
  } catch { return "knowledge"; }
}

export function requireManagedSkill(db: RunnerDatabase, key: string): ManagedSkill {
  const skill = readSkillCatalog(dirname(db.path)).skills.find(item => item.key === key);
  if (!skill) throw new SkillLibraryError(404, bt("b.skills.libraryService.2"));
  return skill;
}

export async function verifyLibrarySkill(db: RunnerDatabase, key: string) {
  const skill = requireManagedSkill(db, key);
  let validated;
  try { validated = await validateManagedSkill(dirname(db.path), skill); }
  catch (error) {
    return { id: skill.id, key: skill.key, revision: skill.revision, status: "blocked", checks: { integrity: false, metadata: false, sdk_load: false, tools: false },
      diagnostics: [{ code: "validation_failed", message: error instanceof SkillLibraryError ? error.message : bt("b.skills.libraryService.3") }], files: [], scripts: [], execution: "unavailable", execution_verified: false,
      note: bt("b.skills.libraryService.4") };
  }
  const loaded = loadSkillsFromDir({ dir: validated.directory, source: "xuanwu-library" });
  const registry = readSkillRegistry({ roots: [{ label: "installed", path: validated.directory }], availableTools: libraryTools(db) });
  const diagnostics = [...registry.diagnostics, ...loaded.diagnostics.map(item => ({ code: `sdk_${item.type}`, message: item.message }))];
  if (validated.metadata.kind === "domain" && !validated.metadata.execution) diagnostics.push({ code: "manifest_only", message: bt("b.skills.libraryService.5") });
  if (validated.metadata.execution && !hasBuiltinSkillHandler(validated.metadata.execution.handler)) diagnostics.push({ code: "handler_not_allowed", message: bt("b.skills.libraryService.6") });
  const valid = loaded.skills.some(item => item.name === skill.id) && diagnostics.length === 0;
  return {
    id: skill.id, key: skill.key, revision: skill.revision,
    status: !valid ? "blocked" : skill.enabled ? "ready" : "disabled",
    checks: { integrity: true, metadata: true, sdk_load: loaded.skills.some(item => item.name === skill.id), tools: registry.diagnostics.every(item => item.code !== "missing_tool" && item.code !== "permission_conflict") },
    diagnostics,
    files: validated.files,
    scripts: validated.files.filter(file => file.startsWith("scripts/")),
    execution: validated.metadata.execution ? "registered_handler" : "instructions",
    execution_verified: false,
    note: bt("b.skills.libraryService.7")
  };
}

export async function readLibrarySkillResource(db: RunnerDatabase, id: string, file = "SKILL.md", project?: Project) {
  assertSkillResourcePath(file);
  const managed = visibleManagedSkills(dirname(db.path), project?.id).find(item => item.id === id);
  if (managed) {
    if (!managed.enabled) throw new SkillLibraryError(409, bt("b.skills.libraryService.8"));
    const verified = await verifyLibrarySkill(db, managed.key);
    if (verified.status === "blocked") throw new SkillLibraryError(409, bt("b.skills.libraryService.10", { value: verified.diagnostics.map(item => item.message).join(bt("b.skills.libraryService.9")) }));
  }
  const entry = resolveSkillEntry(id, libraryRegistryOptions(db, project));
  if (!entry) throw new SkillLibraryError(404, bt("b.skills.libraryService.11"));
  const kind = entry.metadata.skill_kind;
  const root = await realpath(dirname(entry.file));
  // 先按字面路径判越界，不存在的越界路径也报 400 而不是 404。
  if (!within(root, resolve(root, file))) throw new SkillLibraryError(400, bt("b.skills.libraryService.12"));
  // TD-8 B3：知识型技能只是说明书，只能读目录内的文字文件。
  if (kind === "knowledge" && !isKnowledgeTextPath(file)) throw new SkillLibraryError(400, bt("b.skills.libraryService.13"));
  const path = await realpath(resolve(root, file)).catch(() => { throw new SkillLibraryError(404, bt("b.skills.libraryService.14")); });
  if (!within(root, path)) throw new SkillLibraryError(400, bt("b.skills.libraryService.12"));
  const info = await stat(path);
  if (!info.isFile() || info.size > 128 * 1024) throw new SkillLibraryError(400, bt("b.skills.libraryService.15"));
  const bytes = await readFile(path);
  const content = kind === "knowledge" ? decodeKnowledgeText(bytes) : bytes.toString("utf8");
  if (content === undefined || content.includes("\0")) throw new SkillLibraryError(400, bt("b.skills.libraryService.16"));
  return { id, file, content, skill_kind: kind, base_directory: root, revision: managed?.revision || "", enabled: !managedSkillPolicy(db, project?.id).disabled.includes(id) };
}
