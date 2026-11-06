/**
 * 钉钉插件 media（personal-agent-experience 10.4）：stdin 一行 `{ref, out_dir}` → 用 dws 把这条消息的附件下到 out_dir，
 * 每个文件往 stdout 写一行 `{"type":"file","path":"…","name":"…"}`（path 相对 out_dir）。
 *
 * 先按消息 id 取（`dws chat +messages-mget --msg-ids <id> --download-resources --output-dir <dir>`）；取不到文件、
 * 而事件里带了 mediaId 时，再用 `+messages-resource-download` 直接取一次。退出码：0 至少取到一个文件；1 失败。
 */
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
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
  const proc = Bun.spawn(["dws", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) { lastError = dwsErrorSummary(stderr, stdout, code); continue; }
  const files = listFiles(request.outDir);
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
