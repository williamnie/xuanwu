import { Type, type Static } from "typebox";
import type { Core } from "../../core.ts";
import { peekIssue } from "../../context/progress.ts";
import { filesOf } from "../../attachments.ts";
import type { Mail } from "../../inbox.ts";
import { Refused, type Turn } from "../../turn.ts";
import type { ChangeAuthor } from "./changeTypes.ts";
import { type ChangeRow, type EditReceipt, type Repair, type Request, type Verdict, requestOf } from "./changeRow.ts";
import { resolveIssueAuthor } from "./issueChange.ts";
import { readIssueExecutions } from "../issues/executions.ts";
import { completedReview, openDeepReview } from "./managedReview.ts";
import { businessHeld } from "../../collaboration/commands.ts";
import { sameBasis } from "./reviewBasis.ts";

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
    if (review && completedReview(core, review) && review.phase === "done" && review.source === "change" && review.series === series && review.nodeId === request.target.nodeId)
      return { reviewId: review.deliveryId, series };
  }
}

export function carryReview(core: Core, request: Request, resume: ChangeAuthor): Request["reviewLine"] {
  const old = core.store.get<ChangeRow & { original: string }>(`select d.*,a.receipt_json original from deliveries d
    join delivery_attempts a on a.delivery_id=d.delivery_id and a.rev=d.rev where d.kind='change' and a.job_ref=?`, resume.jobRef);
  if (!old) return;
  const origin = requestOf(old), author = JSON.parse(old.original ?? "null") as EditReceipt | null;
  if (!request.issue || origin.issue?.id !== request.issue.id || origin.issue.rev !== request.issue.rev ||
      origin.target.nodeId !== request.target.nodeId || origin.target.cwd !== request.target.cwd ||
      author?.agent !== resume.agent || author?.thread !== resume.thread) return;
  return lastLine(core, old, origin);
}

