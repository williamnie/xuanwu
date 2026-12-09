import { ensureWorkspaceAttachmentIgnore } from "../pi/inbox/workspaceAttachmentIgnore.ts";
/**
 * `xuanwu attachment get <事件 id>:<序号> [--out <目录>]`（docs/design/personal-agent-experience.md 10.4）。
 * 从中心取消息附件，存进当前目录的 `.xuanwu/attachments/`（或 --out）。中心没有缓存时会先经来源插件取，
 * 所以运行命令的机器不需要钉钉登录。输出存好的文件路径。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseCommandArgs } from "./common.ts";
import { endpoint } from "./http.ts";
import type { EnvReader, Fetcher } from "./types.ts";
import { bt } from "../i18n/text.ts";

const DEFAULT_DIR = ".xuanwu/attachments";

export async function runAttachment(args: string[], env: EnvReader, fetcher: Fetcher, cwd = process.cwd()): Promise<string> {
  const command = args[0]?.trim();
  if (command !== "get") throw new Error(command ? `unknown attachment command: ${command}` : "missing attachment command");
  const ref = args[1]?.trim() ?? "";
  if (!/^\d{1,12}:\d{1,2}$/.test(ref)) throw new Error(bt("b.cli.attachment.1"));
  const { common, values } = parseCommandArgs(args.slice(2), [{ name: "out" }], env);
  const headers = new Headers({ "x-codex-client": "xuanwu-cli" });
  if (common.token.trim() !== "") headers.set("authorization", `Bearer ${common.token.trim()}`);
  if (common.managedExecution) headers.set("x-xuanwu-managed-execution", "1");
  const response = await fetcher(endpoint(common.addr, `/api/pi/inbox/attachments/${encodeURIComponent(ref)}?download=1`), { headers });
  if (!response.ok) {
    const text = (await response.text()).trim();
    let message = text;
    try { message = String((JSON.parse(text) as { message?: unknown }).message ?? text); } catch { /* 纯文本 */ }
    throw new Error(bt("b.cli.attachment.2", { ref, status: response.status, message }).trim());
  }
  const dir = resolve(cwd, values.out || DEFAULT_DIR);
  if (dir === resolve(cwd, DEFAULT_DIR)) ensureWorkspaceAttachmentIgnore(dir);
  else mkdirSync(dir, { recursive: true });
  const name = safeName(fileName(response.headers.get("content-disposition")) || `attachment-${ref.replace(":", "-")}`);
  const path = join(dir, `${ref.replace(":", "-")}-${name}`);
  writeFileSync(path, new Uint8Array(await response.arrayBuffer()));
  return common.json ? `${JSON.stringify({ ref, path })}\n` : `${path}\n`;
}

export function fileName(disposition: string | null): string {
  if (!disposition) return "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (star) { try { return decodeURIComponent(star); } catch { return star; } }
  return /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? "";
}

/** 只留文件名本身，去掉路径和控制字符。 */
export function safeName(name: string): string {
  return basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f]/g, "").slice(0, 120) || "attachment";
}
