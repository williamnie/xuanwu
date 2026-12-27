import { type CodeCommit, splitCodeResult } from "../code.ts";
import type { RunSteps } from "../codeSteps.ts";
import type { JobState } from "../../package.ts";
import { Refused } from "../../turn.ts";
import { type Book, idOf, type Issue, refOf } from "./book.ts";
import type { BoardDetail } from "./issues.ts";

/** 这张单派出去过的一次。state 是那个活现在怎样。 */
export interface IssueRun { job: string; at: number; state: string }
type JobOf = (job: string) => JobState | undefined;

/** 照程序留下的派活记录数，先派的在前。 */
const runsOf = (history: BoardDetail["history"], jobOf: JobOf): IssueRun[] => history.flatMap(row => {
  const job = row.who === "程序" && /^派出去了，(J\d+)$/.exec(row.text)?.[1];
  return job ? [{ job, at: row.at, state: jobOf(job)?.state ?? "gone" }] : [];
});

export function detailOf(one: Issue, history: BoardDetail["history"], jobOf: JobOf): Omit<BoardDetail, "issue"> {
  // 补做会覆盖最近一次的结果，点开时再拿每一轮的完整结果。
  const commits = new Map<string, CodeCommit>(), latest = splitCodeResult(one.result), runs = runsOf(history, jobOf);
  for (const { job } of runs) {
    const full = jobOf(job)?.result;
    if (full) for (const commit of splitCodeResult(full).commits) commits.set(commit.hash, commit);
  }
  for (const commit of latest.commits) if (!commits.has(commit.hash)) commits.set(commit.hash, commit);
  return { body: one.body, result: latest.result, history, commits: [...commits.values()], runs, ...(one.files.length ? { files: one.files } : {}) };
}

/** 点开其中一次看过程。只认这张单自己派过的。 */
export async function stepsOf(params: URLSearchParams, book: Book, steps?: (job: string) => Promise<RunSteps>): Promise<RunSteps> {
  const one = book.get(idOf(params.get("issue"))), job = params.get("job") ?? "";
  if (!book.history(one.id).some(row => row.who === "程序" && row.text === `派出去了，${job}`)) throw new Refused(`${job} 不是 ${refOf(one.id)} 派出去的活`);
  if (!steps) throw new Refused("这里没有接代码 AI，看不了过程");
  return await steps(job);
}
