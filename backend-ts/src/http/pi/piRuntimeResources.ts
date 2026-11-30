import type { ResourceLoader, LoadExtensionsResult, ResourceDiagnostic, PromptTemplate, Skill } from "@earendil-works/pi-coding-agent";
import { pluginCandidates, dedupePackages, hasResources, packageAllowedRoots, packagePaths, extensionFiles, pathAllowed, packageCandidate, PI_RESOURCE_DIR, canonical, within, notAllowedDiagnostic, MAX_AGENT_FILE_BYTES, safeMessage, publicPath, splitFinalSoulPrompt, coreOnlyLoader, resourcePromptSummary } from "./piRuntimePackages.ts";
import { cleanString, unique } from "../../util/values.ts";
import { JEV_SKILL_ID, jevPackage } from "../../skills/jev/config.ts";
import { join, dirname } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { splitTurnContextPrompt } from "../../pi/runtime/turnContextPrompt.ts";
import type { RuntimeSessionInput } from "./piRuntime.ts";
import type { SmokeRuntime } from "../../spikes/piSmokeSupport.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { verifyLibrarySkill } from "../../skills/libraryService.ts";
import { visibleManagedSkills } from "../../skills/managedStore.ts";
import { resolveSkillFile } from "../../skills/registry.ts";
import { libraryRegistryOptions } from "../../skills/libraryContext.ts";
import { jevAvailableForContext } from "../../skills/jev/policy.ts";
import { buildSkillPromptContext } from "../../skills/promptContext.ts";

export type PiRuntimeResourceDiagnostic = {
  code: string;
  message: string;
  resource_type: "agent" | "extension" | "loader" | "prompt" | "skill";
  severity: "warning" | "error";
  source_path: string;
};

export type PiRuntimeResourceSnapshot = {
  counts: { agents: number; diagnostics: number; extensions: number; prompts: number; skills: number };
  diagnostics: PiRuntimeResourceDiagnostic[];
  generation: number;
  loaded: { agents: string[]; extensions: string[]; prompts: string[]; skills: string[] };
  outcome: "loaded" | "fallback";
  sources: string[];
};

export type ControlledPiResourceOptions = {
  agentDir: string;
  allowedSkillIDs: string[];
  cwd: string;
  onSnapshot?: (snapshot: PiRuntimeResourceSnapshot) => void;
  piPackageDir?: string;
  runtimeRoot: string;
  resourceScope?: "core" | "full";
  systemPrompt: string;
  skillPaths?: string[];
  skillLoadDiagnostics?: PiRuntimeResourceDiagnostic[];
};

export type ResourceType = PiRuntimeResourceDiagnostic["resource_type"];

export type ResourceExtensionPaths = Parameters<ResourceLoader["extendResources"]>[0];

export type ResourcePathEntry = NonNullable<ResourceExtensionPaths["skillPaths"]>[number];

export type PiPackageManifest = { extensions: string[]; prompts: string[]; skills: string[] };

export type ResourcePackage = { label: string; manifest?: PiPackageManifest; path: string; wholeRootAllowed: boolean };

export type AllowedRoot = { label: string; path: string; resourceType: ResourceType };

export type Discovery = {
  agents: Array<{ content: string; path: string }>;
  allowedRoots: AllowedRoot[];
  diagnostics: PiRuntimeResourceDiagnostic[];
  extensionPaths: string[];
  packages: ResourcePackage[];
  promptPaths: string[];
  skillPaths: string[];
};

