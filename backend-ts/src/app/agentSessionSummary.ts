import { redactSensitiveText } from "../util/redact.ts";
import { bt } from "../i18n/text.ts";
import { withoutMemoryCitation } from "./sessionPresentation.ts";
export { withoutMemoryCitation };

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

function paragraphs(reply: string): string[] {
  return plainReply(reply).split(/\n\s*\n/).map(part => part.replace(/\s+/g, " ").trim()).filter(Boolean);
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
  return clipped(paragraphs(reply).at(-1) ?? "", 120);
}

function lastSentence(parts: string[]): string {
  return parts.at(-1)?.replace(/[。！!]\s*$/, "").split(/[。！!]\s*|\.\s+/).at(-1)?.trim() ?? "";
}

/** Conservative direct questions only; examples and reported/quoted questions do not request attention. */
function directQuestion(sentence: string): boolean {
  if (/(?:示例|例如|原问题|用户(?:问|的问题)|文案|提示(?:语)?|测试(?:用例|问题)|example|quoted|test case|the (?:prompt|question|message))\s*[:：]/i.test(sentence)) return false;
  if (/^(?:the (?:ui|app|user|dialog) (?:asks?|asked)|界面(?:显示|询问))\s*[:：]/i.test(sentence)) return false;
  if (/^[“"「『].*[?？][”"」』]$/.test(sentence)) return false;
  if (/[?？]$/.test(sentence)) return true;
  return /^(?:(?:下一步|接下来)[，,:：]\s*)?(?:要不要(?:我|现在|先|继续)|是否(?:需要|允许|同意|继续)|请(?:你|您)?确认(?:是否|要不要|一下|[:：]|$))/.test(sentence)
    || /(?:可以吗|(?:请|麻烦)(?:你|您)?确认(?:一下)?)$/.test(sentence);
}

export function agentReplyAsksUser(reply: string): boolean {
  return directQuestion(lastSentence(paragraphs(reply)));
}

/** 自荐再做一步的问句只作通知；有明确阻塞、授权或选项时仍需主人回答。 */
export function agentReplyNeedsInput(reply: string): boolean {
  const parts = paragraphs(reply);
  const sentence = lastSentence(parts);
  // 必须先拿到答复才能继续时，结尾也可能是句号。
  if (!directQuestion(sentence)) {
    return /(?:^|[，,]\s*)需要(?:你|您)(?:确认|选择|批准|授权|提供).{0,60}才能继续$/.test(sentence)
      || /^(?:I|we) need your (?:approval|permission|confirmation|decision) before (?:I|we) can (?:continue|proceed)\.?$/i.test(sentence);
  }
  const offer = /(?:^|[，,：:；;]\s*)(?:下一步|接下来)?(?:你|您)?(?:要不要|需不需要|(?:是否|还)?需要|想让|要)(?:我(?!们)|顺便)/.test(sentence)
    || /(?:^|[,;:]\s*)(?:(?:would you like|(?:do you )?want) me to|(?:should|shall|can) I (?:also|additionally|continue|.+ too\?))/i.test(sentence);
  if (!offer || /还是|或是|或者|哪|\bor\b/i.test(sentence)) return true;
  // 阻塞原因常常单独写在问句前一段。
  const context = parts.slice(-2).join(" ");
  return /(?:需要|等待|等|请)(?:你|您)?(?:的)?(?:确认|授权|批准|决定|选择)|才能继续|无法继续|不能继续/.test(context)
    || /\b(?:blocked|(?:cannot|can't) (?:continue|proceed)|(?:need|awaiting|waiting for) (?:your )?(?:approval|permission|confirmation|decision)|before I can (?:continue|proceed))\b/i.test(context);
}
