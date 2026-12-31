import { businessHeld, businessStatus } from "../../collaboration/commands.ts";
import type { Core } from "../../core.ts";
import type { Worker } from "../../package.ts";
import { byOwner, parseRef, Refused, type Turn } from "../../turn.ts";
import { type ChangeRow, type EditReceipt, type Request, requestOf, terminal } from "./changeRow.ts";
import type { ChangeAuthor, ChangeTarget, ChangeTransport } from "./changeTypes.ts";

type Args = Record<string, unknown>;
const same = (a: ChangeTarget, b: ChangeTarget) => a.nodeId === b.nodeId && a.cwd === b.cwd;
const withoutJob = ({ continue: _job, ...rest }: Args) => rest;

/** 对话续派按交付记录找原作者。节点上的改动走交付通道，不一定在普通任务的机器列表里。 */
export class ChatChanges {
  constructor(private readonly core: Core, private readonly transport: ChangeTransport) {}
  /** 只认同一封信里新建的唯一待办；记到流水，断线重放也能找到。 */
  newTodo(turn: Turn, id: number) {
    if (turn.mails.length === 1) this.core.journal.add("mark", { text: `chat-todo:${turn.mails[0].id}`, status: String(id) });
  }

  private savedTodo(turn: Turn) {
    if (turn.mails.length !== 1) return;
    const ids = this.core.store.all<{ id: number }>(`select distinct t.id from journal j join todos t on t.id=j.status
      where j.kind='mark' and j.text=? and t.who='agent' and t.state='open' limit 2`, `chat-todo:${turn.mails[0].id}`);
    return ids.length === 1 ? ids[0].id : undefined;
  }

  private fromReceipt(turn: Turn) {
    if (turn.from !== "result" || turn.mails.length !== 1) return;
    const [mail] = turn.mails;
    if (mail.who !== "result") return;
    const attempt = mail.channel === "code" ? /^change(?:-result)?:(.+)$/.exec(mail.key ?? "")?.[1] ?? /^change-review:([^:]+):/.exec(mail.key ?? "")?.[1]
      : mail.channel === "code_look" ? /^chat-look:(.+):J\d+$/.exec(mail.key ?? "")?.[1] : undefined;
    if (!attempt) return;
    // 只认程序签发的这轮回信，不从正文、标题或最近一次项目活动猜任务。
    const row = this.core.store.get<ChangeRow>(`
      select d.* from delivery_attempts a join deliveries d on d.delivery_id=a.delivery_id
      where a.attempt_id=? and d.kind='change' and d.source_key like 'change:chat:%'`, attempt);
    if (!row) return;
    if (row.attempt_id !== attempt) throw new Refused(`这封是旧回信，请先看当前的 J${row.job_id}`);
    return row;
  }

  private forTodo(todo: number, args: Args) {
    const rows = this.core.store.all<ChangeRow>(`
      select d.* from jobs j join deliveries d on d.job_id=j.id
      where j.todo=? and d.kind='change' and d.source_key like 'change:chat:%' order by d.rowid desc`, todo);
    if (!rows.length) return;
    // ~/repo 是相对原执行机的。没说机器时不能直接按本机解释。
    const path = typeof args.project === "string" && /^[~/]/.test(args.project) && !args.machine
      && !String(args.agent ?? "").replace(/^@/, "").includes("@") ? args.project : undefined;
    const target = !path && args.project ? this.target(args) : undefined;
    const matches = rows.filter(row => {
      const prev = requestOf(row).target;
      return path ? this.matches(prev, { ...prev, cwd: path }) : !target || this.matches(prev, target);
    });
    if (matches.length > 1 && matches.some(row => !this.matches(requestOf(matches[0]).target, requestOf(row).target)))
      throw new Refused("这件事涉及多个目录，请写明电脑和项目");
    return matches[0];
  }

