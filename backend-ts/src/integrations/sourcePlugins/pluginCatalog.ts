/**
 * TD-2 7.1 PluginCatalog：发现官方插件（随程序发布，`backend-ts/plugins/<id>/`）与
 * 本地插件（数据目录 `plugins/<id>/`），解析 manifest。只收声明了 `source` 的 v1 manifest。
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isConnectorManifestV1, parseConnectorManifestJson } from "../../pi/intake/connectorManifest.ts";
import type { ConnectorManifestV1 } from "../../pi/intake/connectorManifestV1.ts";
import type { ConnectorSourceSpec } from "../../pi/intake/connectorManifestV1Source.ts";
import type { SourcePluginOrigin } from "../../db/repositories/sourcePlugins.ts";

export const PLUGIN_MANIFEST_FILE = "manifest.json";

/**
 * 随程序发布、但还不对外推荐的官方插件：不在插件列表里出现，已经装上的照常显示和运行。
 * Gmail：还没有通过 Google 审核的公共 OAuth 客户端，用户得自己去 Google Cloud 建，暂不开放。
 */
export const UNLISTED_OFFICIAL_PLUGINS: ReadonlySet<string> = new Set(["gmail"]);

export function isListedPlugin(plugin: Pick<CatalogPlugin, "id" | "origin">, installed: boolean): boolean {
  return installed || plugin.origin !== "catalog" || !UNLISTED_OFFICIAL_PLUGINS.has(plugin.id);
}

export type SourcePluginManifest = ConnectorManifestV1 & { source: ConnectorSourceSpec };

export type CatalogPlugin = {
  id: string;
  version: string;
  origin: SourcePluginOrigin;
  /** 插件目录（绝对路径），也是插件进程的工作目录 */
  dir: string;
  manifest: SourcePluginManifest;
};

export type CatalogDiagnostic = { dir: string; reason: string };
export type CatalogRoot = { dir: string; origin: SourcePluginOrigin };

export class PluginCatalog {
  private readonly plugins = new Map<string, CatalogPlugin>();
  readonly diagnostics: CatalogDiagnostic[] = [];

  constructor(roots: CatalogRoot[]) {
    // 官方目录优先：同 id 的本地插件不能覆盖官方插件。
    const ordered = [...roots].sort((a, b) => originRank(a.origin) - originRank(b.origin));
    for (const root of ordered) this.scan(root);
  }

  get(id: string): CatalogPlugin | undefined {
    return this.plugins.get(id);
  }

  list(): CatalogPlugin[] {
    return [...this.plugins.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  private scan(root: CatalogRoot): void {
    const base = resolve(root.dir);
    if (!existsSync(base)) {
      if (root.origin === "catalog") this.diagnostics.push({ dir: base, reason: "official source plugin directory is missing; reinstall runtime assets" });
      return;
    }
    for (const name of readdirSync(base).sort()) {
      const dir = join(base, name);
      if (!isDirectory(dir)) continue;
      const loaded = loadPluginDir(dir, root.origin);
      if ("reason" in loaded) {
        this.diagnostics.push(loaded);
        continue;
      }
      if (this.plugins.has(loaded.id)) {
        this.diagnostics.push({ dir, reason: `duplicate plugin id ${loaded.id}; ${this.plugins.get(loaded.id)!.origin} plugin wins` });
        continue;
      }
      this.plugins.set(loaded.id, loaded);
    }
  }
}

export function loadPluginDir(dir: string, origin: SourcePluginOrigin): CatalogPlugin | CatalogDiagnostic {
  const file = join(dir, PLUGIN_MANIFEST_FILE);
  if (!existsSync(file)) return { dir, reason: `missing ${PLUGIN_MANIFEST_FILE}` };
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return { dir, reason: `cannot read manifest: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = parseConnectorManifestJson(text);
  if (!parsed.ok) return { dir, reason: parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ") };
  const manifest = parsed.manifest;
  if (!isConnectorManifestV1(manifest) || manifest.source === undefined) {
    return { dir, reason: "not a source plugin (requires pi-cli-connector.v1 with source)" };
  }
  const folder = dir.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (folder !== manifest.id) return { dir, reason: `directory name ${folder} must equal manifest id ${manifest.id}` };
  return {
    id: manifest.id,
    version: manifest.version ?? "0.0.0",
    origin,
    dir: resolve(dir),
    manifest: manifest as SourcePluginManifest
  };
}

/** 源码从仓库读取；编译包从可执行文件旁的独立资源目录读取。 */
export function officialPluginsDir(): string {
  if (import.meta.url.includes("$bunfs") || import.meta.url.includes("~BUN")) {
    return `${process.execPath}.source-plugins`;
  }
  return resolve(import.meta.dir, "../../../plugins");
}

function originRank(origin: SourcePluginOrigin): number {
  return origin === "catalog" ? 0 : 1;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
