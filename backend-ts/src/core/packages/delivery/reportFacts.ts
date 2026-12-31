import { missingAcceptance } from "../issues/executions.ts";
import type { Core } from "../../core.ts";
import { direct, requestedBranch } from "./agentDispatch.ts";
import { branchName, roundCommits } from "./handover.ts";
import type { Candidate } from "./changeEvidence.ts";
import { requestOf, type ChangeRow, type Phase, type Request, type Verdict } from "./changeRow.ts";
import type { ChangeFacts, Preflight } from "./changeTypes.ts";
import type { EffectPlan, EffectRepo, EffectSource, ReleaseObservation } from "./effectTypes.ts";

const phases: Record<Phase, string> = {
  preparing: "准备中", editing: "进行中", capturing: "核对改动中", checking: "待验收", verifying: "核对验收中",
  accepted: "技术验收通过，待放行", reviewing: "复查中", ready: "待交付确认", blocked: "交付受阻", unknown: "结果未知", failed: "失败",
  stopped: "已停止", delivered: "交付已结束", manual: "主人手动结束",
};
type Snapshot = ChangeRow & { snapshot_json: string | null; baseline_json: string | null; profile_json: string | null };
type Effect = { plan: EffectPlan; source: EffectSource; release?: ReleaseObservation };
const sameRepo = (a: EffectRepo, b: EffectRepo) => a.root === b.root && a.gitDir === b.gitDir &&
  a.commonDir === b.commonDir && a.objectFormat === b.objectFormat;

function acceptance(core: Core, row: Snapshot, verdict?: Verdict) {
  const items = verdict?.items ?? [];
  const count = (result: string) => items.filter(item => item.verdict === result).length;
  const parts = [phases[row.phase]];
  if (items.length) parts.push(`验收记录：${count("pass")} 项通过`);
  else if (!verdict?.audit) parts.push("没有逐项验收记录");
  if (count("fail")) parts.push(`${count("fail")} 项未通过`);
  if (count("unknown")) parts.push(`${count("unknown")} 项未核实`);
  if (verdict?.awaitingReview) parts.push("独立评审已回复，等玄武核实，尚未决定是否返工");
  else if (verdict?.reviewDecision?.action === "accept") parts.push("玄武已核对评审意见，接受本版：" + verdict.reviewDecision.reason);
  if (verdict?.notes?.length) parts.push("复查仍有未核实项");
  else if (verdict?.reviewId && !verdict.awaitingReview && !verdict.reviewDecision) {
    const review = core.delivery?.get(verdict.reviewId);
    parts.push(review?.phase === "done" && review.source === "change" && (review.sourceKey === row.candidate_id || review.series === row.delivery_id + "-" + row.rev) && review.result
      ? review.result.text ? "复查已回复，尚未确认结论" : `复查发现 ${review.result.findings.length} 个问题` : "复查结果未核实");
  }
  return parts.join("，");
}

// 旧交付先推后上，须核对同一轮的原目标。这里只读记录，不调用会推进状态的 checkAction。
function effectOf(core: Core, row: Snapshot, request: Request, candidate: Candidate): Effect | undefined {
  if (!core.effects) return;
  const saved = core.store.get<{ plan_json: string; source_json: string; release_json: string | null }>(`
    select plan_json,source_json,release_json from delivery_effects
    where delivery_id=? and rev=? and candidate_id=? and state not in ('planned','authorized','void','notStarted')
    order by kind='deploy' desc limit 1`, row.delivery_id, row.rev, row.candidate_id);
  if (!saved) return;
  const plan = JSON.parse(saved.plan_json) as EffectPlan, source = JSON.parse(saved.source_json) as EffectSource;
  if (plan.target.ref !== plan.profile.ref || plan.target.targetKey !== plan.profile.targetKey ||
    ![plan, source].every(binding => binding.deliveryId === row.delivery_id && binding.attemptId === row.attempt_id &&
    binding.candidateId === row.candidate_id && binding.rev === row.rev && binding.oid === candidate.head &&
    binding.nodeId === request.target.nodeId && binding.cwd === request.target.cwd && sameRepo(binding.repository, candidate))) return;
  return { plan, source, release: saved.release_json ? JSON.parse(saved.release_json) : undefined };
}

async function remoteHead(core: Core, row: Snapshot, { target }: Request, candidate: Candidate, effect?: Effect) {
  const transport = core.options.changes!;
  if (effect && core.options.effects) {
    const { plan, source } = effect;
    const facts = await core.options.effects.facts(source, plan.profile, "verify");
    if (sameRepo(facts.repository, candidate) && facts.target.targetKey === plan.target.targetKey && facts.target.ref === plan.target.ref)
      return facts.remoteBefore;
    return;
  }
  const before = row.baseline_json ? JSON.parse(row.baseline_json) as ChangeFacts : undefined;
  if (before?.remoteKey) {
    const found = await transport.changeRemote?.(target, candidate, before.remoteKey);
    return found?.key === before.remoteKey ? found.head : undefined;
  }
  if (row.profile_json) {
    const { profile } = JSON.parse(row.profile_json) as Preflight;
    const found = await transport.changePreflight?.(target, candidate);
    if (found && found.profile.targetKey === profile.targetKey && found.profile.ref === profile.ref) return found.remoteBefore;
  }
}

