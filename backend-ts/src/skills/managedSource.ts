import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SkillLibraryError, type SkillImportOrigin, type SkillSource } from "./managedTypes.ts";
import { isImportableSkillPath, isSkillScriptPath } from "./skillKind.ts";
import { bt } from "../i18n/text.ts";

const MAX_FILES = 512;
const MAX_BYTES = 16 * 1024 * 1024;
const SKIP = new Set([".git", "node_modules", ".DS_Store", ".xuanwu-skill.json"]);
/** TD-8 B3：导入的知识型技能单文件 ≤ 256KB，整个技能 ≤ 2MB。 */
export const IMPORT_MAX_FILE_BYTES = 256 * 1024;
export const IMPORT_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
export const IMPORT_AGENTS = [
  "claude",
  "codex",
  "codex-superpowers",
  "codex-plugins",
  "agents",
  "pi",
  "project-claude",
  "project-pi"
] as const;
const SECRET = /^(?:\.env(?:\..*)?|auth\.json|credentials(?:\.(?!md$|txt$)[^.]+)?|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12))$/i;

export function isSecretFileName(name: string): boolean {
  return SECRET.test(name) && name !== ".env.example";
}

export function assertSkillResourcePath(path: string): void {
  if (path.split(/[\\/]/).some(name => SKIP.has(name) || (SECRET.test(name) && name !== ".env.example"))) throw new SkillLibraryError(400, bt("b.skills.managedSource.1"));
}

export function normalizeSkillSource(value: unknown): SkillSource {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SkillLibraryError(400, bt("b.skills.managedSource.2"));
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !["kind", "location", "ref", "subdirectory", "content", "files", "origin"].includes(key))) throw new SkillLibraryError(400, bt("b.skills.managedSource.3"));
  if (!["inline", "local", "git"].includes(String(input.kind))) throw new SkillLibraryError(400, bt("b.skills.managedSource.4"));
  for (const key of ["location", "ref", "subdirectory", "content"]) {
    if (input[key] !== undefined && typeof input[key] !== "string") throw new SkillLibraryError(400, bt("b.skills.managedSource.5", { key }));
  }
  const source = { ...input } as SkillSource;
  if (source.kind === "inline") {
    const imported = source.files !== undefined || source.origin !== undefined;
    const limit = imported ? IMPORT_MAX_FILE_BYTES : 128 * 1024;
    if (!source.content || Buffer.byteLength(source.content) > limit) throw new SkillLibraryError(400, bt("b.skills.managedSource.6", { value: limit / 1024 }));
    if (source.location || source.ref || source.subdirectory) throw new SkillLibraryError(400, bt("b.skills.managedSource.7"));
    if (imported) {
      source.files = normalizeInlineFiles(source.files, Buffer.byteLength(source.content));
      source.origin = normalizeImportOrigin(source.origin);
    }
  } else {
    if (input.files !== undefined || input.origin !== undefined) throw new SkillLibraryError(400, bt("b.skills.managedSource.8"));
    if (!source.location || source.location.length > 4096 || source.content) throw new SkillLibraryError(400, bt("b.skills.managedSource.9"));
    if (source.kind === "local" && (!isAbsolute(source.location) || source.ref)) throw new SkillLibraryError(400, bt("b.skills.managedSource.10"));
    if (source.kind === "git") normalizeGitSource(source);
    if (source.subdirectory) safeSubdirectory(source.subdirectory);
  }
  return source;
}

function normalizeInlineFiles(value: unknown, skillBytes: number): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SkillLibraryError(400, bt("b.skills.managedSource.11"));
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length >= MAX_FILES) throw new SkillLibraryError(400, bt("b.skills.managedSource.12", { MAX_FILES }));
  let total = skillBytes;
  const files: Record<string, string> = {};
  for (const [path, content] of entries.sort(([left], [right]) => left.localeCompare(right))) {
    if (typeof content !== "string") throw new SkillLibraryError(400, bt("b.skills.managedSource.13"));
    if (isAbsolute(path) || path.includes("\\") || path.includes("\0") || path.split("/").length > 12 || !isImportableSkillPath(path) || path === "SKILL.md" || path === "manifest.json" || path.split("/").some(isSecretFileName)) {
      throw new SkillLibraryError(400, bt("b.skills.managedSource.14", { path }));
    }
    const bytes = Buffer.byteLength(content);
    if (bytes > IMPORT_MAX_FILE_BYTES) throw new SkillLibraryError(400, bt("b.skills.managedSource.15", { path }));
    total += bytes;
    if (total > IMPORT_MAX_TOTAL_BYTES) throw new SkillLibraryError(400, bt("b.skills.managedSource.16"));
    files[path] = content;
  }
  return files;
}

