import { type CodeCommit, splitCodeResult } from "../code.ts";
import type { RunSteps } from "../codeSteps.ts";
import type { Host, JobState } from "../../package.ts";
import { Refused } from "../../turn.ts";
import { type Book, idOf, type Issue, refOf } from "./book.ts";
import type { BoardDetail, BoardIssue, Status } from "./issues.ts";
import { missingAcceptance, type IssueExecution } from "./executions.ts";

/** 这张单派出去过的一次。state 是那个活现在怎样。 */
export interface IssueRun { job: string; at: number; state: string; role?: IssueExecution["kind"] }
type JobOf = (job: string) => JobState | undefined;

/** 旧版普通派工和聊天卡没有受管 Issue 绑定，只认程序写下的整条派单事件。 */
function runsOf(id: number, history: BoardDetail["history"], host?: Host): IssueExecution[] {
  const old = history.flatMap(row => {
    const job = row.who === "程序" && /^派出去了，(J[1-9]\d*)$/.exec(row.text)?.[1];
    return job ? [{ job, at: row.at }] : [];
  });
  return host?.issueExecutions?.(id, old.map(row => row.job)) ?? old.map(row => ({
    ...row, kind: "author", parentJob: row.job, state: host?.job(row.job)?.state ?? "gone",
  }));
}

function latestReview(one: Issue, linked: IssueExecution[]): string {
  if (!["doing", "needs_user", "done"].includes(one.status)) return "";
  const review = linked.findLast(run => run.kind === "review" && run.deliveryId === one.deliveryId &&
    run.rev === one.rev && run.act === one.act && run.parentJob === one.job);
  if (!review) return "";
  const { decision, opinion, job, oid, state } = review;
  const lines = [`原作者 ${one.job} · 独立评审 ${job} · 版本 ` + oid];
  if (decision?.action === "accept") lines.push(one.status === "done" ? "技术验收通过，已放行" : "技术验收通过，待放行");
  else if (decision?.action === "hold") lines.push("验收暂缓");
  else if (state === "done") lines.push(one.status === "done" ? "评审已完成" : "已收到评审意见，等待玄武核实");
  else lines.push(state === "running" ? "正在评审" : "这次评审没有完成");
  if (decision) lines.push("玄武的判断\n\n" + decision.reason);
  if (opinion) lines.push("独立评审的意见\n\n" + opinion);
  return lines.join("\n\n");
}

export function detailOf(one: Issue, history: BoardDetail["history"], jobOf: JobOf, host?: Host): Omit<BoardDetail, "issue"> {
  const commits = new Map<string, CodeCommit>(), latest = splitCodeResult(one.result);
  const linked = runsOf(one.id, history, host);
  const runs = linked.map(({ job, at, state, kind }) => ({ job, at, state, role: kind }));
  for (const { job, role } of runs) {
    if (role === "review") continue;
    const full = jobOf(job)?.result;
    if (full) for (const commit of splitCodeResult(full).commits) commits.set(commit.hash, commit);
  }
  for (const commit of latest.commits) if (!commits.has(commit.hash)) commits.set(commit.hash, commit);
  const result = [latestReview(one, linked), latest.result].filter(Boolean).join("\n\n");
  return { body: one.body, result, history, commits: [...commits.values()], runs, ...(one.files.length ? { files: one.files } : {}) };
}

/** 点开其中一次看过程。详情和步骤必须用同一份归属记录。 */
export async function stepsOf(params: URLSearchParams, book: Book, steps?: (job: string) => Promise<RunSteps>, host?: Host): Promise<RunSteps> {
  const one = book.get(idOf(params.get("issue"))), job = params.get("job") ?? "";
  const runs = runsOf(one.id, book.history(one.id), host);
  if (!runs.some(run => run.job === job)) throw new Refused(`${job} 不是 ${refOf(one.id)} 派出去的活`);
  if (!steps) throw new Refused("这里没有接代码 AI，看不了过程");
  return await steps(job);
}

export function reviewState(one: Issue, host?: Host): BoardIssue["reviewState"] {
  if (!one.deliveryId || !one.job || (one.status !== "needs_user" && one.status !== "doing")) return;
  const view = host?.changeJob(one.job);
  if (view?.deliveryId === one.deliveryId && view.jobRef === one.job && view.issue?.id === one.id &&
      view.issue.rev === one.rev && view.issue.act === one.act) return view.reviewState;
}

export function reviewNote(state: BoardIssue["reviewState"], fallback: string) {
  if (state === "held" && /技术(?:复核|验收)通过/.test(fallback)) return missingAcceptance;
  if (state === "reviewing") return "正在独立复核";
  if (state === "repairing") return "原作者正在补做";
  if (state === "accepted") return /技术(?:验收|复核)通过/.test(fallback) ? fallback : "技术验收通过，待放行";
  return fallback;
}

export function manualNote(list: Issue[], to: Status, host?: Host) {
  if (to === "done") return list.every(one => reviewState(one, host) === "accepted") ? "技术验收通过，主人确认放行" : "主人自己定的，没另外验";
  if (to === "queued" && list.some(one => one.status === "doing")) return "主人让再做一遍";
}
