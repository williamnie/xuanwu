import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Core } from "../../core.ts";
import type { Issue } from "../issues/book.ts";
import { reported } from "../codeReport.ts";
import { sameRepository, type Candidate } from "./changeEvidence.ts";
import { requestOf, type ChangeRow, type EditReceipt, type Request, type Verdict } from "./changeRow.ts";
import type { ChangeFacts } from "./changeTypes.ts";
import { readFinishedSession } from "./finishedSession.ts";
import { finishedEnvironment, verifyFinishedRelease } from "./finishedRelease.ts";

export interface Readers {
  session: typeof readFinishedSession;
  release: typeof verifyFinishedRelease;
}
export const readers: Readers = { session: readFinishedSession, release: verifyFinishedRelease };
export interface PendingWork {
  issue: Issue; row: ChangeRow; request: Request; before: ChangeFacts; candidate: Candidate;
  receipt: EditReceipt; started: number; ended: number;
}
export interface Proof { summary: string; sha: string; url?: string; sources: string[] }

type Snapshot = ChangeRow & { baseline_json: string; snapshot_json: string; receipt_json: string; started_at: number; ended_at: number };

/** 认任务当时绑定的派单、项目和原线程，不用标题或最近的仓库活动猜。 */
export function pendingWork(core: Core, issue: Issue): PendingWork | undefined {
  if (issue.status !== "needs_user" || !issue.job || !issue.deliveryId) return;
  const row = core.store.get<Snapshot>(`select d.*,a.baseline_json,a.receipt_json,c.snapshot_json,j.started_at,j.ended_at
    from deliveries d join delivery_attempts a on d.attempt_id=a.attempt_id and d.delivery_id=a.delivery_id
    join delivery_candidates c on c.candidate_id=d.candidate_id and c.attempt_id=d.attempt_id and c.delivery_id=d.delivery_id
    join jobs j on j.id=d.job_id where d.kind='change' and d.delivery_id=? and d.version=? and a.job_ref=?
    and d.phase in ('failed','blocked') and json_extract(d.outcome_json,'$.audit') is null and a.stop_requested=0 and j.state in ('done','failed')`,
    issue.deliveryId, issue.deliveryVersion, issue.job);
  if (!row || "J" + row.job_id !== issue.job || !row.ended_at || !row.baseline_json || !row.receipt_json || row.reason !== issue.note) return;
  const request = requestOf(row), before: ChangeFacts = JSON.parse(row.baseline_json);
  if (request.target.nodeId !== "local" || request.act !== issue.act || request.shipOnly || request.dispatch === "hold") return;
  if (request.source === "issue" ? request.issue?.id !== issue.id || request.issue.rev !== issue.rev :
      request.source !== "chat" || issue.rev !== 1) return;
  if (!before.branch || !before.head || !isAbsolute(before.root)) return;
  return { row, issue, request, before, receipt: JSON.parse(row.receipt_json), candidate: JSON.parse(row.snapshot_json),
    started: row.started_at, ended: row.ended_at };
}

const full = /\b(?:[a-f0-9]{40}|[a-f0-9]{64})\b/gi;
const pins = (work: PendingWork) => [...new Set((work.request.original.match(full) ?? [])
  .map(id => id.toLowerCase()).filter(id => id !== work.before.head))];
const idsOf = (message: string) => {
  const { ids, claimed, none } = reported(message);
  return claimed && !none ? [...new Set(ids)] : [];
};
const links = (message: string) => [...new Set(message.match(/https:\/\/[\w.:-]+\/[\w./-]+\/-\/jobs\/[1-9]\d*(?=[\s)）\]，。]|$)/g) ?? [])].slice(-4).reverse();

function candidate(work: PendingWork) {
  const { receipt, candidate: saved, row, request } = work;
  const verdict: Verdict | null = JSON.parse(row.outcome_json ?? "null");
  if (request.dispatch !== "deploy" || !receipt.ok || !verdict?.items?.length || verdict.items.some(item => item.verdict !== "pass")
      || !saved.head || !saved.commits?.some(c => c.oid === saved.head) || saved.missing?.length || saved.lost || saved.unnamed) return;
  if (!idsOf(receipt.said).some(id => saved.head!.startsWith(id))) return;
  return { text: receipt.said, sha: saved.head };
}

const bad = /未(?:完成|通过|部署|发布|上线)|失败|没(?:有)?(?:通过|部署|发布|上线)|阻塞|回滚|取消发布|待确认|待验证|not deployed|failed|reverted/i;
const passed = /(?:测试|复测|回归|验证|检查|tests?).{0,32}(?:通过|全绿|pass(?:ed)?)/i;

