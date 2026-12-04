/**
 * ADR-XW-0103 §7.2 / §7.3：分拣结论和用户以往的做法对不上时，由程序发现并改为先问用户。
 * 不看模型自报的把握（实测它错得很有把握），也不增加模型调用。纯函数。
 */
import type { PlannedDecision } from "../inbox/triageApply.ts";
import { actionFamily, type ActionFamily } from "./actionFamily.ts";
import { PRECEDENT_MIN_CASES, quickMessageKind, type MessageKind } from "./handlingCases.ts";
import type { SegmentPrecedent } from "./precedentBlock.ts";

type CheckMessage = { ref: string; text: string; to_triage: boolean };
/** 会为它出确认卡的做法。 */
const ASK_FAMILIES: Partial<Record<MessageKind, ActionFamily[]>> = { deliver: ["deploy_dev", "deploy_prod", "review", "fix"], confirm: ["deploy_dev", "deploy_prod"] };
export type PrecedentConflict = { index: number; group: SegmentPrecedent; action: string };

/** 对方说了要做什么，哪怕只是「帮忙看下」。 */
const STATED_REQUEST = /[上推发]\s*(?:下|一下|到)?\s*(?:dev|正式|生产|线上|prod)|部署|上线|发布|发版|上\s*(?:dev|正式|生产|线上)|合(?:并|一下|到|进)|更新|审查|review|merge|deploy|(?:帮|麻烦|辛苦|请|可以|能不能|需要|记得)[^，。\n]{0,12}(?:看|测|改|查|验|发|上|推|处理|弄|加)|看(?:下|一下|看)(?!.{0,6}收到)|测(?:下|一下|试)|正常(?:的)?[么吗]|[么吗]\s*[?？]?\s*$(?<!收到\S{0,3})/i;
export type UnclearDelivery = { index: number; refs: string[]; sender_name: string; sender_key: string };

/**
 * §7.3：对方交付了东西，没说要做什么，以往的记录又不够判断。模型这时只能猜，改为列出做法让用户选。
 * 群里被判成不用管的不问（多半不是发给用户的）；用户已放开的技能照常自动做。
 */
export function findUnclearDelivery(
  decisions: PlannedDecision[], groups: SegmentPrecedent[], segment: Array<CheckMessage & { sender_key: string; sender_name: string }>, direct: boolean
): UnclearDelivery | null {
  const delivered = segment.filter((message) => message.to_triage && quickMessageKind(message.text) === "deliver");
  for (const senderKey of new Set(delivered.map((message) => message.sender_key))) {
    const mine = delivered.filter((message) => message.sender_key === senderKey);
    const last = segment.indexOf(mine.at(-1)!);
    if (segment.slice(last + 1).some((message) => !message.to_triage)) continue;
    if (segment.some((message) => message.to_triage && message.sender_key === senderKey && (STATED_REQUEST.test(stripRefs(message.text)) || EXPLICIT_OTHER.test(message.text)))) continue;
    const refs = new Set(mine.map((message) => message.ref));
    const group = groups.find((item) => item.precedents.message_kind === "deliver" && item.refs.some((ref) => refs.has(ref)));
    if (group && (group.precedents.stable_action || group.precedents.total >= PRECEDENT_MIN_CASES)) continue;
    const covering = decisions.flatMap((decision, index) => decision.refs.some((ref) => refs.has(ref)) ? [{ decision, index }] : []);
    if (covering.length === 0 || covering.some(({ decision }) => decision.related_session || ["run_skill", "needs_review"].includes(decision.conclusion))) continue;
    if (!direct && covering.every(({ decision }) => decisionFamily(decision) === "none")) continue;
    // 仅有的一两次先例和这次的结论一样，照常出卡就行。
    const past = new Set(group?.precedents.actions.map((item) => actionFamily(item.label)) ?? []);
    if (covering.some(({ decision }) => past.has(decisionFamily(decision)))) continue;
    return { index: covering.at(-1)!.index, refs: [...refs], sender_name: mine[0]!.sender_name, sender_key: senderKey };
  }
  return null;
}

/** 分支名、提交说明里的 update、merge 不算对方提的要求。 */
function stripRefs(text: string): string {
  return text.replace(/\b(?:codex|claude|feature|feat|fix|hotfix|bugfix|release|chore)\/[\w.-]+/gi, " ").replace(/https?:\/\/\S+/g, " ").replace(/\b(?:feat|fix|chore|docs|refactor)(?:\([^)]*\))?:[^\n]*/gi, " ");
}

/** 结论实际会做什么；看标题、技能名和给用户的那句话，任务正文里常写「不部署」之类的限制。 */
export function decisionFamily(decision: PlannedDecision): ActionFamily {
  switch (decision.conclusion) {
    case "triage_issue": return actionFamily(decision.issue?.title ?? "");
    case "todo": return actionFamily(decision.todo?.title ?? "");
    case "run_skill": {
      // 技能名常带 release 之类的词，先看给用户的那句话。
      const said = actionFamily(decision.reason);
      return said === "other" ? actionFamily((decision.skill?.id ?? "").replace(/[-_]/g, " ")) : said;
    }
    case "reply_draft": return "reply";
    default: return "none";
  }
}

/** 对方这次明说了别的：先别部署、还没做完、已经有人部署、请你审查。有这些话就照模型的结论，不拿先例去问。 */
export const EXPLICIT_OTHER = /先别|先不|暂时?不|别(?:部署|合并|上线|发布|上)|不(?:要|用|需要)(?:管|部署|合并|上线|发布|上)|还没(?:做|写|改|弄|测)|没(?:做|写|改)完|备份一?下|已经?[^，。\n]{0,14}(?:部署|上线|发布)|(?:帮|给)我?[^，。\n]{0,6}(?:看下|看看|看一下)[^。\n]{0,30}(?:代码|写法|对不对)|审查|code\s*review/i;

export function findPrecedentConflict(
  decisions: PlannedDecision[], groups: SegmentPrecedent[], segment: CheckMessage[]
): PrecedentConflict | null {
  for (const group of groups) {
    const refs = new Set(group.refs);
    const last = segment.reduce((found, message, index) => refs.has(message.ref) ? index : found, -1);
    // 用户在对方发完之后已经说过话：他看见了，不再问。
    if (last < 0 || segment.slice(last + 1).some((message) => !message.to_triage)) continue;
    if (segment.some((message) => message.to_triage && EXPLICIT_OTHER.test(message.text))) continue;
    const stable = group.precedents.stable_action;
    const action = stable || group.precedents.actions[0]?.label || "";
    if (!ASK_FAMILIES[group.precedents.message_kind]?.includes(actionFamily(action))) continue;
    // 做法稳定就只认那一种；不稳定时，和以往任何一种做法相同都算说得通。
    const expected = new Set((stable ? [stable] : group.precedents.actions.map((item) => item.label)).map(actionFamily));
    const covering = decisions.flatMap((decision, index) => decision.refs.some((ref) => refs.has(ref)) ? [{ decision, index }] : []);
    if (covering.length === 0 || covering.some(({ decision }) => decision.related_session || decision.conclusion === "needs_review" || expected.has(decisionFamily(decision)))) continue;
    return { index: covering.at(-1)!.index, group, action };
  }
  return null;
}
