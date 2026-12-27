import { basename } from "node:path";
import type { Core } from "../../core.ts";
import { Refused } from "../../turn.ts";
import type { ChangeAuthor, ChangeTarget, ChangeTransport } from "./changeTypes.ts";

export interface IssueBinding { id: number; rev: number; act: string; job: string; deliveryId: string }

/** 看板重新排队只接回同一单、同一执行机、同一目录的原作者。新的一轮仍须重新取证。 */
export function issueContinuation(core: Core, previous: unknown, id: number, target: ChangeTarget, agent: unknown): ChangeAuthor | undefined {
  if (typeof previous !== "string" || !/^J[1-9]\d*$/.test(previous)) return;
  const old = core.store.get<{ request_json: string; receipt_json: string | null; phase: string; delivery_id: string }>(`
    select d.request_json, a.receipt_json, d.phase, d.delivery_id from deliveries d
    join delivery_attempts a on a.attempt_id=d.attempt_id where d.kind='change' and d.job_id=?
  `, Number(previous.slice(1)));
  if (!old) return;
  const input = JSON.parse(old.request_json);
  if (input.issue?.id !== id || input.target.nodeId !== target.nodeId || input.target.cwd !== target.cwd) {
    throw new Refused("这张单原来的执行机或项目变了，请重新核对");
  }
  if (!["blocked", "stopped", "failed", "delivered", "manual"].includes(old.phase)
    || core.effects?.activeFor(old.delivery_id).length) throw new Refused("上一次还没确认停下，请先核对");
  const author = JSON.parse(old.receipt_json ?? "{}");
  if (!author.agent || !author.thread || agent && agent !== author.agent) return;
  return { jobRef: previous, agent: author.agent, thread: author.thread };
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
