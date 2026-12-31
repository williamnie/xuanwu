import type { Core } from "../../core.ts";
import { requestOf, type ChangeRow, type Verdict } from "../delivery/changeRow.ts";
import { completedReview } from "../delivery/managedReview.ts";
import { changeView } from "../delivery/changeView.ts";
import type { Candidate } from "../delivery/changeEvidence.ts";
import type { ReviewInput, ReviewReport } from "../delivery/reviewTypes.ts";

export interface IssueExecution {
  job: string; at: number; state: string; kind: "author" | "review";
  parentJob: string; deliveryId?: string; rev?: number; act?: string;
  oid?: string; reviewId?: string; opinion?: string; decision?: Verdict["reviewDecision"];
}
type Author = ChangeRow & {
  ref: string; started: number; state: string; node: string; attempt: string; candidate: string | null; snapshot: string | null;
  receipt: string | null;
};
type Review = {
  id: string; ref: string; started: number; state: string; node: string; phase: string;
  source_key: string; request_json: string; outcome_json: string | null;
};

/** 只认已绑定的候选和实际执行机。评审正文、历史提示、相同仓库或 SHA 均不能单独证明归属。 */
function reviewOf(row: Review, author: Author, parent: IssueExecution, candidate: Candidate): IssueExecution | undefined {
  const request = requestOf(author), input = JSON.parse(row.request_json) as ReviewInput;
  const { sourceKey, expected, target, deep } = input;
  if (input.source !== "change" || row.source_key !== "change:" + sourceKey || input.oid !== candidate.head ||
    row.node !== author.node || target.nodeId !== author.node || target.cwd !== request.target.cwd ||
    !expected || expected.root !== candidate.root || expected.gitDir !== candidate.gitDir ||
    expected.commonDir !== candidate.commonDir || expected.objectFormat !== candidate.objectFormat ||
    expected.branch !== candidate.branch) return;
  if (deep && deep.series !== (request.reviewLine?.series ?? author.delivery_id + "-" + author.rev)) return;
  const key = author.candidate!;
  if (sourceKey !== key && !(deep && (
    deep.previous && sourceKey === `${key}-${deep.previous}` ||
    sourceKey.startsWith(key + "-check-") && /^\d+$/.test(sourceKey.slice(key.length + 7))
  ))) return;
  const result = row.phase === "done" && row.outcome_json ? JSON.parse(row.outcome_json) as ReviewReport : undefined;
  const receipt = JSON.parse(author.receipt ?? "null");
  const verdict = receipt?.ok === true && receipt.agent?.trim() && receipt.thread?.trim() &&
    author.candidate_id === key && author.attempt_id === author.attempt && author.outcome_json
    ? JSON.parse(author.outcome_json) as Verdict : undefined;
  return { ...parent, kind: "review", job: row.ref, at: row.started, state: row.state, oid: input.oid, reviewId: row.id,
    opinion: result?.text ?? result?.findings.map(one => `${one.path}:${one.line} ${one.text}`).join("\n"),
    decision: result && verdict?.reviewId === row.id ? verdict.reviewDecision : undefined };
}

/** 详情与过程授权共用这条链。自动返工会更换当前 job，要遍历所有尝试，再按各自候选查评审。 */
export function readIssueExecutions(core: Core, issueId: number, legacy: string[] = []): IssueExecution[] {
  if (!Number.isSafeInteger(issueId) || issueId < 1) return [];
  // 普通旧任务与对话卡有程序派单历史。不得用这种历史把另一张卡的受管任务或独立评审认领过来。
  const runs: IssueExecution[] = [];
  if (legacy.length) {
    const onlyLegacy = core.changes ? `and not exists (
      select 1 from delivery_attempts a join deliveries d on d.delivery_id=a.delivery_id
        where a.job_ref='J'||j.id and d.source_key glob 'change:issue:*')` : "";
    const ids = legacy.filter(job => /^J[1-9]\d*$/.test(job)).map(job => Number(job.slice(1))).filter(Number.isSafeInteger);
    for (const row of core.store.all<{ job: string; state: string; at: number }>(`
      select 'J'||j.id job,j.state,j.started_at at from jobs j
      where j.kind='code' and j.id in (select value from json_each(?)) ${onlyLegacy}`, JSON.stringify(ids))) {
      runs.push({ ...row, parentJob: row.job, kind: "author" });
    }
  }
  if (!core.changes) return runs.sort(byTime);
  const authors = core.store.all<Author>(`select d.*,a.job_ref ref,a.created_at started,a.node_id node,
      a.attempt_id attempt,a.candidate_id candidate,j.state,c.snapshot_json snapshot,a.receipt_json receipt
    from deliveries d join delivery_attempts a on d.delivery_id=a.delivery_id and a.rev=d.rev
    join jobs j on j.id=cast(substr(a.job_ref,2) as integer) and 'J'||j.id=a.job_ref and j.kind='code'
    left join delivery_candidates c on c.delivery_id=d.delivery_id and c.rev=a.rev
      and c.attempt_id=a.attempt_id and c.candidate_id=a.candidate_id
    where d.kind='change' and d.source_key glob ? order by a.rowid`, `change:issue:${issueId}:*`);
  for (const row of authors) {
    const input = requestOf(row), { issue, act } = input;
    if (input.source !== "issue" || issue?.id !== issueId || row.node !== input.target.nodeId) continue;
    const author: IssueExecution = { job: row.ref, kind: "author", at: row.started, state: row.state,
      deliveryId: row.delivery_id, parentJob: row.ref, rev: issue.rev, act };
    runs.push(author);
    if (!row.snapshot || !row.candidate) continue;
    const candidate = JSON.parse(row.snapshot) as Candidate;
    if (!candidate.head) continue;
    const prefix = "change:" + row.candidate;
    // source_key 有唯一索引。只取这个候选的首评、补验和指定版本复核，不扫描全库报告。
    const reviews = core.store.all<Review>(`select r.delivery_id id,a.created_at started,r.source_key,r.request_json,
        r.phase,r.outcome_json,a.job_ref ref,a.node_id node,j.state
      from deliveries r join delivery_attempts a on a.delivery_id=r.delivery_id and a.rev=r.rev and a.attempt_id=r.attempt_id
      join jobs j on j.id=r.job_id and a.job_ref='J'||j.id and j.kind='code_look'
      where r.kind='review' and (r.source_key=? or r.source_key glob ?)`, prefix, prefix + "-*");
    for (const review of reviews) {
      const verified = reviewOf(review, row, author, candidate);
      if (verified?.decision) {
        const current = core.delivery?.get(review.id);
        if (!current || current.oid !== verified.oid || !completedReview(core, current)) verified.decision = undefined;
      }
      if (verified) runs.push(verified);
    }
  }
  return runs.sort(byTime);
}

function byTime(a: IssueExecution, b: IssueExecution) {
  return a.at - b.at || Number(a.job.slice(1)) - Number(b.job.slice(1));
}


export const missingAcceptance = "本版作者或评审回执不完整，需先核实原件";
export function verifiedChangeView(core: Core, row: ChangeRow) {
  const view = changeView(core.store, row);
  if (view.issue && view.verdict?.audit && (row.phase === "accepted" || row.phase === "delivered") &&
      !readIssueExecutions(core, view.issue.id).some(run => run.kind === "review" && run.state === "done" &&
        run.parentJob === view.jobRef && run.rev === view.issue!.rev && run.act === view.issue!.act &&
        run.reviewId === view.verdict!.reviewId && run.decision?.action === "accept")) {
    view.reviewState = "held";
    view.reason = missingAcceptance;
    view.phase = "blocked";
  }
  return view;
}