function normalizeImportOrigin(value: unknown): SkillImportOrigin | undefined {
  if (value === undefined) return undefined;
  const origin = value as Partial<SkillImportOrigin>;
  if (!origin || typeof origin !== "object" || Object.keys(origin).some(key => !["agent", "path", "digest"].includes(key))
    || !(IMPORT_AGENTS as readonly unknown[]).includes(origin.agent) || typeof origin.path !== "string" || !isAbsolute(origin.path) || origin.path.length > 4096
    || typeof origin.digest !== "string" || !/^[a-f0-9]{64}$/.test(origin.digest)) throw new SkillLibraryError(400, bt("b.skills.managedSource.17"));
  return { agent: origin.agent!, path: origin.path, digest: origin.digest };
}

function normalizeGitSource(source: SkillSource): void {
  let url: URL;
  try { url = new URL(source.location!); } catch { throw new SkillLibraryError(400, bt("b.skills.managedSource.18")); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port) throw new SkillLibraryError(400, bt("b.skills.managedSource.19"));
  // 安装器只允许公共托管站点，避免通过来源 URL 请求本机或内网服务。
  if (!["github.com", "gitlab.com", "bitbucket.org"].includes(url.hostname)) throw new SkillLibraryError(400, bt("b.skills.managedSource.20"));
  let parts: string[];
  try { parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent); }
  catch { throw new SkillLibraryError(400, bt("b.skills.managedSource.21")); }
  if (url.hostname === "github.com" && parts[2] === "tree") {
    source.ref ||= parts[3];
    source.subdirectory ||= parts.slice(4).join("/");
    url.pathname = `/${parts[0]}/${parts[1]}`;
  }
  if (!url.pathname.match(/^\/[\w.-]+\/[\w./-]+$/)) throw new SkillLibraryError(400, bt("b.skills.managedSource.22"));
  if (source.ref && (!/^[\w./-]{1,200}$/.test(source.ref) || source.ref.startsWith("-") || source.ref.includes(".."))) throw new SkillLibraryError(400, bt("b.skills.managedSource.23"));
  source.location = url.toString().replace(/\/$/, "");
}

function safeSubdirectory(value: string): string {
  if (value.length > 1024 || isAbsolute(value) || /[\\\0\r\n*?\[\]]/.test(value) || value.split("/").some(part => part === ".." || part === ".git")) throw new SkillLibraryError(400, bt("b.skills.managedSource.24"));
  return value;
}

export async function stageSkillSource(source: SkillSource, destination: string, scratch: string): Promise<{ digest: string; resolved_ref?: string; files: string[] }> {
  await mkdir(destination, { recursive: true });
  let resolved_ref: string | undefined;
  if (source.kind === "inline") {
    await writeFile(join(destination, "SKILL.md"), source.content!, { flag: "wx", mode: 0o600 });
    for (const [path, content] of Object.entries(source.files ?? {})) {
      const target = resolve(destination, path);
      if (!within(destination, target)) throw new SkillLibraryError(400, bt("b.skills.managedSource.25"));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      // 脚本可执行（技能目录不可变，运行仍经 host_shell 批准）。
      await writeFile(target, content, { flag: "wx", mode: isSkillScriptPath(path) ? 0o700 : 0o600 });
    }
  } else {
    const resolved = await resolveSkillSourceRoot(source, scratch);
    resolved_ref = resolved.resolved_ref;
    await copySkillTree(resolved.directory, destination);
  }
  return { ...await digestSkillTree(destination), resolved_ref };
}

