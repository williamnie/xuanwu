import type { Core } from "../../core.ts";
import { Refused } from "../../turn.ts";
import type { ChangeCheck, ReviewCase } from "./changeChecks.ts";
import { type ChangeRow, type Repair, type Verdict, note, requestOf } from "./changeRow.ts";
import { basisOf } from "./reviewBasis.ts";

export type Assessment = Pick<ChangeCheck, "cases" | "plan">;
type Round = Assessment & {
  oid?: string; reviewId?: string; attemptId: string; reason: string; failures: string[];
  at: number; stalled: number; remaining: number; resolved: string[]; stop?: string; checkAt?: number; next?: "integrate" | "scope" | "budget" | "diagnose";
};
export type Reviewed = Verdict & { assessment?: Assessment; diagnosis?: Round };
export type Followup = Repair & { round?: Round; resumed?: { baseline?: string } };
const relevant = (item: ReviewCase) => item.kind !== "history" && item.kind !== "suggestion";
const defect = (item: ReviewCase) => item.kind === "defect" || item.kind === "regression";
const keyOf = (item: ReviewCase) => JSON.stringify([item.requirementId, item.input, item.expected]);
const rootOf = (item: ReviewCase) => JSON.stringify([item.requirementId, item.cause]);
const distinct = (values: string[]) => [...new Set(values)].sort();

export function assessment(input: Assessment, requirements: { id: string }[]): Assessment {
  const cases = input.cases?.map(item => {
    if (!requirements.some(one => one.id === item.requirementId)) throw new Refused("反例和这一版的验收项对不上");
    if (item.kind === "pass" && item.actual.trim() !== item.expected.trim())
      throw new Refused("样例实测与预期不符，不能记录为通过");
    return { ...item, cause: note(item.cause.trim()), input: note(item.input.trim()), expected: note(item.expected.trim()),
      actual: note(item.actual.trim()), evidence: note(item.evidence.trim()) };
  });
  return { cases, plan: input.plan && note(input.plan.trim()) };
}

export function disposition(requested: "accept" | "repair" | "recheck" | "hold", cases?: ReviewCase[]) {
  if (!cases || requested === "hold" || requested === "recheck") return requested;
  if (cases.some(c => defect(c) || c.kind === "interface")) {
    if (requested === "accept") throw new Refused("仍有未解决的阻断，不能直接验收通过");
    return "repair";
  }
  if (cases.some(c => c.kind === "uncertain")) return "recheck";
  if (requested === "repair") throw new Refused("只有已通过的项目、历史问题或建议，不能据此返工");
  return requested;
}

/** 每次派修的依据随下一次尝试落库。换标题、重启、同修订重新排队都沿用原账。 */
function history(core: Core, row: ChangeRow): Round[] {
  const { issue } = requestOf(row);
  return core.store.all<{ repair_json: string }>(`select a.repair_json from delivery_attempts a
    join deliveries d on d.delivery_id=a.delivery_id and d.rev=a.rev and d.kind='change'
    where a.repair_json is not null and ${issue ? "d.source_key glob ?" : "d.delivery_id=?"}
    order by a.rowid`, issue ? `change:issue:${issue.id}:${issue.rev}:*` : row.delivery_id)
    .map(r => (JSON.parse(r.repair_json) as Followup).round).filter((r): r is Round => !!r);
}

function groups(cases: ReviewCase[]) {
  const grouped = new Map<string, string[]>();
  for (const item of cases) {
    if (!(defect(item) || item.kind === "pass")) continue;
    const key = item.requirementId + " " + item.cause;
    const text = `${item.kind === "pass" ? "保住" : "复现"}输入 ${item.input}，应为 ${item.expected}，实测 ${item.actual}（${item.evidence}）`;
    grouped.set(key, [...new Set([...grouped.get(key) ?? [], text])]);
  }
  return [...grouped].map(([key, items]) => key + "\n" + items.join("\n")).join("\n");
}

export function priorCases(core: Core, row: ChangeRow) {
  const all = new Map<string, ReviewCase>();
  for (const one of basisOf(requestOf(row)).held ?? []) all.set(keyOf(one), one);
  for (const round of history(core, row)) for (const c of round.cases ?? []) if (relevant(c)) all.set(keyOf(c), c);
  return [...all.values()];
}

function contradiction(cases: ReviewCase[]) {
  const expected = new Map<string, string>();
  for (const one of cases.filter(c => defect(c) || c.kind === "pass")) {
    const key = JSON.stringify([one.requirementId, one.input]);
    if (expected.has(key) && expected.get(key) !== one.expected) return true;
    expected.set(key, one.expected);
  }
  return false;
}

