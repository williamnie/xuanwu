/**
 * 钉钉插件 media（personal-agent-experience 10.4）：stdin 一行 `{ref, out_dir}` → 用 dws 把这条消息的附件下到 out_dir，
 * 每个文件往 stdout 写一行 `{"type":"file","path":"…","name":"…"}`（path 相对 out_dir）。
 *
 * 先按消息 id 取（`dws chat +messages-mget --msg-ids <id> --download-resources --output-dir <dir>`）；取不到文件、
 * 而事件里带了 mediaId 时，再用 `+messages-resource-download` 直接取一次。退出码：0 至少取到一个文件；1 失败。
 */
import { mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { dwsErrorSummary, mediaArgs, parseMediaRequest } from "./map.ts";

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let request: ReturnType<typeof parseMediaRequest>;
try {
  request = parseMediaRequest(input.split("\n")[0] ?? "");
} catch (caught) {
  process.stderr.write(`dingtalk media: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}
mkdirSync(request.outDir, { recursive: true });

let lastError = "";
for (const args of mediaArgs(request)) {
  // macOS 的 /var、/tmp 是别名。让子进程的逻辑工作目录和传入的路径一致，文件仍按真实路径校验。
  const proc = Bun.spawn(["dws", ...args], { cwd: request.outDir, env: { ...process.env, PWD: resolve(request.outDir) }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) { lastError = dwsErrorSummary(stderr, stdout, code); continue; }
  const files = downloadedFiles(stdout, request.outDir) ?? listFiles(request.outDir);
  if (files.length === 0) { lastError = "dws 没有下载到文件"; continue; }
  for (const path of files) process.stdout.write(`${JSON.stringify({ type: "file", path: relative(request.outDir, path), name: path.split("/").at(-1) ?? "" })}\n`);
  process.exit(0);
}
process.stderr.write(`${lastError || "取不到附件"}\n`);
process.exit(1);

function listFiles(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string, depth: number) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory() && depth < 3) walk(path, depth + 1);
      else if (entry.isFile() && !entry.name.startsWith(".") && !/ledger|manifest/i.test(entry.name)) found.push(path);
    }
  };
  walk(dir, 0);
  return found.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

/** localPath 存在时只认返回的文件；拒绝越界（包括符号链接），不回退到其他文件。 */
function downloadedFiles(stdout: string, outDir: string): string[] | null {
  let output;
  try { output = JSON.parse(stdout); } catch { return null; }
  const downloads = output?.resourceDownloads?.downloads;
  if (!Array.isArray(downloads) || !downloads.some((item) => item && typeof item === "object" && "localPath" in item)) return null;
  const root = resolve(outDir);
  const realRoot = realpathSync(root);
  const inside = (path: string, base = root) => {
    const rel = relative(base, path);
    return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
  };
  return [...new Set(downloads.flatMap((item): string[] => {
    if (typeof item?.localPath !== "string" || !item.localPath) return [];
    const path = resolve(root, item.localPath);
    try {
      return inside(path) && inside(realpathSync(path), realRoot) && statSync(path).isFile() ? [path] : [];
    } catch { return []; }
  }))];
}
