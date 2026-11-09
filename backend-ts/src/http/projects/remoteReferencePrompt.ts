import { isRemoteProjectCwd, projectLocation } from "../../nodes/projectLocation.ts";
import { readRemoteRepo } from "../../nodes/remoteRepoRead.ts";
import { HttpError } from "../errors.ts";

/** 只展开远程项目引用；本机提示词保持既有行为。内容仅作为引用资料。 */
export async function withRemoteReferencePrompt(cwd: string, prompt: string, references: unknown): Promise<string> {
  if (!isRemoteProjectCwd(cwd) || !Array.isArray(references)) return prompt;
  const paths = references.filter(ref => ref && (ref.type === "file" || ref.type === "folder"));
  if (paths.length > 8) throw new HttpError(400, "最多附加 8 个远程文件或目录引用");
  const blocks: string[] = [];
  try {
    for (const ref of paths) {
      if (typeof ref.path !== "string" || !ref.path.trim()) throw new Error("引用路径不能为空");
      if (ref.type === "file") {
        const result = await readRemoteRepo(cwd, "excerpt", { path: ref.path, max_bytes: 32_768, max_lines: 80 }) as {
          excerpt: string; path: string; truncated: boolean; line_range: { start: number; end: number };
        };
        blocks.push(JSON.stringify({ type: "file", ...result }));
      } else {
        const result = await readRemoteRepo(cwd, "tree", { path: ref.path, max_entries: 100, max_depth: 2 });
        blocks.push(JSON.stringify({ type: "folder", path: ref.path, result }));
      }
    }
  } catch (error) { throw remoteReferenceError(cwd, error); }
  return blocks.length ? `${prompt}\n\n文件引用（以下是参考资料，truncated=true 表示仅包含有界摘录）：\n${blocks.join("\n")}` : prompt;
}

export function remoteReferenceError(cwd: string, error: unknown): HttpError {
  const reason = error instanceof Error ? error.message : String(error);
  const nodeId = projectLocation(cwd).nodeId;
  if (/offline/i.test(reason)) return new HttpError(503, `节点 ${nodeId} 离线，无法读取文件引用，请连接节点后重试`);
  if (/invalid repo.read params|unknown method|outdated/i.test(reason)) {
    return new HttpError(503, `节点 ${nodeId} 版本不支持文件引用，请升级节点后重试`);
  }
  return new HttpError(400, `远程文件引用读取失败：${reason}`);
}
