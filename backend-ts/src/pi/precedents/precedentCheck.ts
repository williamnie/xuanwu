/**
 * ADR-XW-0103 §7.2 / §7.3：分拣结论和用户以往的做法对不上时，由程序发现并改为先问用户。
 * 不看模型自报的把握（实测它错得很有把握），也不增加模型调用。纯函数。
 */
import type { PlannedDecision } from "../inbox/triageApply.ts";
import type { SegmentPrecedent } from "./precedentBlock.ts";

export type ActionFamily = "deploy_prod" | "deploy_dev" | "review" | "fix" | "reply" | "none" | "other";
type CheckMessage = { ref: string; text: string; to_triage: boolean };
export type PrecedentConflict = { index: number; group: SegmentPrecedent; action: string };

/** 「不部署」「先别上线」不算部署。 */
const NEGATED = /(?:不要?|别|勿|无需|不用|暂不|先不|未)\s*(?:直接|自行|执行|进行|做)?\s*(?:合并|部署|上线|发布|上\s*dev)(?:\s*(?:或|和|、|及|并)\s*(?:合并|部署|上线|发布))*/gi;
const FAMILIES: Array<[ActionFamily, RegExp]> = [
  ["none", /^(?:不处理|不用管|忽略)/],
  ["deploy_prod", /(?:部署|发布|推|上|更新)(?:到|至)?\s*(?:正式|生产|线上|prod)|上线|发布|release|production/i],
  ["deploy_dev", /部署|deploy|(?:上|更新到?|合并?到)\s*dev/i],
  ["review", /审查|检查|核对|review/i],
  ["fix", /修复|修改|排查|解决/],
  ["reply", /回复|确认收到|答复/]
];

export function actionFamily(text: string): ActionFamily {
  const plain = text.replace(NEGATED, " ");
  return FAMILIES.find(([, pattern]) => pattern.test(plain))?.[0] ?? "other";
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
    if (!["deploy_dev", "deploy_prod", "review", "fix"].includes(actionFamily(action))) continue;
    // 做法稳定就只认那一种；不稳定时，和以往任何一种做法相同都算说得通。
    const expected = new Set((stable ? [stable] : group.precedents.actions.map((item) => item.label)).map(actionFamily));
    const covering = decisions.flatMap((decision, index) => decision.refs.some((ref) => refs.has(ref)) ? [{ decision, index }] : []);
    if (covering.length === 0 || covering.some(({ decision }) => decision.related_session || decision.conclusion === "needs_review" || expected.has(decisionFamily(decision)))) continue;
    return { index: covering.at(-1)!.index, group, action };
  }
  return null;
}
