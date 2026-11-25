/**
 * 完成回复的文本规则：从执行者最终输出里取"写给对方的回复"，并拦下写给主人的汇报口吻。
 * Issue #1156：曾把 PI 验收说明压成"给张皓的回复草稿也准备好了"发给了张皓本人。
 */

const PREPARED_HEADER = /(?:转发|回复|回给|发给|草稿)[^\n]{0,40}[：:]\s*$/;
const MAX_PREPARED_CHARS = 2000;

/** 执行者写明"可转发给 X："之类标题后的引用块，就是它替对方写好的回复正文。 */
export function preparedReply(finalMessage: string): string {
  const lines = finalMessage.split("\n");
  const header = lines.findIndex(line => PREPARED_HEADER.test(line.trim()) && !line.trim().startsWith(">"));
  if (header < 0) return "";
  const block: string[] = [];
  for (const line of lines.slice(header + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith(">")) block.push(trimmed.replace(/^>\s?/, ""));
    else if (trimmed === "" && block.length === 0) continue;
    else if (trimmed === "" && block.length > 0) block.push("");
    else break;
  }
  const text = block.join("\n").replace(/\n{3,}/g, "\n\n").trim()
    .replace(/`([^`\n]*)`/g, "$1").replace(/\*\*([^*\n]+)\*\*/g, "$1");
  if (!text || text.includes("[truncated]") || text.length > MAX_PREPARED_CHARS) return "";
  return text;
}

const INTERNAL_WORDING = /草稿|可直接转发|验收|本次仅|未改动(?:代码|埋点)?/;

/** 收件人的称呼：显示名本身，以及"Aimee 张皓"这类英文名加中文名里的最后一段。 */
export function recipientNames(actors: string[]): string[] {
  const names = new Set<string>();
  for (const actor of actors) {
    const full = actor.trim();
    if (full.length >= 2) names.add(full);
    const last = full.split(/\s+/).at(-1) ?? "";
    if (last.length >= 2) names.add(last);
  }
  return [...names];
}

/** 草稿像是写给主人的汇报（内部用语，或用第三人称提到收件人）就不能发给对方。 */
export function addressedToOwner(draft: string, recipients: string[]): boolean {
  if (INTERNAL_WORDING.test(draft)) return true;
  return recipients.some(name => new RegExp(`(?:给|跟|向|替|帮|和|对|告诉|回复)\\s*${escapeRegExp(name)}`).test(draft));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