export async function resolveSkillSourceRoot(source: SkillSource, scratch: string, metadataOnly = false): Promise<{ directory: string; resolved_ref?: string }> {
  let origin = source.location!, resolved_ref: string | undefined;
  if (source.kind === "git") {
    origin = join(scratch, "checkout");
    await mkdir(origin, { recursive: true });
    await git(["init", "--quiet", origin]);
    await git(["-C", origin, "remote", "add", "origin", source.location!]);
    await git(["-C", origin, "config", "remote.origin.promisor", "true"]);
    await git(["-C", origin, "config", "remote.origin.partialclonefilter", "blob:none"]);
    await git(["-C", origin, "fetch", "--filter=blob:none", "--depth", "1", "--no-tags", "origin", source.ref || "HEAD"]);
    if (metadataOnly || source.subdirectory) {
      await git(["-C", origin, "sparse-checkout", "set", "--no-cone", "--", metadataOnly ? "**/SKILL.md" : `/${safeSubdirectory(source.subdirectory!).replace(/^\/+|\/+$/g, "")}/`]);
    }
    await git(["-C", origin, "checkout", "--detach", "FETCH_HEAD"]);
    resolved_ref = (await git(["-C", origin, "rev-parse", "HEAD"])).trim();
  }
  const root = await realpath(origin).catch(() => { throw new SkillLibraryError(400, bt("b.skills.managedSource.26")); });
  const directory = await realpath(resolve(root, safeSubdirectory(source.subdirectory || ""))).catch(() => { throw new SkillLibraryError(400, bt("b.skills.managedSource.27")); });
  if (!within(root, directory)) throw new SkillLibraryError(400, bt("b.skills.managedSource.28"));
  return { directory, resolved_ref };
}

async function git(args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "-c", "core.hooksPath=/dev/null", "-c", "http.followRedirects=false", ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, stdout: "pipe", stderr: "pipe"
  });
  const timer = setTimeout(() => proc.kill(), 45_000);
  try {
    const [exit, output] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    if (exit !== 0) throw new SkillLibraryError(400, bt("b.skills.managedSource.29"));
    return output;
  } finally { clearTimeout(timer); }
}

async function copySkillTree(root: string, destination: string): Promise<void> {
  let bytes = 0, count = 0;
  async function walk(from: string, to: string, depth: number): Promise<void> {
    if (depth > 12) throw new SkillLibraryError(400, bt("b.skills.managedSource.30"));
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      if (SECRET.test(entry.name) && entry.name !== ".env.example") throw new SkillLibraryError(400, bt("b.skills.managedSource.31"));
      const source = join(from, entry.name), target = join(to, entry.name);
      const stat = await lstat(source);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new SkillLibraryError(400, bt("b.skills.managedSource.32"));
      if (++count > MAX_FILES) throw new SkillLibraryError(400, bt("b.skills.managedSource.33"));
      if (stat.isDirectory()) { await mkdir(target); await walk(source, target, depth + 1); }
      else {
        bytes += stat.size;
        if (bytes > MAX_BYTES) throw new SkillLibraryError(400, bt("b.skills.managedSource.34"));
        const file = await Bun.file(source).arrayBuffer();
        // 再校验读取大小，拒绝复制过程中增长的文件。
        if (file.byteLength !== stat.size) throw new SkillLibraryError(409, bt("b.skills.managedSource.35"));
        await writeFile(target, Buffer.from(file), { flag: "wx", mode: stat.mode & 0o100 ? 0o700 : 0o600 });
      }
    }
  }
  await walk(root, destination, 0);
}

export async function digestSkillTree(root: string): Promise<{ digest: string; files: string[] }> {
  const hash = createHash("sha256"), files: string[] = [];
  let bytes = 0;
  async function walk(directory: string, depth: number): Promise<void> {
    if (depth > 12) throw new SkillLibraryError(400, bt("b.skills.managedSource.30"));
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name), stat = await lstat(path);
      if (stat.isSymbolicLink()) throw new SkillLibraryError(400, bt("b.skills.managedSource.36"));
      if (stat.isDirectory()) await walk(path, depth + 1);
      else if (stat.isFile()) {
        bytes += stat.size;
        if (bytes > MAX_BYTES || files.length >= MAX_FILES) throw new SkillLibraryError(400, bt("b.skills.managedSource.37"));
        const relativePath = relative(root, path).split(sep).join("/");
        files.push(relativePath);
        hash.update(relativePath).update("\0").update(await readFile(path)).update("\0");
      } else throw new SkillLibraryError(400, bt("b.skills.managedSource.38"));
    }
  }
  await walk(root, 0);
  return { digest: hash.digest("hex"), files };
}

export function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`);
}