export const RecheckIssue = Type.Object({
  issue: Type.Integer({ minimum: 1 }), job: Type.Optional(Type.String({ pattern: "^J[1-9][0-9]{0,15}$" })),
  oid: Type.Optional(Type.String({ pattern: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", description: "可省略。只用于核实主人点名的版本" })),
  thread: Type.Optional(Type.String({ pattern: "^[0-9a-f-]{36}$", description: "仅首次接回历史评审时填主人这次指定的 Codex 会话号" })),
  question: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
}, { additionalProperties: false });

/** 这类简短指令不要求主脑查表再复述内部编号，权限只取自本轮主人原话和原卡。 */
export function reviewNumber(body: string) {
  const parsed = /^(?:请|麻烦)?\s*(?:再看看|再看下|再看一下|再复核一下|再复核|再复查一下|再复查)\s*(?:issue\s*)?[#＃]?\s*([1-9]\d{0,14})(?:\s*号)?[。！!？?]?\s*$/i.exec(body.trim());
  return parsed ? Number(parsed[1]) : undefined;
}

/** 整封就这一句。带了附件、是在答别的问题、挂着别的待办的，要求可能写在别处，不能只看这几个字。 */
const alone = (mail: Mail) => mail.note || mail.todo || filesOf(mail).length ? undefined : reviewNumber(mail.body);

/** 能不能当场去请原评审。只看不写，看板也不顺手同步。 */
export function quickReview(core: Core, turn: Turn): number | undefined {
  const [mail] = turn.mails;
  if (turn.from !== "owner" || turn.mails.length !== 1 || mail?.who !== "owner" || !core.delivery || !core.changes) return undefined;
  const issue = alone(mail);
  return issue && peekIssue(core, issue)?.deliveryId ? issue : undefined;
}

export function ownerReview(core: Core, turn: Turn) {
  const issue = quickReview(core, turn);
  if (!issue) return;
  try { return recheckIssue(core, turn, { issue }); }
  catch (error) { if (error instanceof Refused) return error.message; throw error; }
}

export function recheckIssue(core: Core, turn: Turn, input: Static<typeof RecheckIssue>) {
  const { issue, thread, question } = input;
  const [mail] = turn.mails;
  if (turn.void || turn.from !== "owner" || turn.mails.length !== 1 || mail?.who !== "owner" ||
      !(reviewNumber(mail.body) === issue || new RegExp(`(?:[#＃]|\\bissue\\s*)${issue}(?!\\d)`, "i").test(mail.body)) ||
      (thread && !mail.body.includes(thread)))
    throw new Refused("请在本轮指定要复核的 Issue");
  const card = core.packages.find(p => p.reportIssue)?.reportIssue?.(issue);
  if (!card?.job || !card.deliveryId || !["needs_user", "doing"].includes(card.status))
    throw new Refused("这张卡还没有可以复核的交付记录，未派新任务");
  const job = card.job, row = rowFor(core, job);
  if (!row || row.delivery_id !== card.deliveryId || (input.job && input.job !== job))
    throw new Refused("原卡绑定的作者任务已变化，没有派评审");
  const request = requestOf(row), view = core.changes?.forJob(row.job_id);
  const target = request.issue && { ...request.issue, act: request.act, job, deliveryId: row.delivery_id };
  if (!target || target.id !== issue || request.source !== "issue" || businessHeld(core, row.job_id) || !sameBasis(core, request) ||
      !core.packages.some(p => p.changeIssueCurrent?.(target, true)))
    throw new Refused("这次交付的原卡或修订已经变化，没有派评审");
  if (view?.verdict?.audit && !["blocked", "accepted", "failed", "stopped"].includes(row.phase))
    return `Issue #${issue} 正在${view.reviewState === "repairing" ? "由原作者补做" : "复核"}，没有重复派发。`;
  const oid = view?.candidate?.head;
  if (card.status !== "needs_user" || !["blocked", "accepted"].includes(row.phase) || !row.candidate_id ||
      !oid || input.oid && input.oid !== oid || !view?.candidate?.commits?.some(one => one.oid === oid) || !view.before)
    throw new Refused("当前没有同一版可以复核的提交，没有派评审");
  const { author } = receiptFor(core, row);
  const writer = resolveIssueAuthor(core, job, issue, request.target, request.args.agent);
  if (!author?.ok || !writer || author.thread !== writer.thread || writer.thread === thread)
    throw new Refused("无法确认作者与评审相互独立");
  const previous = lastLine(core, row, request);
  if (thread && (previous || request.target.nodeId !== "local")) throw new Refused("已有绑定时不能更换评审会话，外部旧会话也只能在本机核实");
  if (!previous && !thread) throw new Refused("没有可验证的原评审会话，未另开会话");
  if (view.verdict?.audit?.mail === mail.id) return "已处理过这次复核，没有重复投递。";
  const canRepair = alone(mail) === issue && request.limit === "commit" && !request.shipOnly &&
    (!request.dispatch || request.dispatch === "local") && !request.error;
  const audit = { mail: mail.id, prior: previous?.reviewId, canRepair };
  const { candidate, before } = view;
  const result = core.store.tx(() => {
    const reviewId = openDeepReview(core, row, candidate, before, author, previous?.reviewId,
      question?.trim() || "对照之前的问题，确认还有没有阻断，直接说意见。", { mail: mail.id, thread });
    const review = core.delivery!.get(reviewId)!;
    if (review.phase !== "preparing") throw new Refused("这次复核已经登记，不能重复派发");
    const verdict: Verdict = { deep: true, items: view.verdict?.items ?? [], reviewId, audit };
    const now = core.clock.now();
    if (!core.store.run(`update deliveries set phase='reviewing',version=version+1,outcome_json=?,updated_at=?
        where delivery_id=? and version=? and attempt_id=? and phase in ('blocked','accepted')`,
      JSON.stringify(verdict), now, row.delivery_id, row.version, row.attempt_id))
      throw new Refused("这次交付已经变化");
    core.store.run("update delivery_attempts set state='reviewing',updated_at=? where attempt_id=?", now, row.attempt_id);
    return review.jobRef;
  });
  core.changed();
  return `已请原评审复核 #${issue}（${result}）。${canRepair ? "发现需要修正的问题会交回原作者，修好再复核。" : "这次只读，不派作者。"}不会放行下游。`;
}

/** 旧版的明确通过也落在 blocked。只校正仍绑定原卡、同版本且确有成功评审回执的记录，不重派、不放行。 */
export function recoverAcceptedReviews(core: Core) {
  if (!core.changes || !core.delivery) return;
  for (const row of core.store.all<ChangeRow>(`select * from deliveries where kind='change' and phase='blocked'
      and json_extract(outcome_json,'$.audit.mail') is not null and json_extract(outcome_json,'$.reviewDecision.action')='accept'`)) {
    const request = requestOf(row), verdict = JSON.parse(row.outcome_json!) as Verdict;
    if (!request.issue || !verdict.reviewId || verdict.awaitingReview || !receiptFor(core, row).author?.ok ||
      businessHeld(core, row.job_id) || !sameBasis(core, request)) continue;
    const { id, rev } = request.issue, job = "J" + row.job_id;
    const card = core.packages.find(p => p.reportIssue)?.reportIssue?.(id);
    if (card?.status !== "needs_user" || card.deliveryId !== row.delivery_id || card.job !== job ||
        card.rev !== rev || card.act !== request.act || card.deliveryVersion !== row.version) continue;
    const trusted = readIssueExecutions(core, id).some(run => run.parentJob === job && run.reviewId === verdict.reviewId &&
      run.state === "done" && run.decision?.action === "accept");
    const review = core.delivery.get(verdict.reviewId);
    if (trusted && review && completedReview(core, review)) saveDecision(core, row, verdict);
  }
}

export function auditDecision(core: Core, row: ChangeRow, verdict: Verdict) {
  const text = saveDecision(core, row, verdict);
  core.changed();
  return text;
}

function saveDecision(core: Core, row: ChangeRow, verdict: Verdict) {
  const { action, reason } = verdict.reviewDecision!;
  if (action !== "accept" && action !== "hold") throw new Refused("单独复核不能授权写入");
  const oid = core.changes!.forJob(row.job_id)!.candidate!.head!;
  const review = verdict.reviewId && core.delivery?.get(verdict.reviewId);
  if (!review || !review.result || review.oid !== oid || review.phase !== "done") throw new Refused("找不到对应版本的复核回执");
  const accepted = action === "accept", phase = accepted ? "accepted" : "blocked";
  const text = `${oid.slice(0, 12)} ${accepted ? "技术复核通过，待放行" : "复核暂未通过"}（${review.jobRef}）。${reason}`;
  core.store.tx(() => {
    const now = core.clock.now();
    if (!core.store.run(`update deliveries set phase=?,version=version+1,outcome_json=?,reason=?,updated_at=?
      where delivery_id=? and version=? and attempt_id=? and phase=?`,
      phase, JSON.stringify(verdict), text, now, row.delivery_id, row.version, row.attempt_id, row.phase)) throw new Refused("已处理，不能重复决定");
    core.store.run("update delivery_attempts set state=?,updated_at=? where attempt_id=?", phase, now, row.attempt_id);
    // 原作者真正交回了这一版，只是旧交付判断失败。保留历史事件与原始回执，纠正当前任务状态。
    if (accepted && receiptFor(core, row).author?.ok)
      core.store.run("update jobs set state='done' where id=? and state='failed'", row.job_id);
  });
  return text;
}