export function discoverResources(options: ControlledPiResourceOptions): Discovery {
  const diagnostics: PiRuntimeResourceDiagnostic[] = [...(options.skillLoadDiagnostics ?? [])];
  const optionalPackage = options.allowedSkillIDs.includes(JEV_SKILL_ID) ? jevPackage() : null;
  const optionalPaths = optionalPackage?.installed ? [optionalPackage.directory] : [];
  const optionalRoots: AllowedRoot[] = optionalPaths.map(path => ({ label: "optional-skill", path, resourceType: "skill" }));
  const registeredPaths = options.skillPaths ?? [];
  const registeredRoots: AllowedRoot[] = registeredPaths.map(path => ({ label: "skill-registry", path, resourceType: "skill" }));
  if (options.resourceScope === "core") {
    return {
      agents: [],
      allowedRoots: optionalRoots,
      diagnostics,
      extensionPaths: [],
      packages: [],
      promptPaths: [],
      skillPaths: optionalPaths
    };
  }
  const candidates: ResourcePackage[] = [
    packageCandidate("builtin", options.runtimeRoot, diagnostics),
    packageCandidate("project", join(options.cwd, PI_RESOURCE_DIR), diagnostics, options.cwd),
    packageCandidate("runtime", options.agentDir, diagnostics),
    packageCandidate("pi-package", cleanString(options.piPackageDir), diagnostics),
    ...pluginCandidates(options, diagnostics)
  ].filter((item): item is ResourcePackage => item.path !== "");
  const packages = dedupePackages(candidates).filter(hasResources);
  const allowedRoots = [...packages.flatMap(packageAllowedRoots), ...optionalRoots, ...registeredRoots];
  const skillPaths = options.skillPaths
    ? [...registeredPaths, ...optionalPaths]
    : [...packages.flatMap((source) => packagePaths(source, "skill", diagnostics)), ...optionalPaths];
  const promptPaths = packages.flatMap((source) => packagePaths(source, "prompt", diagnostics));
  const extensionPaths = packages
    .flatMap((source) => packagePaths(source, "extension", diagnostics))
    .flatMap((path) => extensionFiles(path, allowedRoots, diagnostics));
  const agents = [
    readAgentFile("project-agent", join(options.cwd, "AGENTS.md"), options.cwd, diagnostics),
    readAgentFile("runtime-agent", join(options.agentDir, "AGENTS.md"), options.agentDir, diagnostics)
  ].filter((item): item is { content: string; path: string } => Boolean(item));
  allowedRoots.push(
    { label: "project-agent", path: canonical(options.cwd), resourceType: "agent" },
    { label: "runtime-agent", path: canonical(options.agentDir), resourceType: "agent" }
  );
  return {
    agents,
    allowedRoots,
    diagnostics,
    extensionPaths: unique(extensionPaths),
    packages,
    promptPaths: unique(promptPaths),
    skillPaths: unique(skillPaths)
  };
}

export function readAgentFile(
  label: string,
  path: string,
  allowedRoot: string,
  diagnostics: PiRuntimeResourceDiagnostic[]
): { content: string; path: string } | undefined {
  if (!existsSync(path)) return undefined;
  const resolved = canonical(path);
  if (!within(resolved, canonical(allowedRoot))) {
    diagnostics.push(notAllowedDiagnostic("agent", path, [{ label, path: allowedRoot, resourceType: "agent" }]));
    return undefined;
  }
  try {
    const stat = statSync(resolved);
    if (!stat.isFile() || stat.size > MAX_AGENT_FILE_BYTES) {
      diagnostics.push({
        code: "agent_file_invalid",
        message: stat.size > MAX_AGENT_FILE_BYTES ? "AGENTS.md exceeds the runtime size limit" : "AGENTS.md is not a regular file",
        resource_type: "agent",
        severity: "warning",
        source_path: `${label}:AGENTS.md`
      });
      return undefined;
    }
    return { content: readFileSync(resolved, "utf8"), path: resolved };
  } catch (error) {
    diagnostics.push({
      code: "agent_read_failed",
      message: safeMessage(error, [{ label, path: allowedRoot, resourceType: "agent" }]),
      resource_type: "agent",
      severity: "warning",
      source_path: `${label}:AGENTS.md`
    });
    return undefined;
  }
}

export function sanitizeExtensions(
  base: LoadExtensionsResult,
  diagnostics: PiRuntimeResourceDiagnostic[],
  roots: AllowedRoot[]
): LoadExtensionsResult {
  for (const extension of base.extensions) {
    if (extension.tools.size === 0) continue;
    diagnostics.push({
      code: "extension_tools_blocked",
      message: "Extension-registered LLM tools are blocked until they have a deterministic permission adapter",
      resource_type: "extension",
      severity: "warning",
      source_path: publicPath(extension.path, roots)
    });
    extension.tools.clear();
  }
  for (const registration of base.runtime.pendingProviderRegistrations) {
    diagnostics.push({
      code: "extension_provider_blocked",
      message: `Extension provider registration ${registration.name} is blocked by the runtime resource policy`,
      resource_type: "extension",
      severity: "warning",
      source_path: publicPath(registration.extensionPath, roots)
    });
  }
  base.runtime.pendingProviderRegistrations = [];
  return base;
}

