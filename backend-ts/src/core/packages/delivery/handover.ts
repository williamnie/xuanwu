import { listed, reported } from "../codeReport.ts";
import type { HandedCommit, Handover } from "../node/handover.ts";
import type { Candidate } from "./changeEvidence.ts";
import type { EditReceipt, Evidence, Verdict } from "./changeRow.ts";
import type { ChangeFacts, ChangeLimit } from "./changeTypes.ts";

/**
 * 收活只认提交：它报的提交号在不在、是不是这段时间新的。
 * 目录里还有什么没提交、别人这时提交了什么，只记下来写给玄武看，都不拿来挡。
 */
export const short = (oid: string) => oid.slice(0, 7);
export const branchName = (ref: string | null) => ref?.replace(/^refs\/heads\//, "") ?? "没有分支的地方";
const titles = (commits: HandedCommit[], most = 8) => commits.slice(-most).map(one => `${short(one.oid)} ${one.subject}`).join("；") + (commits.length > most ? ` 等 ${commits.length} 个` : "");

/** 开工时记下的。提交从哪儿算起，补做和重新排队的都接着第一次的；own 是前几轮已经认下的提交。 */
export function startFacts(seen: Handover, base: string | null, own: string[] = []): ChangeFacts {
  const { repository, hasRemote, at, loose, looseTotal, commits } = seen;
  return { ...repository, hasRemote, at, ...(loose ? { loose, looseTotal } : {}), base, seen: commits.map(one => one.oid), ...(own.length ? { own } : {}) };
}

/** 它报了号，可这里没有。 */
export const lacks = (said: string, seen: Handover) => {
  const { ids, claimed } = reported(said);
  return claimed ? ids.filter(id => !seen.commits.some(one => one.oid.startsWith(id))) : [];
};

/** branch 是这些提交在哪个分支上。 */
export function handedOver({ start, seen, said, branch }: { start: ChangeFacts; seen: Handover; said: string; branch: string | null }): Candidate {
  const { ids, none } = reported(said), { own: known = [] } = start, old = new Set(start.seen), all = seen.commits;
  const named = all.filter(one => ids.some(id => one.oid.startsWith(id))), missing = lacks(said, seen);
  // 一个号都没报的，这一轮新增的先都算上，写明是程序按时间列的。
  const unnamed = !named.length && !missing.length && none === undefined, guessed = unnamed ? all.filter(one => !old.has(one.oid)) : [];
  const commits = all.filter(one => known.includes(one.oid) || named.includes(one) || guessed.includes(one)), others = all.filter(one => !commits.includes(one));
  const was = new Map(start.loose?.map(file => [file.path, file])), partial = (start.looseTotal ?? 0) > was.size;
  // 升级以前开的工没记这些，就不去分哪些是后来动的。
  const touched = start.at === undefined ? undefined : seen.loose?.filter(file => {
    const before = was.get(file.path);
    if (start.half?.includes(file.path)) return true;
    return before ? before.at !== file.at || before.size !== file.size : !partial && !!start.loose || file.at >= start.at!;
  }).map(file => file.path);
  const { root, gitDir, commonDir, objectFormat } = seen.repository;
  return {
    root, gitDir, commonDir, objectFormat, branch, head: commits.at(-1)?.oid ?? seen.tip, hasRemote: seen.hasRemote, at: seen.at,
    paths: [...new Set(commits.length ? commits.flatMap(one => one.paths) : touched ?? [])].sort(), commits, others,
    ...(seen.repository.branch === branch ? {} : { open: seen.repository.branch }), ...(unnamed ? { unnamed } : {}), ...(missing.length ? { missing } : {}), ...(none === undefined ? {} : { uncommitted: none }), ...(seen.lost ? { lost: seen.lost } : {}),
    ...(touched ? { leftovers: touched, already: seen.loose!.map(file => file.path).filter(path => !touched.includes(path)), looseTotal: seen.looseTotal } : {}),
  };
}

/** 本轮开工时已存在的版本仍可评审，不能算作本轮新增。 */
export function roundCommits(start: ChangeFacts, candidate: Candidate) {
  const previous = new Set([start.head, ...(start.seen ?? []), ...(start.own ?? [])]);
  return candidate.commits?.filter(one => !previous.has(one.oid)) ?? [];
}

/** 收活时只有这几样要停下来问。 */
export function stopped(limit: ChangeLimit, receipt: EditReceipt, candidate: Candidate, start: ChangeFacts): string | undefined {
  if (!receipt.ok) return receipt.failure?.problem || "原执行者说没做成";
  if (candidate.outbound === "changed") return "远端分支上已经有这次的提交了，可玄武没让推。先停下，看看是谁推的、要不要留";
  if (limit === "local") {
    const added = roundCommits(start, candidate);
    if (added.length) return `主人说了不要提交，可这段时间多了提交：${titles(added)}。先定留不留`;
  }
}

const LINE = 300;
/** 写给玄武看的事实。开头和“提交了：”那几行的格式不能变，看板靠它认提交。 */
export function factsText(candidate: Candidate, start: ChangeFacts, where: string): string {
  const { commits, others = [], leftovers = [], already = [], looseTotal = 0 } = candidate;
  if (!commits) return "";
  const here = branchName(candidate.branch), more = commits.reduce((sum, one) => sum + (one.more ?? 0), 0);
  const added = roundCommits(start, candidate);
  const rest = looseTotal - leftovers.length;
  return [
    `【程序看到的】${where} 的 ${here} 上：`,
    added.length < commits.length && `下面含前几轮认领的提交，本轮新增 ${added.length} 个`,
    ...(commits.length ? ["提交了：", ...commits.map(one => `  ${short(one.oid)} ${one.subject}`), `动了 ${candidate.paths.length + more} 个文件：${listed(candidate.paths, candidate.paths.length + more, 40)}`] : ["没有这件活的新提交"]),
    candidate.unnamed && commits.length && "它没报提交号，上面是程序按时间列的，可能混着别人的，对一对",
    candidate.unnamed && !commits.length && "它没报提交号，也没说没提交的原因",
    candidate.missing && `它报的提交号 ${candidate.missing.map(id => id.slice(0, 12)).join("、")} 在 ${here} 上对不上，没算进来`,
    candidate.branch !== start.branch && `提交在 ${here} 上，开工时打开的是 ${branchName(start.branch)}`,
    candidate.open !== undefined && `目录现在打开的是 ${branchName(candidate.open)}`,
    candidate.lost && `开工时分支上的 ${candidate.lost} 个提交不见了，可能被改写或者退掉了`,
    others.length && `这段时间还有别的提交，不算这件活：${titles(others)}`,
    leftovers.length && `${commits.length ? "还没提交、" : ""}这段时间改过没提交的，说不准是谁改的：${listed(leftovers)}`,
    rest > 0 && `开工以前就没提交的，跟这件活无关：${listed(already, rest)}`,
    candidate.otherRemoteHead && `远端现在是 ${short(candidate.otherRemoteHead)}，和本地开工、交活时的版本都不同`,
    candidate.outbound === "moved" && "远端分支或推送目标有变化，未确认是本轮推送",
    candidate.outbound === "unknown" && "远端这次没查成",
  ].filter((row): row is string => !!row).map(row => row.length > LINE * 8 ? `${row.slice(0, LINE * 8)}……` : row).join("\n");
}

/** 还没验的：玄武写了没验到的那几条，加上没做成的复查。 */
export const unverified = (requirements: Array<{ id: string; text: string }>, verdict?: Verdict): string[] => [
  ...verdict?.items.filter(one => one.verdict === "unknown").map(one => `${requirements.find(rule => rule.id === one.requirementId)?.text.slice(0, LINE) ?? "有一条要求"}（${one.reason}）`) ?? [],
  ...verdict?.notes ?? [],
];

/** 它说提交了，可这个分支上没有。 */
export const astray = ({ missing = [], branch }: Pick<Candidate, "missing" | "branch">) => `它报的提交 ${missing.map(id => id.slice(0, 7)).join("、")} 不在 ${branchName(branch)} 上`;
/** 验完的那句话。有没验的先说没验，不能一上来就说弄好了。then 是推没推、上没上线那半句。 */
export function checkedText(candidate: Candidate, open: string[], passed: boolean, then: string): string {
  const { commits, uncommitted, leftovers, missing, head } = candidate, words = uncommitted?.replace(/[。.]+$/, "");
  const got = !commits ? head && `版本 ${short(head)}` // 接手、复测和以前的记录，不按提交认
    : commits.length ? `${commits.length > 1 ? `${commits.length} 个提交 ${commits.slice(-8).map(one => short(one.oid)).join("、")}` : `提交 ${short(commits[0].oid)}`}${words ? `。还有没提交的，它说：${words}` : ""}`
    : missing?.length ? astray(candidate)
    : `没提交${words ? `，它说：${words}` : ""}${leftovers?.length ? "。改动留在目录里" : ""}`;
  const tail = [got, then].filter(Boolean).join("，");
  return open.length ? `还有 ${open.length} 条没验：${open.join("；")}。${passed ? "其余验过了，" : ""}${tail}。` : `验过了，${tail}。`;
}

/** 接着上一轮做的，目录里它自己没提交完的那几个文件。没人再动过的才算。 */
export function halfDone(previous: Candidate | undefined, now: ChangeFacts): string[] {
  return previous?.leftovers?.filter(path => now.loose?.some(file => file.path === path && file.at <= (previous.at ?? 0))) ?? [];
}

/** 给玄武逐条验收用的编号。命令多了只留最近的。 */
export const evidenceOf = (evidence: Evidence[]) => evidence.slice(-40).map(({ id, command, exitCode }) => ({ id, command: command.slice(0, 200), exitCode }));
