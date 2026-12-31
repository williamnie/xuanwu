import type { Core } from "../../core.ts";
import { businessHeld } from "../../collaboration/commands.ts";
import { Refused, type Turn } from "../../turn.ts";
import { assessment, type Reviewed } from "../delivery/reviewLoop.ts";
import { type ChangeRow, requestOf } from "../delivery/changeRow.ts";
import { isChangeCheck, type ReviewCase } from "../delivery/changeChecks.ts";
import { reserveRepair } from "../delivery/issueChange.ts";
import { sameBasis } from "../delivery/reviewBasis.ts";
import type { Issue } from "./book.ts";

type Stop = NonNullable<Reviewed["diagnosis"]>;
type Claim = { key: string; owner: string };
export type Handoff = {
  key: string; issue: number; rev: number; attempt: string; oid: string; cases: ReviewCase[]; reason: string;
};
export interface ContractDesk {
  /** 本地持久队列。同一交接号重放必须返回已有的认领，不得重复投递。 */
  receive(handoff: Handoff): Claim | undefined;
  resolution(key: string): (Claim & { baseline: string; evidence: string }) | undefined;
}
const deskOf = (core: Core) => (core.packages.find(p => p.id === "issues") as { contracts?: ContractDesk } | undefined)?.contracts;
const prefix = (id: number, stop: Stop) => `issue-report:${id}:diagnose-${stop.attemptId}`;
const claimKey = (attempt: string) => "contract-received:" + attempt;
export const announcedKey = (attempt: string) => "diagnosis-notified:" + attempt;
export const announced = (core: Core, attempt: string) =>
  !!core.store.get("select 1 from journal where kind='mark' and text=?", announcedKey(attempt));
function claimOf(core: Core, stop: Stop) {
  const row = core.store.get("select status from journal where kind='mark' and text=?", claimKey(stop.attemptId));
  return row ? JSON.parse(row.status) as Claim : undefined;
}
function resolved(core: Core, claim: Claim) {
  const receipt = deskOf(core)?.resolution(claim.key);
  if (receipt?.key === claim.key && receipt.owner === claim.owner && receipt.evidence.trim() &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(receipt.baseline)) return receipt;
}

export function deferredDiagnosis(core: Core, id: number, stop: Stop) {
  // 兼容只带诊断标记的旧状态。没有可核对的尝试号不能替主人生成决定。
  if (!stop.attemptId || stop.checkAt && stop.checkAt > core.clock.now()) return true;
  return stop.next === "integrate" && !!core.store.get(
    "select 1 from inbox where key like ? and state='scheduled'", prefix(id, stop) + "%");
}

export function scheduleDiagnosis(core: Core, id: number, rev: number, stop: Stop, retry = 0) {
  const name = stop.next === "integrate" ? "集成核对" : "复查看板";
  const key = prefix(id, stop) + (retry ? "-" + retry : "");
  const at = retry < 0 ? core.clock.now() : retry ? core.clock.now() + 60_000 * 2 ** Math.min(9, retry + 2) : stop.checkAt ?? core.clock.now();
  const mail = core.inbox.put({ who: "self", name, channel: "看板", saidAt: at, key,
    body: `用 check_issue_reports 复核 Issue #${id} 第 ${rev} 版的停因与证据。不能重复派单。缺主人的实际决定时，用 ask_owner 只问一次。` });
  if (mail) core.store.run("update inbox set state='scheduled' where id=?", mail);
}

function matches(core: Core, turn: Turn, id: number, stop: Stop) {
  const key = prefix(id, stop);
  return turn.from === "self" && !turn.void && !turn.job && turn.mails.some(m =>
    (m.key === key || m.key?.startsWith(key + "-")) && !!core.store.get(
      "select 1 from inbox where id=? and key=? and state='taken' and channel='看板' and who='self'", m.id, m.key));
}