/** 只从同一轮最终回信里取线索。中间的测试失败可以被后来成功的复测取代。 */
export async function verifyWork(core: Core, work: PendingWork, io: Readers, signal: AbortSignal): Promise<Proof | undefined> {
  const transport = core.options.changes!;
  const { before, request, receipt } = work, { target, dispatch } = request;
  const branch = before.branch!, agent = candidate(work);
  const cwd = target.cwd.startsWith("~/") ? join(homedir(), target.cwd.slice(2)) : target.cwd;
  const allowed = core.packages?.find(pack => pack.id === "sessions")?.allowsSessionPath;
  const session = receipt.agent === "codex" && receipt.thread ? await io.session({
    home: homedir(), cwd, thread: receipt.thread, since: work.ended, now: core.clock.now(), signal, allowed,
  }) : undefined;
  if (core.dead || signal.aborted) return;
  const answer = session && session.turns.findLast(one => idsOf(one.text).length > 0);
  if (session && session.turns.some(one => one.at >= (answer?.at ?? 0) && bad.test(one.text))) return;
  if (answer && (!answer.continued || !passed.test(answer.text) || dispatch !== "deploy" && !answer.tested)) return;
  const text = answer?.text ?? agent?.text;
  if (!text || bad.test(text)) return;
  const requested = answer ? idsOf(text).at(-1) : agent?.sha;
  if (!requested || requested.length !== before.head!.length || requested === before.head) return;
  const sha = requested, urls = links(text);
  if (dispatch === "deploy" && !urls.length || !["local", "deploy", "push"].includes(dispatch ?? "")) return;
  const seen = await transport.changeHandover(target, { base: before.head, tip: sha, branch });
  if (core.dead || signal.aborted || !seen.ok || !seen.on || seen.tip !== sha || seen.lost || !sameRepository({ ...seen.repository, hasRemote: seen.hasRemote, branch }, before)) return;
  const sources = seen.commits.map(c => c.oid);
  if (!sources.includes(sha) || !seen.commits.some(c => c.oid === sha && c.paths.length)
      || pins(work).some(pin => !sources.includes(pin))) return;
  if (answer && work.candidate.commits?.some(c => c.oid !== sha && !sources.includes(c.oid))) return;
  if (dispatch === "local") {
    if (request.limit !== "commit" || seen.repository.head !== sha || seen.looseTotal !== 0) return;
    return { summary: "主人接手后已提交，原分支包含该提交，已核对测试通过记录。", sha, sources };
  }
  if (!before.remoteAddress || !before.remoteKey) return;
  const remote = await transport.changeRemote?.(target, before, before.remoteKey);
  if (core.dead || signal.aborted || !remote?.head || remote.key !== before.remoteKey || remote.address !== before.remoteAddress) return;
  if (remote.head !== sha) {
    const range = await transport.changeHandover(target, { base: sha, tip: remote.head });
    if (!range.ok || range.lost || range.tip !== remote.head || range.repository.root !== before.root) return;
  }
  if (dispatch === "push") return { summary: "主人接手后已推送，已核对远端分支和测试记录。", sha, sources };
  for (const jobUrl of urls) {
    if (core.dead || signal.aborted) return;
    const proof = await io.release({ cwd, remoteAddress: before.remoteAddress, task: request.original, branch, sha, jobUrl, since: work.started, signal });
    if (proof) return { ...proof, sources, summary: (answer ? "主人接手后已核实，" : "补验通过，") + proof.summary };
  }
}

/** 原会话没能启动续接时，只有明确接手且两单指向同一基线、源码版本及环境才可共用证明。 */
export function sameHandoff(old: PendingWork, next: PendingWork, proof: Proof) {
  if (!proof.url || old.receipt.ok || old.started >= next.started || old.ended > next.started || old.request.dispatch !== "deploy"
      || old.request.source !== "chat" || next.request.source !== "chat" || !old.request.resume?.jobRef
      || old.before.remoteKey !== next.before.remoteKey || old.before.head !== next.before.head
      || !sameRepository(old.before, next.before) || old.request.target.cwd !== next.request.target.cwd
      || !/(?:接手|沿用.{0,8}暂存)/.test(next.request.original)) return false;
  const env = finishedEnvironment(old.request.original), source = pins(old), following = pins(next);
  // 还要有相同的故障现场或对原执行的明确引用，不能只靠相同来源和分支。
  const logs = (task: string): string[] => task.match(/(?:\/private)?\/tmp\/[\w.-]{6,}/g) ?? [];
  const related = logs(old.request.original).some(path => logs(next.request.original).includes(path)) ||
    next.request.original.match(/\bJ[1-9]\d*\b/g)?.includes(old.request.resume.jobRef);
  return !!related && !!env && env === finishedEnvironment(next.request.original) && source.length === 1 && following.length === 1 &&
    source[0] === following[0] && proof.sources.includes(source[0]);
}
