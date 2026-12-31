import type { Database } from "bun:sqlite";
import type { Core } from "../../core.ts";
import type { Host } from "../../package.ts";
import { requestOf, terminal, type ChangeRow, type EditReceipt, type Phase } from "../delivery/changeRow.ts";
import type { Book, Issue, Status } from "./book.ts";
import { manualDraft } from "./issueDraft.ts";

export interface ChatChange {
  id: string; version: number; phase: Phase; job: number; reason: string; result: string;
  act: string; todo?: number; previous?: string; machine: string; node: string; project: string; task: string;
  agent?: string; then: Issue["then"]; speed: Issue["speed"]; created: number; updated: number;
  runs: { job: string; at: number }[];
}

/** 只读对话里实际登记过的改动。只读调查、看板自己派的和还没通过授权的都不投到看板。 */
export function readChatChanges(core: Core, afterJob: number, active: string[]): ChatChange[] {
  if (core.store.sqlite.inTransaction) return []; // 避免主库回滚后看板上还留下这次派单。
  const rows = core.store.all<ChangeRow & { created_at: number; result: string; receipt_json: string | null }>(`
    select d.*,j.result,a.receipt_json from deliveries d join jobs j on j.id=d.job_id
    join delivery_attempts a on a.attempt_id=d.attempt_id
    where d.kind='change' and d.source_key like 'change:chat:%'
      and (d.job_id>? or d.delivery_id in (select value from json_each(?)) or d.rev>1 and d.phase='ready')
    order by d.job_id`, afterJob, JSON.stringify(active));
  return rows.map(row => {
    const input = requestOf(row), { args, target, limit } = input;
    const author = JSON.parse(row.receipt_json ?? "{}") as Partial<EditReceipt>;
    const runs = afterJob < 0 && terminal(row.phase) ? [] : core.store.all<{ job: string; at: number }>(`
      select job_ref job, created_at at from delivery_attempts where delivery_id=? order by rowid`, row.delivery_id);
    return { id: row.delivery_id, version: row.version, phase: row.phase, job: row.job_id,
      act: input.act, todo: input.from.todo, previous: input.resume?.jobRef, task: input.original,
      node: target.nodeId, machine: String(args.machine || (target.nodeId === "local" ? "本机" : target.nodeId)), project: target.cwd,
      agent: author.agent ?? (typeof args.agent === "string" ? args.agent : undefined),
      then: limit === "push" || limit === "deploy" ? limit : null, speed: args.speed === "fast" || args.speed === "standard" ? args.speed : null,
      created: row.created_at, updated: row.updated_at, runs, reason: row.reason ?? "", result: row.result };
  });
}

const statusOf = ({ phase, node }: ChatChange): Status => {
  if (phase === "delivered" || phase === "manual") return "done";
  if (phase === "stopped") return "triage";
  if (phase === "failed" || phase === "accepted" || phase === "blocked" || phase === "unknown" && node === "local") return "needs_user";
  return "doing";
};
const hints: Record<Phase, string> = {
  preparing: "正在核对项目", editing: "正在做", capturing: "正在核对改动", checking: "做完了，等着验收",
  verifying: "正在验收", reviewing: "正在复查", accepted: "技术验收通过，待放行", ready: "等确认", delivered: "已完成", manual: "主人已处理",
  failed: "没做成，请看任务结果", blocked: "已停下，请看任务结果", stopped: "已叫停，退回待定", unknown: "还没核清执行结果",
};

/** 交付库是执行事实的来源。看板只记下同一张单和各次派活的对应关系，绝不从这里再开工。 */
export class ChatBoard {
  constructor(private readonly db: Database, private readonly book: Book,
    private readonly place: (machine: string, project: string) => Pick<Issue, "project" | "bind">) {
    db.run(`create table if not exists chat_issues (
      delivery text primary key, issue integer not null, node text not null, job integer not null,
      version integer not null, active integer not null, detached integer not null default 0)`);
    db.run("create table if not exists chat_cursor (slot integer primary key, job integer not null)");
  }

  owns(one: Issue): boolean {
    return !!one.deliveryId && !!this.db.query("select 1 from chat_issues where issue=? and delivery=?").get(one.id, one.deliveryId);
  }

