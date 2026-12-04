/**
 * ADR-XW-0103 §7.5：任务正文由程序拼装。
 * 「最终目的」只来自用户自己的规矩或稳定的以往做法，写明依据；没有依据就不写，不让模型猜。
 * 「限制」只摘对方原话；模型自己想出来的限制留在「要做什么」里，和最终目的冲突时不算数（#1216）。
 */
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";
import type { PlannedDecision } from "./triageApply.ts";
import type { SegmentPrecedent } from "../precedents/precedentBlock.ts";
import { actionFamily } from "../precedents/actionFamily.ts";
import { decisionFamily, EXPLICIT_OTHER } from "../precedents/precedentCheck.ts";
import { neutralizeSource } from "../precedents/precedentText.ts";

export type IssueGoal = { text: string; basis: string };
type Message = { ref: string; text: string; to_triage: boolean };

/** 正式环境不在内：不能凭惯例把上正式写成目的。 */
const GOAL_FAMILIES = new Set(["deploy_dev", "review", "fix"]);
const LIMIT_COUNT = 5;
const VERB = "(?:改|动|删|合并|合到|部署|上线|发布|发版|上\\s*(?:dev|正式|生产|线上)|推到|提交|覆盖|回滚|重启|通知)";
const LIMITS = new RegExp([
  `(?:先别|(?<![特级区类分识个告])别(?!人|的|处)|先不|(?<!要)不要|(?<!用)不用|无需|暂不|暂时不|不得|禁止|勿)\\s?[^，,。；;\\s]{0,12}?\\s?${VERB}`,
  `(?:只|仅)(?:需要?|许|准)?\\s*(?!覆盖)${VERB}(?!了|过|完)`,
  "(?:do not|don'?t|must not|never|only)\\s+(?:\\w+\\s+){0,3}?(?:change|touch|delete|merge|deploy|release|publish|push|restart|overwrite)"
].join("|"), "i");

/** 结论和稳定的以往做法是同一类时，把那个做法写成最终目的；对方这次明说了别的就不写。 */
export function precedentGoal(decision: PlannedDecision, groups: SegmentPrecedent[], segment: Message[]): IssueGoal | undefined {
  if (segment.some((message) => message.to_triage && EXPLICIT_OTHER.test(message.text))) return undefined;
  const group = groups.find(({ refs, precedents }) => precedents.stable_action && refs.some((ref) => decision.refs.includes(ref)));
  const action = group?.precedents.stable_action ?? "", family = actionFamily(action);
  if (!group || !GOAL_FAMILIES.has(family) || decisionFamily(decision) !== family) return undefined;
  const count = group.precedents.actions.find((item) => item.label === action)?.count ?? 0;
  return { text: action, basis: bt("b.pi.inbox.issueGoal.precedent", { who: group.sender_name, total: group.precedents.total, count }) };
}

/** 对方原话里的「先别上正式」「只改首页」；引用别人的话和问句不算。 */
export function statedLimits(texts: string[]): string[] {
  const sentences = texts.flatMap((text) => text.split("\n").filter((line) => !/^\s*>/.test(line)).join("\n").match(/[^。；;！!？?\n]+[。；;！!？?]?/g) ?? []);
  return [...new Set(sentences.map((sentence) => sentence.trim()).filter((sentence) => !/[？?]$|[吗嘛么]$/.test(sentence) && LIMITS.test(sentence)))]
    .slice(0, LIMIT_COUNT).map((sentence) => sentence.replace(/[。；;]$/, "").slice(0, 160));
}

export function issueBody(input: { goal?: IssueGoal; work: string; limits: string[] }): string {
  const clean = (text: string) => neutralizeSource(redactSensitiveText(text));
  return [
    ...(input.goal ? [bt("b.pi.inbox.issueGoal.goal"), bt("b.pi.inbox.issueGoal.goalLine", { text: clean(input.goal.text), basis: clean(input.goal.basis) }), ""] : []),
    // 模型写的正文里不能自己冒出这两节。
    bt("b.pi.inbox.issueGoal.work"), redactSensitiveText(input.work).replace(/^#+\s*(?=最终目的|限制|Goal|Limits)/gim, ""), "",
    ...(input.limits.length ? [bt("b.pi.inbox.issueGoal.limits"), ...input.limits.map((text) => bt("b.pi.inbox.issueGoal.limitLine", { text: clean(text) })), ""] : []),
    bt("b.pi.inbox.issueGoal.note")
  ].join("\n");
}