async function remoteFact(core: Core, row: Snapshot, request: Request, candidate: Candidate, effect?: Effect, signal?: AbortSignal) {
  const unknown = "远端未核实", oid = candidate.head;
  if (!oid || !candidate.hasRemote || !candidate.branch) return unknown;
  const head = await remoteHead(core, row, request, candidate, effect);
  if (signal?.aborted || core.dead || head === undefined) return unknown;
  if (head === null) return "当前远端分支不存在";
  if (head === oid) return "远端已包含该提交";
  // 原电脑用 git rev-list --left-right 比较双方历史。远端更新后不能只看两个提交号是否相等。
  const seen = await core.options.changes!.changeHandover(request.target, { base: oid, tip: head });
  if (!seen.ok || seen.tip !== head || !sameRepo(seen.repository, candidate)) return unknown;
  return seen.lost ? "当前远端分支不含该提交" : "远端已包含该提交，且有后续提交";
}

function verified(plan: EffectPlan, seen?: ReleaseObservation) {
  const checks = plan.profile.verify?.checks;
  return !!checks?.length && seen?.state === "succeeded" && !!seen.runId &&
    seen.sourceOid === plan.oid && seen.servedVersion === plan.oid && checks.every(name => seen.checks[name] === true);
}

async function live(core: Core, { plan, release }: Effect) {
  if (!(plan.kind === "deploy" || plan.profile.trigger === "auto") || !plan.profile.verify?.checks.length) return false;
  const seen = await core.options.effects?.release?.(plan);
  return verified(plan, seen) && (!release?.runId || seen?.runId === release.runId);
}

/** 给汇报用的事实，不带执行器原话、目录、远端地址或命令输出。 */
export async function reportFacts(core: Core, job: string, signal?: AbortSignal): Promise<string> {
  if (core.dead || signal?.aborted || !core.changes || !/^J[1-9]\d*$/.test(job)) return "";
  const row = core.store.get<Snapshot>(`
    select d.*,c.snapshot_json,a.baseline_json,a.profile_json from deliveries d
    left join delivery_candidates c on c.candidate_id=d.candidate_id and c.delivery_id=d.delivery_id and c.rev=d.rev and c.attempt_id=d.attempt_id
    left join delivery_attempts a on a.attempt_id=d.attempt_id and a.delivery_id=d.delivery_id and a.rev=d.rev
    where d.kind='change' and d.job_id=?`, Number(job.slice(1)));
  if (!row) return "";
  const conclusion = row.outcome_json && JSON.parse(row.outcome_json)?.conclusion;
  if (conclusion && (row.phase === "delivered" || row.phase === "manual")) return conclusion.note + " 这是结单时的记录，不代表当前线上版本。";
  const request = requestOf(row), verdict = row.outcome_json ? JSON.parse(row.outcome_json) as Verdict : undefined;
  if (verdict?.audit && verdict.reviewDecision?.action === "accept" && core.changes.forJob(row.job_id)?.reviewState === "held") return missingAcceptance;
  const accepted = acceptance(core, row, verdict);
  const candidate = row.snapshot_json ? JSON.parse(row.snapshot_json) as Candidate : undefined;
  const effect = candidate?.head ? effectOf(core, row, request, candidate) : undefined;
  // 没提交时，候选版本也可能带着开工前的 HEAD。只有明确交付已有版本或原交付绑定了该版本时才沿用。
  if (!candidate?.head || !request.shipOnly && !effect && !candidate.commits?.length)
    return accepted + "。没有核实到本次提交，远端和当前线上版本未核实。";
  const start = row.baseline_json ? JSON.parse(row.baseline_json) as ChangeFacts : undefined;
  if (start && !direct(request) && !request.shipOnly && !effect && candidate.outbound !== "changed" && !roundCommits(start, candidate).length)
    return accepted + "。仅沿用原有版本，没有核实到本次提交，远端和当前线上版本未核实。";
  const parts = [accepted, `交付时记录的版本 ${candidate.head.slice(0, 12)}${candidate.unnamed ? "（按时间推测，归属未核实）" : ""}`];
  if (candidate.missing?.length || candidate.lost || candidate.uncommitted) parts.push("交付时仍有改动未核实或未提交");
  const branch = branchName(effect?.plan.target.ref ?? candidate.branch);
  const requested = request.dispatch === "push" && requestedBranch(request);
  if (requested && requested !== branch) parts.push(`提交所在分支为 ${branch}，指定的远端分支 ${requested} 未核实`);
  else parts.push(`分支 ${branch}：` + await remoteFact(core, row, request, candidate, effect, signal).catch(() => "远端未核实"));
  if (core.dead || signal?.aborted) return "";
  const current = effect && await live(core, effect).catch(() => false);
  if (!current && (request.dispatch === "deploy" && verdict?.live || effect && verified(effect.plan, effect.release)))
    parts.push("验收时曾核实该版本上线");
  parts.push(current ? "当前线上版本已核实为该提交" : "当前线上版本未核实");
  return core.dead || signal?.aborted ? "" : parts.join("。") + "。";
}