  matches(id: number, delivery: string, version: number, job: number, node: string): boolean {
    return !!this.db.query("select 1 from chat_issues where issue=? and delivery=? and version=? and job=? and node=? and detached=0")
      .get(id, delivery, version, job, node);
  }

  active(id: number): boolean {
    return !!this.db.query("select 1 from chat_issues where issue=? and active=1").get(id);
  }

  attached(one: Issue): boolean {
    return !!this.db.query("select 1 from chat_issues where issue=? and delivery=? and detached=0").get(one.id, one.deliveryId);
  }

  /** 主人从看板改过、取消或明确重排的，以看板为准。旧回执不能把它拖回去。 */
  detach(id: number): void {
    this.db.query("update chat_issues set detached=1,active=0 where issue=? and detached=0").run(id);
  }

  sync(host?: Host) {
    if (!host?.chatChanges) return;
    const cursor = this.db.query("select job from chat_cursor where slot=1").get() as { job: number } | null;
    const active = this.db.query("select delivery from chat_issues where active=1").all() as { delivery: string }[];
    const rows = host.chatChanges(cursor?.job ?? -1, active.map(row => row.delivery));
    if (cursor && !rows.length) return;
    this.book.tx(() => {
      let last = cursor?.job ?? 0;
      for (const row of rows) {
        last = Math.max(last, row.job);
        // 第一次安装时不补以前已结束的历史。以后关着看板时完成的仍要补齐。
        if (!cursor && terminal(row.phase)) continue;
        this.apply(row);
      }
      if (!cursor || last !== cursor.job) this.db.query("insert or replace into chat_cursor values (1,?)").run(last);
    });
  }

  private apply(row: ChatChange) {
    const link = this.db.query("select * from chat_issues where delivery=?").get(row.id) as {
      issue: number; version: number; job: number; detached: number;
    } | null;
    if (link && (link.detached || link.version > row.version)) return;
    if (link?.version === row.version) {
      // 作者在执行器开始回话时才确定，这时交付阶段未必变化。
      if (row.agent && this.book.find(link.issue)?.assigned !== row.agent)
        this.book.set(link.issue, { assigned: row.agent, agent: row.agent });
      return;
    }
    const { project, bind } = this.place(row.machine, row.project);
    const prior = link ? this.book.find(link.issue) : this.book.where(`
      machine=? and project=? and (job=? or todo=?) and status!='cancelled'
      and delivery_id in (select delivery from chat_issues where node=? and detached=0)
      order by id desc limit 1`, row.machine, project, row.previous ?? null, row.todo ?? null, row.node)[0];
    const note = row.reason || hints[row.phase], job = `J${row.job}`, status = statusOf(row);
    let id: number;
    if (prior) {
      id = prior.id;
      if (!link) {
        this.detach(id);
        this.book.log(id, "玄武", `接着做：${row.task}`);
      }
    } else {
      const { title, body } = manualDraft({ project, goal: row.task.trim() || "核对这次交代" }, row.machine);
      id = Number(this.db.query(`insert into issues
        (title,body,status,machine,project,bind,pin,made_by,todo,created_at,updated_at) values (?,?,?,?,?,?,1,'玄武',?,?,?)`)
        .run(title!, body!, status, row.machine, project, bind, row.todo ?? null, row.created, row.updated).lastInsertRowid);
      this.book.log(id, "玄武", "从对话派给代码 AI");
    }
    for (const run of row.runs) if (Number(run.job.slice(1)) > (link?.job ?? 0)) {
      this.db.query("insert into history (issue,at,who,text) values (?,?,'程序',?)").run(id, run.at, `派出去了，${run.job}`);
    }
    this.book.set(id, { status, note, job, project, bind: bind ?? prior?.bind ?? null, agent: row.agent ?? null, assigned: row.agent ?? null,
      speed: row.speed, then: row.then, act: row.act, deliveryId: row.id, deliveryVersion: row.version,
      result: row.result, waiting: "", checking: null, queued: null });
    if (prior?.note !== note) this.book.log(id, "程序", note);
    this.db.query("insert or replace into chat_issues (delivery,issue,node,job,version,active) values (?,?,?,?,?,?)")
      .run(row.id, id, row.node, row.job, row.version, terminal(row.phase) ? 0 : 1);
  }
}
