import type { Core } from "../../core.ts";
import type { Worker } from "../../package.ts";
import { parseRef, Refused } from "../../turn.ts";
import { type ChangeRow, type EditReceipt, type Request, requestOf, terminal } from "./changeRow.ts";
import type { ChangeAuthor, ChangeTarget, ChangeTransport } from "./changeTypes.ts";
import { startFacts } from "./handover.ts";
import { changeScope } from "./changeRequest.ts";

type Args = Record<string, unknown>;
const same = (a: ChangeTarget, b: ChangeTarget) => a.nodeId === b.nodeId && a.cwd === b.cwd;
const withoutJob = ({ continue: _job, ...rest }: Args) => rest;

/** 对话续派按交付记录找原作者。节点上的改动走交付通道，不一定在普通任务的机器列表里。 */
export class ChatChanges {
  constructor(private readonly core: Core, private readonly transport: ChangeTransport) {}

  /** 动作回执只能证明派单已登记。查进展看这次交付，包括后来交回原作者的补做。 */
  status(action: number) {
    const row = this.core.store.get<ChangeRow>("select * from deliveries where kind='change' and source_key=?", `change:chat:A${action}`);
    if (!row) return;
    const state = {
      preparing: "正在核对项目，还没开工", editing: "正在做", capturing: "正在核对提交", checking: "等逐项验收",
      verifying: "正在核实验收结果", reviewing: "正在复查", ready: "等确认推送或上线", blocked: "已停下",
      unknown: "还没核清执行结果", failed: "没做成", stopped: "已叫停", delivered: "已交付", manual: "主人已处理",
    }[row.phase];
    return `A${action} 对应 J${row.job_id}：${state}${row.reason ? "。" + row.reason : ""}`;
  }

  private prior(job: unknown) {
    const ref = typeof job === "string" && parseRef(job);
    if (!ref || ref.kind !== "J" || !Number.isSafeInteger(ref.id)) throw new Refused("请写要接着做的任务编号，比如 J3");
    const row = this.core.store.get<ChangeRow & { receipt_json: string | null }>(`
      select d.*, a.receipt_json from deliveries d join delivery_attempts a on a.attempt_id=d.attempt_id
      where d.kind='change' and d.job_id=?`, ref.id);
    const previous = row && requestOf(row);
    if (!row || previous?.source !== "chat") throw new Refused(`J${ref.id} 不是能续接的对话任务，请核对原来的编号`);
    return { row, previous, author: JSON.parse(row.receipt_json ?? "{}") as Partial<EditReceipt> };
  }

  /** 先把这次实际要用的机器和项目写进确认卡和授权匹配。条件单可以在原任务结束前预定。 */
  tidy(worker: Worker, args: Args): Args {
    if (!args.continue || args.continue === "*") return worker.tidy?.(args) ?? args;
    const { row, previous } = this.prior(args.continue);
    const given = withoutJob(args);
    given.project ??= previous.target.cwd;
    if (!given.machine && previous.args.machine && !String(given.agent ?? "").replace(/^@/, "").includes("@")) given.machine = previous.args.machine;
    // 预定续接时原作者可能还没回信，不能让同一张条件单交活前后的参数变掉。
    if (previous.args.agent) given.agent ??= previous.args.agent;
    return { ...(worker.tidy?.(given) ?? given), continue: `J${row.job_id}` };
  }

  todoOf(args: Args) {
    return args.continue ? this.prior(args.continue).previous.from.todo : undefined;
  }

  refuse(worker: Worker, args: Args) {
    return worker.refuse?.(args.continue ? withoutJob(args) : args);
  }

  target(args: Args) {
    return this.transport.changeTarget(withoutJob(args));
  }

  resume(args: Args, target: ChangeTarget, from: Request["from"]): ChangeAuthor | undefined {
    if (!args.continue) return;
    const { row, previous, author } = this.prior(args.continue);
    if (!same(previous.target, target) || previous.from.todo !== from.todo) throw new Refused("原来那件事的项目、电脑或待办对不上，没有续派");
    if (!terminal(row.phase) || this.core.effects?.activeFor(row.delivery_id).length)
      throw new Refused(`J${row.job_id} 还在处理或等验收，请先看原任务，不要另派`);
    if (!author.agent || !author.thread || args.agent && String(args.agent).replace(/^@/, "").toLowerCase() !== author.agent)
      throw new Refused("找不到匹配的原作者会话，没有续派");
    return { jobRef: `J${row.job_id}`, agent: author.agent, thread: author.thread };
  }

  private path({ nodeId, cwd }: ChangeTarget) {
    return (this.transport.changePath?.(nodeId, cwd) ?? cwd).replace(/\/+/g, "/").replace(/\/$/, "");
  }

  /** 同一待办在同一个地方还没办完时不再派。真正派活时，检查和登记在同一个写事务里。 */
  guard(target: ChangeTarget, todo?: number, job?: string) {
    if (todo === undefined && !job) return;
    const rows = this.core.store.all<ChangeRow>(`
      select d.* from deliveries d join jobs j on j.id=d.job_id where d.kind='change'
        and (j.todo=? or json_extract(d.request_json, '$.resume.jobRef')=?) order by d.rowid desc`, todo ?? null, job ?? null);
    for (const row of rows) {
      const input = requestOf(row);
      if (input.source !== "chat" || target.nodeId !== input.target.nodeId || this.path(target) !== this.path(input.target)) continue;
      if (!terminal(row.phase)) throw new Refused(`同一件事的 J${row.job_id} 还在处理或等验收，先看它的结果，不要重复派`);
      if (job && input.resume?.jobRef === job && row.candidate_id)
        throw new Refused(`${job} 已经接着做过了，请先看 J${row.job_id} 的结果`);
    }
  }

  /** 上一次没过发布预检：先看现在是否已补齐。只读复核不替代真正开工前的检查。 */
  async checkRetry(args: Args, todo?: number, words = "") {
    if (todo === undefined || !["push", "deploy"].includes(String(args.then))) return;
    const { limit } = changeScope(String(args.task), words, args.then, args.shipOnly === true);
    if (limit !== "push" && limit !== "deploy") return;
    const target = this.target(args);
    const old = this.core.store.all<ChangeRow>(`
      select d.* from deliveries d join jobs j on j.id=d.job_id join delivery_attempts a on a.attempt_id=d.attempt_id
      where j.todo=? and d.kind='change' and d.phase='blocked' and a.baseline_json is null
        and json_extract(d.request_json,'$.source')='chat' and json_extract(d.request_json,'$.limit') in ('deploy','push')
        and a.node_id=? order by d.rowid desc`, todo, target.nodeId).find(row => this.path(requestOf(row).target) === this.path(target));
    if (!old) return;
    const seen = await this.transport.changeHandover(target);
    if (!seen.ok) throw new Refused(`还没法核实 J${old.job_id} 的仓库，请先检查原来的电脑和项目`);
    if (!seen.hasRemote) return;
    let reason = "还没核清推送目标和上线方式";
    const found = await this.transport.changePreflight?.(target, startFacts(seen, seen.repository.head), why => { reason = why; });
    if (!found) throw new Refused(`J${old.job_id} 还没能开工。${reason}。条件没变，不要重复派`);
  }
}