/** 只有当前任务到期的复查信能触发一次交接。集成者与处理回执只能来自本机可信队列。 */
export function inspectDiagnosis(core: Core, turn: Turn, card: Issue) {
  if (card.status !== "needs_user" || !card.job || !card.deliveryId) return;
  const v = core.changes?.forJob(Number(card.job.slice(1)));
  const stop = (v?.verdict as Reviewed | undefined)?.diagnosis;
  if (!v || v.phase !== "blocked" || !stop?.next || v.deliveryId !== card.deliveryId ||
    v.issue?.id !== card.id || v.issue.rev !== card.rev || v.issue.act !== card.act || !matches(core, turn, card.id, stop)) return;
  const binding = { deliveryId: v.deliveryId, rev: v.rev, candidateId: v.candidateId, attemptId: v.attemptId };
  const lines = [`停止原因：${stop.stop}。还可补做 ${stop.remaining} 次。原反例：${JSON.stringify(stop.cases ?? [])}`,
    "核实新证据和不同方案后才用 record_delivery_check，填写 plan、cases 和对应的失败项。原版编号：" + JSON.stringify(binding),
    "验收项和本轮证据：" + JSON.stringify([v.requirements, v.evidence])];
  if (stop.next === "integrate" && stop.oid && !businessHeld(core, Number(card.job.slice(1)))) {
    const key = "contract:" + stop.attemptId;
    let claim = claimOf(core, stop);
    if (!claim) {
      const got = deskOf(core)?.receive({ key, issue: card.id, rev: card.rev, attempt: stop.attemptId, oid: stop.oid,
        cases: stop.cases ?? [], reason: stop.reason });
      if (got?.key === key && got.owner.trim()) {
        claim = got;
        core.journal.add("mark", { text: claimKey(stop.attemptId), status: JSON.stringify(claim) });
      }
    }
    if (!claim) lines.push("尚无集成者认领，原作者不能自行修改共享约定，请确认接手人。");
    else {
      const done = resolved(core, claim);
      lines.push(`已交给${claim.owner}。` + (done ? `已核实 ${done.baseline}：${done.evidence}` : "正在等合同修订，先不派作者。"));
      const mail = turn.mails.find(m => m.key?.startsWith(prefix(card.id, stop)))!;
      const retry = Number(mail.key!.slice(prefix(card.id, stop).length + 1)) || 0;
      if (!done && retry < 6) scheduleDiagnosis(core, card.id, card.rev, stop, retry + 1);
      if (!done && retry >= 6) lines.push("已多次未收到修订，需确认是否另安排接手。");
    }
  }
  return lines.join("\n");
}

/** 复查只恢复原来的本地修复许可，不能用推送、部署或只读复核的授权恢复写入。 */
export function resumeDiagnosis(core: Core, turn: Turn, input: unknown, card: Issue) {
  if (!isChangeCheck(input) || !input.plan || !input.cases || card.status !== "needs_user" || !card.job || !card.act ||
      card.nodded !== card.rev || card.deliveryId !== input.deliveryId) throw new Refused("需核实原单、反例证据和不同的修复方案");
  const row = core.store.get<ChangeRow>("select * from deliveries where kind='change' and delivery_id=?", input.deliveryId);
  const verdict = JSON.parse(row?.outcome_json ?? "null") as Reviewed | null, stop = verdict?.diagnosis;
  if (!row || !verdict || row.phase !== "blocked" || row.rev !== input.rev || row.candidate_id !== input.candidateId ||
      row.attempt_id !== input.attemptId || "J" + row.job_id !== card.job || !stop || stop.attemptId !== row.attempt_id ||
      !["integrate", "diagnose"].includes(stop.next ?? "") || stop.remaining <= 0 || !matches(core, turn, card.id, stop) ||
      stop.next !== "integrate" && announced(core, stop.attemptId) || businessHeld(core, row.job_id)) throw new Refused("原单或复查依据已经变化，未恢复补做");
  const req = requestOf(row), view = core.changes!.forJob(row.job_id)!;
  const grant = core.gate.row(Number(card.act.slice(1)));
  if (req.issue?.id !== card.id || req.issue.rev !== card.rev || req.act !== card.act || !sameBasis(core, req) ||
      grant?.state !== "done" || grant.action !== "move_issue" || !JSON.parse(grant.args).issues.includes(card.id) ||
      req.shipOnly || req.error || !["commit", "local"].includes(req.limit) || verdict.audit && !verdict.audit.canRepair)
    throw new Refused("原补做授权已失效，未开工");
  const facts = assessment(input, view.requirements), failures = input.items.filter(i => i.verdict === "fail");
  const changed = facts.cases!.some(c => c.kind === "defect" && failures.some(i => i.requirementId === c.requirementId) &&
    (!stop.cases?.length || stop.cases.some(old => old.requirementId === c.requirementId && old.input === c.input &&
      old.expected === c.expected && old.evidence !== c.evidence)));
  if (!changed || stop.plan === facts.plan || input.items.some(i => i.refs?.some(ref => !view.evidence.some(e => e.id === ref))))
    throw new Refused("没有可核实的新证据和不同方案，不能重派");
  const claim = claimOf(core, stop), result = claim && resolved(core, claim);
  if (stop.next === "integrate" && !result) throw new Refused("等原集成者确认接口和新基线，不能重派");
  const reason = [stop.reason, result?.evidence].filter(Boolean).join("\n");
  const repair: Reviewed = { ...verdict, items: input.items, assessment: facts, diagnosis: undefined };
  core.store.tx(() => {
    const next = reserveRepair(core, row, reason, repair, stop.reviewId, { baseline: result?.baseline ?? stop.oid });
    if (next.stop) throw new Refused(next.stop);
    core.journal.add("mark", { text: "diagnosis-resumed:" + row.attempt_id, status: JSON.stringify({ stop, result, job: next.job }) });
  });
  core.changes!.tick();
  core.changed();
  return "已核实新证据和原授权，交回原作者补做";
}
