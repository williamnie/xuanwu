import { constants } from "node:fs";
import { lstat, open, readlink, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NodeCommandHandler } from "./agent.model.ts";
import { isWithin } from "./agent.handlers.ts";
import { nodeGitHandlers, type NodeGitRunResult } from "./nodeGit.ts";

export type DeliveryFile = { path: string; mode: "100644" | "100755" | "120000"; content: string | null };
export type NodeDeliveryFilesParams = { path: string; paths: string[]; baseline: string };

const MAX_FILES = 100;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

/** 只返回 Git 改动列表中的文件快照；符号链接返回链接文本，不读取其目标。 */
export const nodeDeliveryFilesHandlers: Record<string, NodeCommandHandler> = {
  "workspace.readFiles": async (params, agent): Promise<DeliveryFile[]> => {
    const input = params as Partial<NodeDeliveryFilesParams> | null;
    if (typeof input?.path !== "string" || typeof input.baseline !== "string"
      || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(input.baseline) || !Array.isArray(input.paths)) {
      throw new Error("invalid workspace.readFiles params");
    }
    if (!input.paths.length || input.paths.length > MAX_FILES || new Set(input.paths).size !== input.paths.length) {
      throw new Error("GitHub automatic delivery requires 1 to 100 distinct files");
    }
    for (const path of input.paths) assertDeliveryPath(path);
    const root = await agent.resolveAllowedPath(input.path);
    const git = async (args: string[]) => {
      const result = await nodeGitHandlers["git.run"]!({ path: root, args, stdoutLimit: 1024 * 1024 }, agent) as NodeGitRunResult;
      if (result.status !== 0) throw new Error("Cannot read Git delivery file list");
      return Buffer.from(result.stdout, "base64").toString("utf8");
    };
    if (await realpath((await git(["rev-parse", "--show-toplevel"])).trim()) !== root) {
      throw new Error("Delivery path must be the repository root");
    }
    const changed = new Set((await git([
      "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", input.baseline, "--"
    ])).split("\0").filter(Boolean));
    const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=no", "--"]);
    for (const field of status.split("\0").filter(Boolean)) changed.add(field.slice(3));
    if (input.paths.some(path => !changed.has(path))) throw new Error("Delivery path is not in the Git changed file list");

    const files: DeliveryFile[] = [];
    let totalBytes = 0;
    for (const path of input.paths) {
      const full = join(root, path);
      await assertParentWithinRoot(root, dirname(full));
      const metadata = await lstat(full).catch(missingFile);
      if (!metadata) {
        files.push({ path, mode: "100644", content: null });
        continue;
      }
      let content: Buffer;
      let mode: DeliveryFile["mode"];
      if (metadata.isSymbolicLink()) {
        content = Buffer.from(await readlink(full));
        mode = "120000";
      } else {
        if (!metadata.isFile() || metadata.size > MAX_FILE_BYTES) throw new Error("Delivery supports regular files up to 1 MiB");
        // 不跟随检查后被替换的链接；非阻塞打开避免特殊文件替换造成挂起。
        const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const opened = await file.stat();
          if (!opened.isFile() || opened.size > MAX_FILE_BYTES) throw new Error("Delivery supports regular files up to 1 MiB");
          if (opened.dev !== metadata.dev || opened.ino !== metadata.ino) throw new Error("Delivery file changed while reading");
          await assertParentWithinRoot(root, dirname(full));
          // 固定缓冲区，即使文件在读取时增长也不会突破内存与传输上限。
          const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
          let length = 0;
          while (length < buffer.length) {
            const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
          }
          content = buffer.subarray(0, length);
          mode = opened.mode & 0o111 ? "100755" : "100644";
        } finally {
          await file.close();
        }
      }
      await assertParentWithinRoot(root, dirname(full));
      if (content.length > MAX_FILE_BYTES) throw new Error("Delivery supports files up to 1 MiB");
      totalBytes += content.length;
      if (totalBytes > MAX_TOTAL_BYTES) throw new Error("GitHub automatic delivery is limited to 4 MiB");
      files.push({ path, mode, content: content.toString("base64") });
    }
    return files;
  }
};

function assertDeliveryPath(path: unknown): asserts path is string {
  if (typeof path !== "string" || !path || path.length > 4096 || /[\\\0]/.test(path)
    || path.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
    || /^[a-z]:/i.test(path)
    || /(^|\/)(\.env(?:\..*)?|credentials(?:\..*)?|id_rsa|id_ed25519)$/i.test(path)) {
    throw new Error("GitHub delivery path is unsafe");
  }
}

async function assertParentWithinRoot(root: string, parent: string): Promise<void> {
  // 整个目录被删除时向上找到现存父目录，仍可交付 Git 记录的删除项。
  const resolved = await realpath(parent).catch(missingFile);
  if (resolved) {
    if (!isWithin(root, resolved)) throw new Error("GitHub delivery path escapes repository");
    if (resolved !== parent) throw new Error("GitHub delivery parent is a symbolic link");
    return;
  }
  if (await lstat(parent).catch(missingFile)) throw new Error("GitHub delivery parent is a dangling link");
  if (parent === root || !isWithin(root, parent)) throw new Error("GitHub delivery path escapes repository");
  await assertParentWithinRoot(root, dirname(parent));
}

function missingFile(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}