export function resourceDiagnostic(resourceType: "prompt" | "skill", item: ResourceDiagnostic, roots: AllowedRoot[]): PiRuntimeResourceDiagnostic {
  return sdkDiagnostic(`${resourceType}_${item.type}`, resourceType, item.type === "error" ? "error" : "warning", item.path ?? "", item.message, roots);
}

export function sdkDiagnostic(
  code: string,
  resourceType: ResourceType,
  severity: "warning" | "error",
  path: string,
  message: string,
  roots: AllowedRoot[]
): PiRuntimeResourceDiagnostic {
  return {
    code,
    message: safeMessage(message, roots),
    resource_type: resourceType,
    severity,
    source_path: publicPath(path, roots)
  };
}

export function namedPaths(paths: string[], roots: AllowedRoot[]): string[] {
  return sortedNames(paths.map((path) => publicPath(path, roots)));
}

export function sortedNames(values: string[]): string[] {
  return unique(values.map(cleanString).filter(Boolean)).sort();
}

export function sortedDiagnostics(values: PiRuntimeResourceDiagnostic[]): PiRuntimeResourceDiagnostic[] {
  const found = new Map<string, PiRuntimeResourceDiagnostic>();
  for (const value of values) found.set(JSON.stringify(value), value);
  return [...found.values()].sort((left, right) =>
    left.resource_type.localeCompare(right.resource_type) || left.source_path.localeCompare(right.source_path) || left.code.localeCompare(right.code));
}