  /** 过关前就固定原任务。审批、重试时不再按当时最新的一单重新选择。 */
  link(turn: Turn, args: Args, todo?: number, mode: "now" | "later" | "look" = "now"): { args: Args; todo?: number; checkOf?: string } {
    const receipt = this.fromReceipt(turn);
    if (mode !== "look" && !receipt && !args.continue) todo ??= this.savedTodo(turn);
    const named = mode === "look" && args.continue && !receipt;
    if (named && turn.from !== "owner") throw new Refused("只读补验只能接着原回信或主人指定的任务");
    const linked = turn.from === "owner" || byOwner(turn) && turn.todo === todo;
    const prior = receipt ?? (named ? this.prior(args.continue).row
      : todo && linked && !args.continue ? this.forTodo(todo, args) : undefined);
    if (!prior) return { args, todo };
    const previous = requestOf(prior), ref = `J${prior.job_id}`;
    if (todo !== undefined && todo !== previous.from.todo || args.continue && String(args.continue).trim().toUpperCase() !== ref)
      throw new Refused(`这封回信属于 ${ref}，任务或待办对不上`);
    todo = previous.from.todo;
    if (todo && this.core.store.get("select state from todos where id=?", todo)?.state === "stopped")
      throw new Refused(`T${todo} 已经停了，主人说继续才能继续`);
    if (businessHeld(this.core, prior.job_id)) throw new Refused(ref + " 还在暂停，主人确认恢复前不能续派");
    if (prior.phase === "stopped") throw new Refused(`${ref} 已经叫停，请先确认是否继续`);
    if (receipt && (args.then === "push" || args.then === "deploy") && (previous.dispatch === "push" || previous.dispatch === "deploy"))
      throw new Refused(`${ref} 已交代过推送或上线，请核实原结果，不要重复发`);
    if (!terminal(prior.phase) && mode !== "later") throw new Refused(`${ref} 还在处理或等验收，先看原任务，不要重复派`);
    const worker = this.core.jobs.workers.get(mode === "look" ? "code_look" : "code")!;
    const given = this.tidy(worker, { ...args, continue: ref });
    if (!this.matches(this.target(given), previous.target)) throw new Refused(`${ref} 的电脑或项目对不上，没派出去`);
    given.project = previous.target.cwd;
    if (mode === "later") return { args: given, todo };
    const author = this.resume(given, previous.target, { todo, byOwner: byOwner(turn) })!;
    this.guard(previous.target, todo, ref);
    if (mode === "look") {
      return { args: { ...given, agent: author.agent, reviewThread: author.thread }, todo, checkOf: prior.attempt_id };
    }
    return { args: given, todo };
  }

  /** 动作回执只能证明派单已登记。查进展看这次交付，包括后来交回原作者的补做。 */
  status(action: number) {
    const row = this.core.store.get<ChangeRow>("select * from deliveries where kind='change' and source_key=?", `change:chat:A${action}`);
    if (!row) return;
    const paused = businessStatus(this.core, row.job_id);
    if (paused) return paused;
    const state = {
      preparing: "正在核对项目，还没开工", editing: "正在做", capturing: "正在核对提交", checking: "等逐项验收",
      verifying: "正在核实验收结果", reviewing: "正在复查", ready: "等确认推送或上线", accepted: "技术验收通过，待放行", blocked: "已停下",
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
    if (businessHeld(this.core, row.job_id)) throw new Refused("原任务还在暂停，先核对主人的恢复要求");
    if (!same(previous.target, target) || previous.from.todo !== from.todo) throw new Refused("原来那件事的项目、电脑或待办对不上，没有续派");
    if (!terminal(row.phase) || this.core.effects?.activeFor(row.delivery_id).length)
      throw new Refused(`J${row.job_id} 还在处理或等验收，请先看原任务，不要另派`);
    if (!author.agent || !author.thread || args.agent && String(args.agent).replace(/^@/, "").toLowerCase() !== author.agent)
      throw new Refused("找不到匹配的原作者会话，没有续派");
    return { jobRef: `J${row.job_id}`, agent: author.agent, thread: author.thread, ...(author.agent !== "codex" ? { requireSession: true } : {}) };
  }

  private path({ nodeId, cwd }: ChangeTarget) {
    return (this.transport.changePath?.(nodeId, cwd) ?? cwd).replace(/\/+/g, "/").replace(/\/$/, "");
  }

  private matches(a: ChangeTarget, b: ChangeTarget) {
    return a.nodeId === b.nodeId && this.path(a) === this.path(b);
  }

  /** 同一待办在同一个地方还没办完时不再派。真正派活时，检查和登记在同一个写事务里。 */
  guard(target: ChangeTarget, todo?: number, job?: string) {
    if (todo === undefined && !job) return;
    const rows = this.core.store.all<ChangeRow>(`
      select d.* from deliveries d join jobs j on j.id=d.job_id where d.kind='change'
        and (j.todo=? or json_extract(d.request_json, '$.resume.jobRef')=?) order by d.rowid desc`, todo ?? null, job ?? null);
    for (const row of rows) {
      const input = requestOf(row);
      if (input.source !== "chat" || !this.matches(target, input.target)) continue;
      if (businessHeld(this.core, row.job_id)) throw new Refused("原任务还在暂停，不能重复派活");
      if (!terminal(row.phase)) throw new Refused(`同一件事的 J${row.job_id} 还在处理或等验收，先看它的结果，不要重复派`);
      if (job && input.resume?.jobRef === job && row.candidate_id)
        throw new Refused(`${job} 已经接着做过了，请先看 J${row.job_id} 的结果`);
    }
  }
}
