import { Type, type Static } from "typebox";
import type { Core } from "../../core.ts";
import { Refused, type Turn } from "../../turn.ts";
import type { ChangeAuthor } from "./changeTypes.ts";
import { type ChangeRow, type EditReceipt, type Repair, type Request, type Verdict, requestOf } from "./changeRow.ts";
import { openDeepReview } from "./managedReview.ts";

const rowFor = (core: Core, ref: string) => core.store.get<ChangeRow>(
  "select * from deliveries where kind='change' and job_id=?", Number(ref.slice(1)));
const receiptFor = (core: Core, row: ChangeRow) => {
  const attempt = core.store.get("select receipt_json, repair_json from delivery_attempts where attempt_id=?", row.attempt_id);
  return { author: JSON.parse(attempt?.receipt_json ?? "null") as EditReceipt | null,
    repair: JSON.parse(attempt?.repair_json ?? "null") as Repair | null };
};

/** 只有同单、同修订、同执行位置的真实回执才能传递评审关系。 */
function lastLine(core: Core, row: ChangeRow, request: Request) {
  const verdict = JSON.parse(row.outcome_json ?? "null") as Verdict | null;
  const series = request.reviewLine?.series ?? row.delivery_id + "-" + row.rev;
  for (const id of [verdict?.reviewId, verdict?.audit?.prior, receiptFor(core, row).repair?.previousReview, request.reviewLine?.reviewId]) {
    const review = id && core.delivery?.get(id);
    if (review && review.phase === "done" && review.source === "change" && review.series === series && review.nodeId === request.target.nodeId)
      return { reviewId: review.deliveryId, series };
  }
}

export function carryReview(core: Core, request: Request, resume: ChangeAuthor): Request["reviewLine"] {
  const old = rowFor(core, resume.jobRef);
  if (!old) return;
  const origin = requestOf(old), { author } = receiptFor(core, old);
  if (!request.issue || origin.issue?.id !== request.issue.id || origin.issue.rev !== request.issue.rev ||
      origin.target.nodeId !== request.target.nodeId || origin.target.cwd !== request.target.cwd ||
      author?.agent !== resume.agent || author?.thread !== resume.thread) return;
  return lastLine(core, old, origin);
}

export const RecheckIssue = Type.Object({
  issue: Type.Integer({ minimum: 1 }), job: Type.String({ pattern: "^J[1-9][0-9]{0,15}$" }),
  oid: Type.String({ pattern: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", description: "原卡已交回的完整提交号，不能拿当前 HEAD 代替" }),
  thread: Type.Optional(Type.String({ pattern: "^[0-9a-f-]{36}$", description: "仅首次接回历史评审时填主人这次指定的 Codex 会话号" })),
  question: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
}, { additionalProperties: false });

/** 原交付仍归原卡。只允许重新读一版已有提交，不能借复核开工、发布或者解锁下游。 */
export function recheckIssue(core: Core, turn: Turn, input: Static<typeof RecheckIssue>) {
  const { issue, job, oid, thread, question } = input;
  const [mail] = turn.mails;
  if (turn.void || turn.from !== "owner" || turn.mails.length !== 1 || mail?.who !== "owner" ||
      !new RegExp(`#${issue}(?!\\d)`).test(mail.body) || !new RegExp(`\\b${job}\\b`).test(mail.body) ||
      !mail.body.includes(oid) || (thread && !mail.body.includes(thread)))
    throw new Refused("请在同一句话里指定 Issue、原工作编号和完整提交号，首次接回还需要原评审会话号");
  const row = rowFor(core, job);
  if (!row || !row.candidate_id || row.phase !== "blocked") throw new Refused("只能复核已经停在等你、且有交付记录的原任务");
  const request = requestOf(row), view = core.changes?.forJob(row.job_id);
  const target = request.issue && { ...request.issue, act: request.act, job, deliveryId: row.delivery_id };
  if (!target || target.id !== issue || request.source !== "issue" ||
      !core.packages.some(p => p.changeIssueCurrent?.(target, true) && p.reportIssue?.(issue)?.status === "needs_user") ||
      !view?.candidate || view.candidate.head !== oid || !view.candidate.commits?.some(one => one.oid === oid) || !view.before)
    throw new Refused("这次交付的版本、原卡或工作编号已经变了，没有派评审");
  const { author } = receiptFor(core, row);
  if (!author?.ok || !author.thread || !author.agent || author.thread === thread) throw new Refused("无法确认作者与评审相互独立");
  const previous = lastLine(core, row, request);
  if (thread && (previous || request.target.nodeId !== "local")) throw new Refused("已有绑定时不能更换评审会话，外部旧会话也只能在本机核实");
  if (!previous && !thread) throw new Refused("没有原评审绑定，请主人明确指定原评审会话，不另开会话");
  const audit = { mail: mail.id, prior: previous?.reviewId };
  const { candidate, before } = view;
  const result = core.store.tx(() => {
    const reviewId = openDeepReview(core, row, candidate, before, author, previous?.reviewId,
      question?.trim() || "对照之前的问题，确认还有没有阻断，直接说意见。", { mail: mail.id, thread });
    const review = core.delivery!.get(reviewId)!;
    if (review.phase !== "preparing") throw new Refused("这次复核已经登记，不能重复派发");
    const verdict: Verdict = { deep: true, items: view.verdict?.items ?? [], reviewId, audit };
    const now = core.clock.now();
    if (!core.store.run(`update deliveries set phase='reviewing',version=version+1,outcome_json=?,updated_at=?
        where delivery_id=? and version=? and attempt_id=? and phase='blocked'`,
      JSON.stringify(verdict), now, row.delivery_id, row.version, row.attempt_id))
      throw new Refused("这次交付已经变化");
    core.store.run("update delivery_attempts set state='reviewing',updated_at=? where attempt_id=?", now, row.attempt_id);
    return review.jobRef;
  });
  core.changed();
  return `已登记原会话只读复核 ${result}，收到原话再作判断。没有派作者或放行依赖。`;
}

export function auditDecision(core: Core, row: ChangeRow, verdict: Verdict) {
  const { action, reason } = verdict.reviewDecision!;
  if (action !== "accept" && action !== "hold") throw new Refused("单独复核不能授权写入");
  const oid = core.changes!.forJob(row.job_id)!.candidate!.head!;
  const text = `${oid.slice(0, 12)} ${action === "accept" ? "技术复核通过" : "复核暂未通过"}，尚未放行。${reason}`;
  core.store.tx(() => {
    const now = core.clock.now();
    if (!core.store.run(`update deliveries set phase='blocked',version=version+1,outcome_json=?,reason=?,updated_at=?
      where delivery_id=? and version=? and attempt_id=? and phase='checking'`,
      JSON.stringify(verdict), text, now, row.delivery_id, row.version, row.attempt_id)) throw new Refused("已处理，不能重复决定");
    core.store.run("update delivery_attempts set state='blocked',updated_at=? where attempt_id=?", now, row.attempt_id);
  });
  core.changed();
  return text;
}