export function normalizeID(value: string): string {
  return cleanString(value).toLowerCase().replace(/[^a-z0-9_:-]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function createControlledPiResourceLoader(
  sdk: SmokeRuntime,
  options: ControlledPiResourceOptions
): Promise<ResourceLoader & { snapshot(): PiRuntimeResourceSnapshot }> {
  const loader = new ControlledPiResourceLoader(sdk, options);
  await loader.reload();
  return loader;
}

export class ControlledPiResourceLoader implements ResourceLoader {
  private active: ResourceLoader;
  private allowedRoots: AllowedRoot[] = [];
  private baseDiagnostics: PiRuntimeResourceDiagnostic[] = [];
  private generation = 0;
  private outcome: PiRuntimeResourceSnapshot["outcome"] = "loaded";
  private sources: ResourcePackage[] = [];
  private readonly promptParts: { base: string; turn: string; final: string };

  constructor(private readonly sdk: SmokeRuntime, private readonly options: ControlledPiResourceOptions) {
    const soulSplit = splitFinalSoulPrompt(options.systemPrompt);
    // 固定规则做 preamble；本回合上下文和 Soul 放进 addendum，每回合只重发 addendum。
    const turnSplit = splitTurnContextPrompt(soulSplit.base);
    this.promptParts = { base: turnSplit.stable, turn: turnSplit.turn, final: soulSplit.final };
    this.active = coreOnlyLoader(sdk, this.promptParts.base);
  }

  getExtensions(): LoadExtensionsResult { return this.active.getExtensions(); }
  getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] } { return this.active.getSkills(); }
  getPrompts(): { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] } { return this.active.getPrompts(); }
  getThemes() { return this.active.getThemes(); }
  getAgentsFiles() { return this.active.getAgentsFiles(); }
  getSystemPrompt(): string | undefined { return this.active.getSystemPrompt(); }
  getSystemPromptSource() { return this.active.getSystemPromptSource(); }
  getAppendSystemPromptSources() { return this.active.getAppendSystemPromptSources(); }

  getAppendSystemPrompt(): string[] {
    return [
      ...this.active.getAppendSystemPrompt(),
      resourcePromptSummary(this.snapshot()),
      this.promptParts.turn,
      this.promptParts.final,
      this.promptParts.final ? `Current date: ${new Date().toISOString().slice(0, 10)}` : ""
    ].filter(Boolean);
  }

  extendResources(paths: ResourceExtensionPaths): void {
    const diagnostics: PiRuntimeResourceDiagnostic[] = [];
    const filtered = {
      skillPaths: this.filterExtendedPaths(paths.skillPaths, "skill", diagnostics),
      promptPaths: this.filterExtendedPaths(paths.promptPaths, "prompt", diagnostics),
      themePaths: []
    };
    this.baseDiagnostics.push(...diagnostics);
    this.active.extendResources(filtered);
    this.emitSnapshot();
  }

  async reload(): Promise<void> {
    this.generation += 1;
    const discovery = discoverResources(this.options);
    const policyDiagnostics: PiRuntimeResourceDiagnostic[] = [];
    // Drop the previous extension runtime before importing a fresh generation.
    // Keeping both runtimes live can leave the SDK module loader waiting on the
    // prior TypeScript extension instance during an in-process reload.
    this.active = coreOnlyLoader(this.sdk, this.promptParts.base);
    try {
      const candidate = this.defaultLoader(discovery, policyDiagnostics);
      await candidate.reload();
      this.active = candidate;
      this.allowedRoots = discovery.allowedRoots;
      this.baseDiagnostics = [...discovery.diagnostics, ...policyDiagnostics];
      this.sources = discovery.packages;
      this.outcome = "loaded";
    } catch (error) {
      this.active = coreOnlyLoader(this.sdk, this.promptParts.base);
      this.allowedRoots = discovery.allowedRoots;
      this.sources = discovery.packages;
      this.outcome = "fallback";
      this.baseDiagnostics = [...discovery.diagnostics, ...policyDiagnostics, {
        code: "resource_reload_failed",
        message: safeMessage(error, discovery.allowedRoots),
        resource_type: "loader",
        severity: "error",
        source_path: "runtime:resource-loader"
      }];
    }
    this.emitSnapshot();
  }

  snapshot(): PiRuntimeResourceSnapshot {
    const extensions = this.active.getExtensions();
    const prompts = this.active.getPrompts();
    const skills = this.active.getSkills();
    const agents = this.active.getAgentsFiles().agentsFiles;
    const diagnostics = sortedDiagnostics([
      ...this.baseDiagnostics,
      ...extensions.errors.map((item) => sdkDiagnostic("extension_load_failed", "extension", "error", item.path, item.error, this.allowedRoots)),
      ...prompts.diagnostics.map((item) => resourceDiagnostic("prompt", item, this.allowedRoots)),
      ...skills.diagnostics.map((item) => resourceDiagnostic("skill", item, this.allowedRoots))
    ]);
    return {
      counts: {
        agents: agents.length,
        diagnostics: diagnostics.length,
        extensions: extensions.extensions.length,
        prompts: prompts.prompts.length,
        skills: skills.skills.length
      },
      diagnostics,
      generation: this.generation,
      loaded: {
        agents: namedPaths(agents.map((item) => item.path), this.allowedRoots),
        extensions: namedPaths(extensions.extensions.map((item) => item.path), this.allowedRoots),
        prompts: sortedNames(prompts.prompts.map((item) => item.name)),
        skills: sortedNames(skills.skills.map((item) => item.name))
      },
      outcome: this.outcome,
      sources: this.sources.map((source) => source.label).sort()
    };
  }

  private defaultLoader(discovery: Discovery, diagnostics: PiRuntimeResourceDiagnostic[]): ResourceLoader {
    const allowedSkills = new Set(this.options.allowedSkillIDs.map(normalizeID).filter(Boolean));
    const filterPaths = <T>(items: T[], resourceType: ResourceType, pathOf: (item: T) => string): T[] => items.filter((item) => {
      const path = pathOf(item);
      if (pathAllowed(path, resourceType, discovery.allowedRoots)) return true;
      diagnostics.push(notAllowedDiagnostic(resourceType, path, discovery.allowedRoots));
      return false;
    });
    return new this.sdk.pi.DefaultResourceLoader({
      cwd: this.options.cwd,
      agentDir: this.options.agentDir,
      settingsManager: this.sdk.pi.SettingsManager.inMemory(),
      additionalExtensionPaths: discovery.extensionPaths,
      additionalPromptTemplatePaths: discovery.promptPaths,
      additionalSkillPaths: discovery.skillPaths,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: this.promptParts.base,
      appendSystemPromptOverride: () => [],
      agentsFilesOverride: () => ({ agentsFiles: discovery.agents }),
      extensionsOverride: (base) => sanitizeExtensions(
        { ...base, extensions: filterPaths(base.extensions, "extension", (item) => item.path) },
        diagnostics,
        discovery.allowedRoots
      ),
      promptsOverride: (base) => ({
        ...base,
        prompts: filterPaths(base.prompts, "prompt", (item) => item.filePath)
      }),
      skillsOverride: (base) => ({
        diagnostics: base.diagnostics,
        skills: filterPaths(base.skills, "skill", (item) => item.filePath).filter((skill) => {
          if (allowedSkills.has(normalizeID(skill.name))) return true;
          diagnostics.push({
            code: "skill_not_allowlisted",
            message: `Skill ${normalizeID(skill.name) || "unknown"} is not in the effective skill policy`,
            resource_type: "skill",
            severity: "warning",
            source_path: publicPath(skill.filePath, discovery.allowedRoots)
          });
          return false;
        })
      }),
      themesOverride: () => ({ diagnostics: [], themes: [] })
    });
  }

  private filterExtendedPaths(
    entries: ResourcePathEntry[] | undefined,
    resourceType: "prompt" | "skill",
    diagnostics: PiRuntimeResourceDiagnostic[]
  ): ResourcePathEntry[] {
    return (entries ?? []).filter((entry) => {
      if (pathAllowed(entry.path, resourceType, this.allowedRoots)) return true;
      diagnostics.push(notAllowedDiagnostic(resourceType, entry.path, this.allowedRoots));
      return false;
    });
  }

  private emitSnapshot(): void {
    try { this.options.onSnapshot?.(this.snapshot()); } catch (error) {
      console.warn("[pi-runtime] failed to audit resource snapshot:", redactSensitiveText(String(error)));
    }
  }
}

