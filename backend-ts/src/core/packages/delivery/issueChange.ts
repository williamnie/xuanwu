import { basename } from "node:path";
import type { Core } from "../../core.ts";
import { Refused } from "../../turn.ts";
import type { EditReceipt, Repair, Request } from "./changeRow.ts";
import type { ChangeAuthor, ChangeTarget, ChangeTransport } from "./changeTypes.ts";

export interface IssueBinding { id: number; rev: number; act: string; job: string; deliveryId: string }

type Attempt = {
  delivery_id: string; request_json: string; phase: string; node_id: string; job_ref: string;
  receipt_json: string | null; repair_json: string | null; candidate_id: string | null;
};

const lost = () => new Refused("找不到能核实的原作者会话，没有另开会话");
const validJob = (ref: unknown): ref is string =>
  typeof ref === "string" && /^J[1-9]\d*$/.test(ref) && Number.isSafeInteger(Number(ref.slice(1)));

/** 只认原单执行回执。补做可能在拿到线程前就失败，此时工作编号已换，真正的执行器底账仍在上一次。 */
export function resolveIssueAuthor(core: Core, job: string, issueId: number, target: ChangeTarget, agent?: unknown): ChangeAuthor | undefined {
  if (!validJob(job)) throw lost();
  const previous = core.store.get<Attempt>(`
    select d.delivery_id,d.request_json,d.phase,a.node_id,a.job_ref,a.receipt_json,a.repair_json,a.candidate_id
    from deliveries d join delivery_attempts a on a.delivery_id=d.delivery_id and a.rev=d.rev and a.attempt_id=d.attempt_id
    where d.kind='change' and d.job_id=? and a.job_ref=?
  `, Number(job.slice(1)), job);
  if (!previous) throw lost();
  const input = JSON.parse(previous.request_json) as Request;
  const check = (attempt: Attempt) => {
    const origin = JSON.parse(attempt.request_json) as Request;
    if (origin.source !== "issue" || origin.issue?.id !== issueId || origin.issue.rev !== input.issue?.rev ||
        origin.target.nodeId !== target.nodeId || origin.target.cwd !== target.cwd || attempt.node_id !== target.nodeId)
      throw new Refused("这张单原来的执行机或项目变了，请重新核对");
    if (!["blocked", "stopped", "failed", "delivered", "manual", "accepted"].includes(attempt.phase)
        || core.effects?.activeFor(attempt.delivery_id).length) throw new Refused("上一次还没确认停下，请先核对");
  };
  check(previous);
  const current = JSON.parse(previous.receipt_json ?? "{}") as Partial<EditReceipt>;
  const repair = JSON.parse(previous.repair_json ?? "null") as Repair | null;
  const bound = repair?.author ?? input.resume;
  const match = (attempt: Attempt, author: Partial<EditReceipt>) => {
    if (!author.agent?.trim() || !author.thread?.trim() ||
        (current.agent && author.agent !== current.agent) || (current.thread && author.thread !== current.thread) ||
        (bound && (author.agent !== bound.agent || author.thread !== bound.thread))) throw lost();
    // 主人显式换代理仍按新派单处理；代理没变就必须续接，不能由执行器自行降级。
    const named = typeof agent === "string" ? agent.trim().replace(/^@/, "").split("@")[0].trim().toLowerCase() : "";
    if (named && named !== author.agent) return;
    return { jobRef: attempt.job_ref, agent: author.agent, thread: author.thread, requireSession: true as const };
  };
  if (current.agent && current.thread) return match(previous, current);

  // 沿明确的补做或再排队指针核实原件。无指针的历史格式只回看同一笔交付，绝不跨单按目录猜测。
  if (bound && (!validJob(bound.jobRef) || Number(bound.jobRef.slice(1)) >= Number(job.slice(1)))) throw lost();
  const history = core.store.all<Attempt>(`
    select d.delivery_id,d.request_json,d.phase,a.node_id,a.job_ref,a.receipt_json,a.repair_json,a.candidate_id
    from deliveries d join delivery_attempts a on a.delivery_id=d.delivery_id and a.rev=d.rev
    where d.kind='change' and ${bound ? "a.job_ref=?" : "d.delivery_id=? and a.attempt_id<>d.attempt_id"}
    order by a.rowid desc
  `, bound?.jobRef ?? previous.delivery_id);
  for (const attempt of history) {
    if (repair && attempt.delivery_id !== previous.delivery_id) throw lost();
    check(attempt);
    const receipt = JSON.parse(attempt.receipt_json ?? "{}") as Partial<EditReceipt>;
    if (receipt.agent && receipt.thread) return match(attempt, receipt);
    if (receipt.agent && receipt.agent !== current.agent || receipt.thread) throw lost();
  }
  if (bound || repair || history.length || input.reviewLine || previous.candidate_id || current.agent || current.thread) throw lost();
  // 初次派单尚未启动过执行器，允许按原配置重试。
  return undefined;
}

/** 看板重新排队只接回同一单、同一执行机、同一目录的原作者。新的一轮仍须重新取证。 */
export function issueContinuation(core: Core, previous: unknown, id: number, target: ChangeTarget, agent: unknown): ChangeAuthor | undefined {
  if (previous === undefined || previous === null) return;
  if (!validJob(previous)) throw lost();
  return resolveIssueAuthor(core, previous, id, target, agent);
}

/** 只从已绑定的看板记录取原件。传输途中取消或掉线时不能派出缺图的交代单。 */
export async function sendIssueImages(core: Core, transport: ChangeTransport, nodeId: string, issue: number,
  job: string, images: (() => string[]) | undefined, active: () => boolean) {
  if (!images) return;
  if (!transport.transferIssueImage) throw new Refused("这台电脑还不能接收图片，这次没有开工");
  const log = core.journal.log({ job }), names: string[] = [];
  for (const path of images()) {
    const remote = await transport.transferIssueImage(nodeId, path, log, active);
    if (!active() || !remote) throw new Refused("图片没传完，这次没有开工");
    names.push(basename(remote));
  }
  return { id: issue, images: names };
}
