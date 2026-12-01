/**
 * 插件 media 命令（personal-agent-experience 10.4）：宿主把附件 ref 和一个空目录交给插件，插件把文件下到这个目录，
 * 每个文件回一行 `{"type":"file","path":"<相对 out_dir 的路径>"}`。宿主只认 out_dir 里真实存在的普通文件。
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { PluginHost } from "./localPluginHost.ts";
import { runOneShot, type ActionCommand } from "./pluginActions.ts";
import { bt } from "../../i18n/text.ts";

export const MEDIA_TIMEOUT_DEFAULT_MS = 120_000;
const MEDIA_MAX_FILES = 20;

export type MediaResult = { ok: true; files: string[] } | { ok: false; error: string };

export async function runMedia(host: PluginHost, spec: ActionCommand, ref: string, outDir: string): Promise<MediaResult> {
  if (ref.trim() === "") return { ok: false, error: "missing attachment ref" };
  if (!isAbsolute(outDir)) return { ok: false, error: "out_dir must be absolute" };
  const reported: string[] = [];
  const result = await runOneShot(host, spec, `${JSON.stringify({ ref, out_dir: outDir })}\n`, (text) => {
    try {
      const line = JSON.parse(text) as { type?: unknown; path?: unknown };
      if (line?.type === "file" && typeof line.path === "string" && reported.length < MEDIA_MAX_FILES) reported.push(line.path);
    } catch { /* 不是 JSON 的行忽略 */ }
  });
  if (result.timedOut) return { ok: false, error: `media timed out after ${spec.timeoutMs}ms` };
  if (result.exit.error) return { ok: false, error: `media could not start: ${result.exit.error}` };
  if (result.exit.code !== 0) return { ok: false, error: result.stderr.trim().split("\n").at(-1) || `media exited with code ${result.exit.code}` };
  const files = reported.map((path) => insideDir(outDir, path)).filter((path): path is string => path !== null);
  return files.length ? { ok: true, files } : { ok: false, error: bt("b.integrations.sourcePlugins.pluginMedia.1") };
}

/** 插件报回的路径必须落在 out_dir 里（防 ../ 和软链接逃出去），并且是普通文件。返回相对 out_dir 的路径。 */
export function insideDir(outDir: string, path: string): string | null {
  const target = resolve(outDir, path);
  if (!existsSync(target)) return null;
  const real = realpathSync(target);
  const root = realpathSync(outDir);
  const rel = relative(root, real);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || !statSync(real).isFile()) return null;
  return rel;
}

export function mediaFilePath(outDir: string, rel: string): string {
  return join(outDir, rel);
}
