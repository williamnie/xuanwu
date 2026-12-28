import type { AppAgentSession } from "./appSessionContract.ts";

/** 工作台能通过上传编号预览附件。手机接口仍然只返回文字。 */
export type SessionUpload = { text: string; files: { id: string; name: string; kind: "image" | "file" }[] };
type WorkspaceTurn = AppAgentSession["turns"][number] & { previews?: string[] };
export type WorkspaceSession = Omit<AppAgentSession, "turns"> & {
  turns: WorkspaceTurn[];
  uploads?: Record<string, SessionUpload>;
};

/** 未收录的图片留空占位，避免后一张图配上前一张的文件名。 */
export function embeddedImage(value: unknown): value is string {
  return typeof value === "string" && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/]+=*$/.test(value);
}

/** Codex 在答复后附上记忆出处。先去掉整段，再截取末尾，避免只留下会话编号。 */
export function withoutMemoryCitation(reply: string): string {
  // 只认末尾的引用，正文里可能有同名标签的代码示例。过长的答复可能被截掉结束标签。
  const tag = "<oai-mem-citation>";
  const start = reply.lastIndexOf(tag);
  if (start < 0) return reply;
  // Codex 有时把引用直接接在句号后。行内只认结构化引用，避免截掉讲解标签的正文。
  const inline = reply.slice(reply.lastIndexOf("\n", start) + 1, start).trim();
  if (inline && !/^\s*<(?:citation_entries|rollout_ids)>/.test(reply.slice(start + tag.length))) return reply;
  const end = "</oai-mem-citation>";
  const close = reply.indexOf(end, start);
  if (close >= 0 && reply.slice(close + end.length).trim()) return reply;
  return reply.slice(0, start).trimEnd();
}
