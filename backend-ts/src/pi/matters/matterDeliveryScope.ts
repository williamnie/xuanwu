/**
 * 汇报末尾要不要补问，模型说了不算，得有原话为证（ADR-XW-0104 §7）：
 * - 「还差一步」必须抄得出有人要过这一步，后来没被收回，而且汇报里说没做的就是它；问句由程序拿这句原话来写，模型提不出没人要的下一步。
 * - 「缺东西办不下去」必须抄得出汇报里说卡住的那几个字，卡住的也得是要过的事；验收已经通过的，按「还差一步」一样严。
 * 没人说过不许做，不等于有人要做。对不上、说不准的，一律不问：没做的事汇报里已经写着，少问一句比乱提一步好。
 */
import { bt } from "../../i18n/text.ts";

/** 发起人和主人要的东西，原话，按时间先后。 */
export type RequestLine = { by: "owner" | "requester"; text: string };
export type DeliveryCheckInput = {
  message: string; facts: string[]; requests: RequestLine[];
  /** 最近一次执行的结论；之后又改过要求、又派了活的，不带。 */
  latestResult: { outcome: "accepted" | "failed"; summary: string } | null;
};
export type DeliveryCheckOutput = { kind: "blocked" | "unfinished"; asked: string; left: string; question: string };

const CLAUSE_BREAK = /[\n，。；：！？,;!?…]+|\.(?=\s|$)|但是?|不过|\bbut\b/i;
/** 「不要忘了部署」「不只要改」说的是要做。 */
const NOT_A_NO = /(?:不要|别|不能|勿)忘(?:了|记)?|不[只仅光]是?|don['’]?t forget(?: to)?|not only/gi;
const FORBIDS = /不要|不用|不必|不需要?|无需|无须|禁止|严禁|先不|暂不|暂时不|勿|(?<![分区特级类个识])别(?![的人处名])|\b(?:do not|don['’]?t|never|no need|without)\b/i;
/** 紧挨在这一步前面的否定：「不上生产」「没提交的」「not deploy」。 */
const JUST_BEFORE = /(?:[不没未]\S{0,2}|不[能得准许可]\S{0,3})$|\b(?:not|no|skip|avoid|except)\s+(?:\S+\s+)?$/i;
const NARROWS = /只|仅|\b(?:only|just)\b/i;
/** 提议替他做什么，不是向他要东西。 */
const OFFERS = /要不要|是否(?!有)|要我|需要我|(?:允许|同意|批准)我(?!访问|查看|读)|可以(?:开始|继续|启动|执行)|我(?:来|去|接着|继续)\S{0,12}吗|\b(?:shall i|should i|want me to|may i|ok(?:ay)? to|go ahead)\b/i;
const COMMON_TERMS = new Set(["一下", "这个", "那个", "然后", "可以", "需要", "没有", "已经", "还没", "完成", "the", "and", "for", "was", "were", "has", "have", "been", "not", "yet", "still", "this", "that", "with", "please"]);
const ASKED_MAX = 60;

/** 要补问的那一句；证据对不上就是空。 */
export function deliveryQuestion(check: DeliveryCheckOutput, input: DeliveryCheckInput): string {
  const left = find(input.message, check.left);
  if (!left) return "";
  const step = requestedStep(input.requests, check.asked);
  const offer = check.kind === "unfinished" || OFFERS.test(check.question);
  const strict = offer || input.latestResult?.outcome === "accepted";
  // 缺东西的，这件事没留下原话可对时照问。
  if (!step) return !strict && input.requests.length === 0 ? check.question : "";
  // 汇报里说没做的，得就是要过的那一步，不能是顺口交代「没有做别的」。
  if (strict && !shareTerm(step.quote, clauseAt(input.message, left))) return "";
  if (!offer) return check.question;
  return bt(step.by === "owner" ? "b.pi.matters.matterDeliveryScope.ownerAsked" : "b.pi.matters.matterDeliveryScope.requesterAsked",
    { asked: clip(step.clause.length > ASKED_MAX ? step.quote : step.clause) });
}

/** 抄的这几个字，是不是真有人要过、说的是要做，后来也没收回。以最后一次提到它的那句为准。 */
export function requestedStep(requests: RequestLine[], asked: string): { by: RequestLine["by"]; quote: string; clause: string } | null {
  for (let index = requests.length - 1; index >= 0; index -= 1) {
    const { by, text } = requests[index]!;
    const spans = findAll(text, asked);
    if (spans.length === 0) continue;
    if (spans.some((span) => refused(text, span))) return null;
    const quote = text.slice(spans[0]!.start, spans[0]!.end);
    if (requests.slice(index + 1).some((later) => withdraws(later, quote))) return null;
    return { by, quote, clause: clauseAt(text, spans[0]!) };
  }
  return null;
}

function refused(text: string, span: Span): boolean {
  const { start } = clauseSpan(text, span);
  const before = text.slice(start, span.start).replace(NOT_A_NO, "");
  return FORBIDS.test((text.slice(start, span.end)).replace(NOT_A_NO, "")) || JUST_BEFORE.test(before);
}

/** 后来说了不做这一步，或者主人把范围收窄、没再提它。 */
function withdraws(later: RequestLine, quote: string): boolean {
  const clauses = later.text.split(CLAUSE_BREAK).filter(Boolean);
  if (clauses.some((clause) => (FORBIDS.test(clause.replace(NOT_A_NO, "")) || /[不没]/.test(clause)) && shareTerm(clause, quote))) return true;
  return later.by === "owner" && clauses.some((clause) => NARROWS.test(clause.replace(NOT_A_NO, ""))) && !shareTerm(later.text, quote);
}

type Span = { start: number; end: number };

function find(text: string, quote: string): Span | null {
  return findAll(text, quote)[0] ?? null;
}

/** 原样抄的才算；只放过空白的差别。 */
function findAll(text: string, quote: string): Span[] {
  const chars = [...quote.replace(/\s+/g, "")];
  if (chars.length < 2 || chars.length > 300) return [];
  const pattern = new RegExp(chars.map((char) => char.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")).join("\\s*"), "gi");
  return [...text.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
}

function clauseSpan(text: string, span: Span): Span {
  const before = text.slice(0, span.start).split(CLAUSE_BREAK).at(-1)!;
  const after = text.slice(span.end).split(CLAUSE_BREAK)[0]!;
  return { start: span.start - before.length, end: span.end + after.length };
}

function clauseAt(text: string, span: Span): string {
  const { start, end } = clauseSpan(text, span);
  return text.slice(start, end).trim();
}

function shareTerm(a: string, b: string): boolean {
  const known = [...terms(b)];
  return [...terms(a)].some((term) => known.some((other) => term === other || sameWord(term, other)));
}

/** deploy 和 deployed 算同一个词。 */
function sameWord(a: string, b: string): boolean {
  return /^[a-z]{4}/.test(a) && /^[a-z]{4}/.test(b) && (a.startsWith(b) || b.startsWith(a));
}

function terms(text: string): Set<string> {
  const found = new Set(text.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? []);
  for (const run of text.match(/\p{Script=Han}{2,}/gu) ?? []) {
    for (let index = 0; index + 2 <= run.length; index += 1) found.add(run.slice(index, index + 2));
  }
  return new Set([...found].filter((term) => !COMMON_TERMS.has(term)));
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > ASKED_MAX ? `${line.slice(0, ASKED_MAX - 1)}…` : line;
}