export function recordPiRuntimeResourceSnapshot(
  db: RunnerDatabase,
  input: RuntimeSessionInput,
  projectID: string | undefined,
  snapshot: PiRuntimeResourceSnapshot
): void {
  createPiActionEvent(db, {
    action_id: `resource-loader:${input.conversationID || input.heartbeatID || crypto.randomUUID()}:${snapshot.generation}`,
    actor: "pi_runtime",
    conversation_id: input.conversationID,
    delegation_id: input.delegationID,
    event_type: "runtime_resource_snapshot",
    heartbeat_id: input.heartbeatID,
    issue_id: input.issueID ?? 0,
    payload_json: JSON.stringify(snapshot),
    project_id: projectID,
    reason: snapshot.outcome === "loaded" ? "loaded allowlisted PI runtime resources" : "isolated PI resource failure with core-only fallback"
  });
}

export async function createPiRuntimeResourceLoader(
  sdk: SmokeRuntime,
  db: RunnerDatabase,
  input: RuntimeSessionInput,
  options: Omit<ControlledPiResourceOptions, "allowedSkillIDs" | "onSnapshot">
): Promise<ResourceLoader & { snapshot(): PiRuntimeResourceSnapshot }> {
  const promptProject = input.toolProject ?? input.project;
  const optionalJev = input.promptProfile !== "notification" && input.promptProfile !== "brief" && input.promptProfile !== "memory_reflection" && input.promptProfile !== "inbox_review" && input.promptProfile !== "proactive" && jevAvailableForContext(db, { ...input, projectID: promptProject?.id });
  const resourceScope = input.promptProfile === "chat" || input.promptProfile === "manager_cycle" ? "full" : "core";
  const skillContext = resourceScope === "full"
    ? buildSkillPromptContext(db, { ...input, project: promptProject })
    : { audit: { injected_skill_ids: [], missing_skill_intents: [] } };
  const allowedSkillIDs = unique([
    ...skillContext.audit.injected_skill_ids,
    ...skillContext.audit.missing_skill_intents.filter(id => id !== JEV_SKILL_ID),
    ...(optionalJev ? [JEV_SKILL_ID] : [])
  ]);
  const managed = visibleManagedSkills(dirname(db.path), promptProject?.id);
  const skillLoadDiagnostics: PiRuntimeResourceDiagnostic[] = [];
  const skillPaths = (await Promise.all(allowedSkillIDs.map(async id => {
    const installed = managed.find(item => item.id === id);
    if (installed) {
      try {
        const verified = await verifyLibrarySkill(db, installed.key);
        if (verified.status === "blocked") throw new Error("Skill dependencies unavailable");
      }
      catch {
        skillLoadDiagnostics.push({ code: "installed_skill_invalid", message: `Skill ${id} failed integrity, dependency or SDK validation; run skill_verify for details`, resource_type: "skill", severity: "error", source_path: `installed:${id}` });
        return [];
      }
    }
    const path = resolveSkillFile(id, libraryRegistryOptions(db, promptProject));
    return path ? [path] : [];
  }))).flat();
  return await createControlledPiResourceLoader(sdk, {
    ...options,
    allowedSkillIDs,
    skillPaths,
    skillLoadDiagnostics,
    resourceScope,
    onSnapshot: (snapshot) => recordPiRuntimeResourceSnapshot(db, input, promptProject?.id, snapshot)
  });
}
