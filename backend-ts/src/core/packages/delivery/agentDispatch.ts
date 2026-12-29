import type { Cause } from "../../gateRows.ts";
import type { Candidate } from "./changeEvidence.ts";
import { askBeforeShip, changeScope, parseTask, shipTask } from "./changeRequest.ts";
import type { Request, Verdict } from "./changeRow.ts";
import type { ChangeFacts, ChangeTransport } from "./changeTypes.ts";
import { branchName, short } from "./handover.ts";

/** 派单时核准的范围只管这一次。旧开工单即使有 then，也只能按当初的约定先改、另行确认。 */
export function assignment(task: string, args: Record<string, unknown>, cause?: Cause) {
  const words = cause?.from === "owner" ? cause.words : "", ships = args.then === "push" || args.then === "deploy";
  const parsed = parseTask(task), shipOnly = ships && (args.shipOnly === true || parsed.error !== undefined) || undefined;
  const { limit, error } = changeScope(task, words, args.then, shipOnly);
  const ask = askBeforeShip(task, words), outward = limit === "push" || limit === "deploy";
  const dispatch: Request["dispatch"] = !cause?.dispatch ? undefined : !outward ? "local"
    : ask || cause.dispatch !== "release" ? "hold" : limit;
  if (outward && dispatch) {
    // 环境、分支和原来的限制都留在交代单里，不能把“推到哪个分支”一句摘掉。
    parsed.task = task.trim();
    delete parsed.error;
  } else if (shipOnly && outward) {
    parsed.task = shipTask(task, limit);
    delete parsed.error;
  }
  if (error) parsed.error = error;
  return { ...parsed, limit, dispatch, shipOnly, askBeforeShip: ask || undefined };
}

export const direct = (request: Request) => request.dispatch === "push" || request.dispatch === "deploy";
export function reporting(request: Request) {
  if (request.dispatch === "hold") return "只做本地检查，等主人确认才能外发。";
  if (!direct(request)) return "代码 AI 交活了，等你逐条验收。";
  return "本次推送或上线已交给原代码 AI。核实结果，不要再派、再推、再上线。"
    + (request.dispatch === "deploy" ? "本回合请用 run_command 只读查交代单中目标站点的版本接口（curl -fsS，返回 environment 和 version 完整提交号），或用 glab api projects/项目号/jobs/部署作业号 查同一仓库成功的部署记录。核对环境和提交号后再验收。只看到 Git 推送、构建通过或执行者自报，写 unknown。" : "程序还会核对远端分支和提交。");
}

type Result = { phase: "blocked" | "delivered"; text: string };
export function requestedBranch(request: Request) {
  const words = request.original.split(/\n\n项目 [^\n]+ 的名片/, 1)[0];
  return /(?:推送?|push)\s*(?:到|至)?\s*(?:origin[\/ ]|refs\/heads\/)([a-zA-Z0-9_.\/-]+)/i.exec(words)?.[1];
}
/** 只能核实，不能触发第二次外发。缺证据也保留原任务。 */
export async function checkDispatch(transport: ChangeTransport, request: Request, before: ChangeFacts, candidate: Candidate, verdict: Verdict): Promise<Result> {
  const block = (text: string): Result => ({ phase: "blocked", text: text + "。不要自动重发" });
  const missing = verdict.items.filter(one => one.verdict !== "pass");
  if (missing.length) return block("交付没有核实通过：" + missing.map(item => item.reason).join("；"));
  if (request.dispatch === "hold") return block("本地工作已验收，未推送、未上线，需要主人再确认");
  const { head, branch } = candidate;
  if (!head || candidate.missing?.length || candidate.lost) return block("没有核实到本次要交付的提交");
  const version = short(head);
  if (request.dispatch === "deploy") {
    if (!verdict.live) return block(`没有核实到目标环境上线的是 ${version}`);
    return { phase: "delivered", text: `已核实上线版本 ${version}。${verdict.items.map(one => one.reason).join("；")}` };
  }
  const target = requestedBranch(request);
  if (!branch || target && target !== branchName(branch)) return block("没有核实到要求的远端分支 " + (target ?? ""));
  if (!request.shipOnly && !candidate.commits?.length) return block("没有核实到本次应推送的提交，不能拿远端已有版本当作结果");
  const remote = before.remoteKey && await transport.changeRemote?.(request.target, candidate, before.remoteKey).catch(() => undefined);
  if (!remote || remote.key !== before.remoteKey || remote.head !== head) return block(`没有核实到远端 ${branchName(branch)} 是 ${version}`);
  return { phase: "delivered", text: `已核实远端 ${branchName(branch)} 是 ${version}，上线情况未核实` };
}