/** 提交号、文案或问题数量本身都不能证明进展。看旧反例是否真的转为通过。 */
export function diagnose(core: Core, row: ChangeRow, reason: string, verdict: Reviewed, reviewId?: string) {
  const prior = history(core, row), last = prior.at(-1);
  const { cases, plan } = verdict.assessment ?? {};
  const old = priorCases(core, row), current = cases?.filter(relevant) ?? [];
  const blocked = current.filter(defect), ok = current.filter(c => c.kind === "pass");
  const failed = verdict.items.filter(c => c.verdict === "fail");
  const failures = distinct(blocked.length ? blocked.map(rootOf) : reviewId ? ["review"] : failed.map(c => c.requirementId));
  const resolved = distinct(ok.filter(c => old.some(o => keyOf(o) === keyOf(c) && defect(o))).map(keyOf));
  const regression = blocked.some(c => old.some(o => o.kind === "pass" && keyOf(o) === keyOf(c)));
  const progressed = resolved.length || !cases && verdict.items.some(i => i.verdict === "pass" && last?.failures.includes(i.requirementId));
  // 缺逐例证据只记材料不足。允许旧入口补交，不拿两份描述不同的意见断言同一缺陷没修好。
  const missing = !cases && !progressed && last && !last.cases && prior.length >= 2;
  const stalled = !last?.cases || !cases || progressed ? 0 : last.stalled + 1;
  const fresh = plan && !prior.some(p => p.plan === plan) && blocked.some(c =>
    old.some(o => keyOf(o) === keyOf(c) && o.evidence !== c.evidence));
  const basis = basisOf(requestOf(row)), now = core.clock.now(), remaining = 12 - prior.length;
  const known = new Set(old.filter(defect).map(keyOf));
  const restriction = basis.additions.find(a => a.act === basis.limited)?.words.split(/[，,。；;\n]/).find(s => /(?:只|仅).*(?:修|改|做|处理)/.test(s));
  const named = (c: ReviewCase) => c.cause.length > 1 && restriction?.endsWith(c.cause);
  const next = current.some(c => c.kind === "interface") || contradiction([...old, ...current]) ? "integrate"
    : basis.limited && (!blocked.length || blocked.some(c => !known.has(keyOf(c)) && !named(c))) ? "scope"
    : remaining <= 0 ? "budget" : missing || (regression || stalled >= 2) && !fresh || cases && !blocked.length ? "diagnose" : undefined;
  const stop = next && {
    integrate: "现有输入无法区分，需要集成者核实共享接口。保留反例，暂停相关补做，不扩大权限",
    scope: "主人限定了本轮范围，新增意见只记在原单，不再派修",
    budget: "已用完这版的补做预算，保留证据，等新授权",
    diagnose: missing ? "已补做两次，缺少逐个反例的复验记录，先核实根因和进展，再决定下一步"
      : regression ? "原先通过的相反样例再次失败，暂停返工，先核实回归根因"
      : stalled >= 2 ? "连续两次补做没有核实到进展，暂停返工，核实根因后凭新证据和不同方案继续"
      : "没有已核实的范围内缺陷，先核实反例，不派作者",
  }[next];
  const round: Round = { cases, plan, reason, reviewId, attemptId: row.attempt_id, failures, resolved,
    oid: core.changes?.forJob(row.job_id)?.candidate?.head ?? undefined, at: now, stalled: fresh ? 0 : stalled,
    remaining: stop ? remaining : remaining - 1, stop, next, ...(next === "diagnose" && { checkAt: now + 60_000 * 2 ** Math.min(stalled, 6) }) };
  const replay = new Map([...old, ...current].map(c => [keyOf(c), c]));
  const brief = [reason, plan, groups([...replay.values()])].filter(Boolean).join("\n");
  return { round, brief };
}

/** 结论由主脑整理，已记过的正反样例不能因一轮漏报而被静默抹掉。 */
export function checkReplay(core: Core, row: ChangeRow, cases?: ReviewCase[], items?: Verdict["items"]) {
  const old = priorCases(core, row);
  if (!old.length) return;
  // 普通验收核实同一候选的成功命令。独立评审由调用方核实同一版本、原评审和完整回执。
  const evidence = items && core.changes?.forJob(row.job_id)?.evidence;
  const seen = new Set(cases?.filter(c => c.kind === "pass" && (!items || items.some(item =>
    item.requirementId === c.requirementId && item.verdict === "pass" &&
    item.refs?.some(ref => evidence?.some(e => e.id === ref && e.exitCode === 0))))).map(keyOf));
  if (old.some(c => (defect(c) || c.kind === "pass") && !seen.has(keyOf(c))))
    throw new Refused("还有历史样例未复跑或缺本版通过证据，请核实正反输入并引用本轮成功的检查或请独立评审复核");
}
