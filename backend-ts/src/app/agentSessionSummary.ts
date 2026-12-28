import { redactSensitiveText } from "../util/redact.ts";
import { bt } from "../i18n/text.ts";

/** Codex 在答复后附上记忆出处。先去掉整段，再截取末尾，避免只留下会话编号。 */
export function withoutMemoryCitation(reply: string): string {
  // 只认末尾的引用，正文里可能有同名标签的代码示例。过长的答复可能被截掉结束标签。
  const start = reply.lastIndexOf("<oai-mem-citation>");
  if (start < 0 || reply.slice(reply.lastIndexOf("\n", start) + 1, start).trim()) return reply;
  const end = "</oai-mem-citation>";
  const close = reply.indexOf(end, start);
  if (close >= 0 && reply.slice(close + end.length).trim()) return reply;
  return reply.slice(0, start).trimEnd();
}

/** Plain text only: replies may contain Markdown, code and tables, never render them in feed cards. */
function plainReply(reply: string): string {
  const lines = withoutMemoryCitation(reply).replace(/\r\n?/g, "\n").split("\n");
  const result: string[] = [];
  let fence = "", table = false;
  const separator = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
  for (let index = 0; index < lines.length; index++) {
    let line = lines[index]!;
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      result.push("");
      continue;
    }
    if (fence) continue;
    if (line.includes("|") && separator.test(lines[index + 1] ?? "")) table = true;
    if ((table && line.includes("|")) || /^\s*\|.*\|\s*$/.test(line)) { result.push(""); continue; }
    table = false;
    if (/^\s*\[[^\]]+\]:\s*\S+/.test(line) || /^\s*(?:[-*_]\s*){3,}$/.test(line)) { result.push(""); continue; }
    line = line.replace(/^\s*(?:>\s*)+/, "")
      .replace(/^\s{0,3}#{1,6}\s+|\s+#+\s*$/g, "")
      .replace(/^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/, "")
      .replace(/!?\[([^\]]*)\]\([^\n]*?\)|\[([^\]]+)\]\[[^\]]*\]/g, (_, inline: string | undefined, reference: string | undefined) => inline ?? reference ?? "")
      .replace(/`+([^`]+)`+/g, "$1")
      .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
      .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|[，。,.!?！？:]|$)/g, "$1$2")
      .replace(/<[^>]+>/g, "")
      .replace(/\\([\\`*_{}\[\]()#+.!>|~-])/g, "$1");
    result.push(line.trim());
  }
  return result.join("\n");
}

function lastParagraph(reply: string): string {
  return plainReply(reply).split(/\n\s*\n/).map(part => part.replace(/\s+/g, " ").trim()).filter(Boolean).at(-1) ?? "";
}

function clipped(value: string, max: number): string {
  const characters = Array.from(value);
  return characters.length > max ? `${characters.slice(0, max - 1).join("")}…` : value;
}

/** Entire tool-injected prompts are excluded; never pick a later line from their envelope. */
export function isInjectedAgentPrompt(prompt: string): boolean {
  const first = prompt.trimStart();
  return /^(?:\[ocs wake\]|\[cross-session\b|[‹<]cross-session-message\b|\[来自)/i.test(first);
}

const PATH = /(^|[\s"'`(])(?:\/(?!\/)[^\s"'`,;，。)]+|[A-Za-z]:[\\/][^\s"'`,;，。)]+)/g;

/** Prompts, when an array, are supplied newest first. */
export function agentSessionHeadline(prompt: string | string[], title: string, agent: string, project: string): string {
  const first = (text: string) => text.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, " ")).find(Boolean) ?? "";
  const human = (Array.isArray(prompt) ? prompt : [prompt]).find(value => first(value) && !isInjectedAgentPrompt(value));
  const text = redactSensitiveText(first(human ?? "") || (!isInjectedAgentPrompt(title) ? first(title) : "") || bt("b.app.agentSessionSummary.2", { agent, value: project ? bt("b.app.agentSessionSummary.1", { project }) : "" }))
    .replace(PATH, "$1[redacted-path]");
  return clipped(text, 40);
}

/** A project name only, never a cwd path or other session metadata. */
export function agentSessionProject(cwd: string): string {
  return clipped(redactSensitiveText(cwd.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? ""), 80);
}

/** 桌面名称和首次请求共用脱敏规则。IDE 附带的上下文不能充当会话名。 */
export function displayTitleLine(value: string): string {
  if (isInjectedAgentPrompt(value)) return "";
  const request = value.match(/^[ \t]*#{0,6}[ \t]*My request(?: for Codex)?:[ \t]*$/im);
  const text = request ? value.slice(request.index! + request[0].length) : value;
  const line = text.trim().split(/\r?\n/, 1)[0]?.replace(/^#+\s*/, "").trim() ?? "";
  if (isInjectedAgentPrompt(line)) return "";
  if (/^(?:Files mentioned by the user:|Context from my IDE|AGENTS\.md instructions for|<environment_context>|<INSTRUCTIONS>|<\/?image\b|Image attachment:)/i.test(line)) return "";
  return clipped(redactSensitiveText(line).replace(PATH, "$1[redacted-path]"), 80);
}

export function summarizeAgentReply(reply: string): string {
  return clipped(lastParagraph(reply), 120);
}

/** Conservative direct questions only; examples and reported/quoted questions do not request attention. */
export function agentReplyAsksUser(reply: string): boolean {
  const paragraph = lastParagraph(reply);
  if (!paragraph) return false;
  const sentence = paragraph.replace(/[。！!]\s*$/, "").split(/[。！!]\s*|\.\s+/).at(-1)?.trim() ?? "";
  if (/(?:示例|例如|原问题|用户(?:问|的问题)|文案|提示(?:语)?|测试(?:用例|问题)|example|quoted|test case|the (?:prompt|question|message))\s*[:：]/i.test(sentence)) return false;
  if (/^(?:the (?:ui|app|user|dialog) (?:asks?|asked)|界面(?:显示|询问))\s*[:：]/i.test(sentence)) return false;
  if (/^[“"「『].*[?？][”"」』]$/.test(sentence)) return false;
  if (/[?？]$/.test(sentence)) return true;
  return /^(?:(?:下一步|接下来)[，,:：]\s*)?(?:要不要(?:我|现在|先|继续)|是否(?:需要|允许|同意|继续)|请(?:你|您)?确认(?:是否|要不要|一下|[:：]|$))/.test(sentence)
    || /(?:可以吗|(?:请|麻烦)(?:你|您)?确认(?:一下)?)$/.test(sentence);
}
