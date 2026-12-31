import { createHash } from "node:crypto";
import { redactSensitiveText } from "../../../util/redact.ts";
import type { Core } from "../../core.ts";
import type { Cause } from "../../gateRows.ts";
import { Refused } from "../../turn.ts";
import { type ChangeRow, type Request, requestOf } from "./changeRow.ts";
import type { Reviewed } from "./reviewLoop.ts";
import type { ReviewCase } from "./changeChecks.ts";
import { parseTask } from "./changeRequest.ts";

type Basis = {
  goal: string; rev: number; additions: { act: string; words: string }[];
  priority?: string; limited?: string; held?: ReviewCase[]; digest: string;
};
type Bound = Request & { basis?: Basis };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const read = (request: Request) => (request as Bound).basis;
const limited = /(?:只|仅)(?:允许|需要|要)?(?:修|处理|做|改)(?:好|复)?(?:这|上面|上述|之前|原来|刚才)|(?:别的|其余|其他)(?:先|都)?(?:不|别)/;

/** 按原卡正文和本次实际操作建档。执行补充可以给作者，却不能变成下一轮的授权。 */
export function bindBasis(core: Core, request: Bound, cause?: Cause) {
  const { issue, act, resume } = request;
  const card = issue && core.packages.find(p => p.reportIssue)?.reportIssue?.(issue.id);
  if (issue && (!card || card.rev !== issue.rev || card.act !== act || !card.body.trim()))
    throw new Refused("缺少原卡同一版的正文或批准，没有开工");
  const previous = issue && resume && core.store.get<ChangeRow>(`select d.* from deliveries d join delivery_attempts a
    on d.delivery_id=a.delivery_id and d.rev=a.rev where a.job_ref=? and d.kind='change'`, resume.jobRef);
  const old = previous && requestOf(previous);
  const prior = old?.issue?.id === issue?.id && old?.issue?.rev === issue?.rev && old ? read(old) : undefined;
  const additions = [...prior?.additions ?? []];
  const gate = core.gate.row(Number(act.slice(1)));
  const byHand = cause?.hand && gate?.action === "move_issue" && JSON.parse(gate.args).note;
  const words = cause?.from === "owner" ? String(byHand || cause.words).trim() : "";
  const goal = card ? `Issue #${card.id} ${card.title}\n\n${card.body}` : request.original;
  if (words && (words !== goal || limited.test(words)) && !additions.some(a => a.act === act)) additions.push({ act, words });
  const limits = additions.findLast(one => limited.test(one.words));
  const priority = card?.note?.trim() || undefined;
  const rev = issue?.rev ?? 1;
  // 上次评审可以先暂停等主人划范围，尚未派修时没有 repair_json。只认同版原作者交回的上一份决定。
  const outcome = prior && previous && previous.outcome_json ? JSON.parse(previous.outcome_json) as Reviewed : undefined;
  const held = limits?.act === act && outcome?.reviewDecision?.action === "hold"
    ? outcome.assessment?.cases?.filter(c => c.kind === "defect" || c.kind === "regression")
    : prior?.held;
  request.basis = { goal, rev, additions, priority, limited: limits?.act, held,
    digest: hash([goal, rev, additions, request.limit, ...(held ? [held] : [])]) };
  if (card && priority && !request.shipOnly && (!request.dispatch || request.dispatch === "local"))
    request.task = parseTask(goal).task;
}

export function basisOf(request: Request) {
  const saved = read(request);
  if (saved) {
    if (saved.rev !== (request.issue?.rev ?? 1) || saved.digest !== hash([saved.goal, saved.rev, saved.additions, request.limit, ...(saved.held ? [saved.held] : [])]))
      throw new Refused("任务档案与当前要求对不上，需核实原卡");
    return saved;
  }
  // 升级前只留了原交代的任务，沿用当时的原文，不能从返工说明新增许可。
  if (!request.original?.trim()) throw new Refused("原任务材料缺失，先核实原件");
  return { goal: request.original, rev: request.issue?.rev ?? 1, additions: [], digest: hash(request.original) } as Basis;
}

export function basisText(request: Request) {
  const { goal, additions, priority, rev, digest } = basisOf(request);
  return redactSensitiveText([goal, `任务修订 ${rev} · 档案 ${digest.slice(0, 16)}`,
    ...additions.map(one => `主人原话（${one.act}）\n${one.words}`),
    priority && `本轮补充（不改变授权）\n${priority}`,
    `交付范围 ${request.limit}。评审只读，补做不含推送、上线、放行或其他外部操作。`,
  ].filter(Boolean).join("\n"));
}

export function sameBasis(core: Core, request: Request) {
  if (!request.issue || !read(request)) return true;
  const card = core.packages.find(p => p.reportIssue)?.reportIssue?.(request.issue.id);
  const basis = basisOf(request);
  return card?.rev === basis.rev && basis.goal === `Issue #${card.id} ${card.title}\n\n${card.body}`;
}

export function authorBrief(request: Request, repair?: string) {
  const basis = basisOf(request);
  const extra = basis.additions.filter(item => repair ? item.act === basis.limited : !request.task.includes(item.words)).map(item => item.words);
  const prior = repair ? `继续原任务（修订 ${basis.rev}，档案 ${basis.digest.slice(0, 16)}），保留原限制。本轮优先处理：\n${repair}` : "";
  return [prior || request.task, ...extra, !repair && basis.priority && !extra.includes(basis.priority) && !request.task.includes(basis.priority) && basis.priority]
    .filter(Boolean).join("\n\n");
}

type Binding = { series: string; candidateId: string; oid: string; base?: string; node: string; root: string; requirements: string[] };
export function sealMaterial(binding: Binding, text: string) {
  const goal = `XW-REVIEW-1 ${hash([binding, text])}\n${text}`;
  if (goal.length > 20_000) throw new Refused("原任务或历史反例超出评审材料上限，需先补齐可读取的材料，未按标题评审");
  return goal;
}
export function openMaterial(binding: Binding, goal: string) {
  const body = goal.slice(goal.indexOf("\n") + 1);
  if (!body.trim() || sealMaterial(binding, body) !== goal) throw new Refused("评审材料与当前版本不符，需重新核实原件");
  return body;
}
