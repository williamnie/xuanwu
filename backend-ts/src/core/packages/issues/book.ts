import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Refused } from "../../turn.ts";
import { type Speed, speedOf } from "../code.ts";
import type { Projects } from "../projects/book.ts";
import { Integrations } from "./integration.ts";
import { ChatBoard } from "./chat.ts";
import { issueNumber } from "./number.ts";
import type { Wait } from "./quota.ts";

export const STATUS = { triage: "待定", queued: "排队", doing: "在做", needs_user: "等你", done: "完成", cancelled: "取消" } as const;
export type Status = keyof typeof STATUS;
export type Then = "push" | "deploy";
export interface Issue {
  id: number; title: string; body: string; status: Status;
  /** 哪台电脑上的哪个目录。主目录写成 ~，同一个地方只有一种写法。 */
  machine: string; project: string;
  /** 绑着哪个项目，没登记的没有。pin 是 1 就钉死在上面写的那台那个目录；不是的，开始时才看项目默认在哪做，上面写的是最后一次知道的。 */
  bind: number | null; pin: number;
  agent: string | null; /** 这一张单独定的速度，没定照项目的。 */ speed: Speed | null; /** 做完以后。 */ then: Then | null;
  /** 要等哪几个完成。 */
  after: number[];
  /** 已验证的图片，原件留在 uploads，派活时才生成执行机上的副本。 */
  files: Array<{ id: string; name: string }>;
  /** 停在这里的原因、要补什么、怎么验的，一两句。 */
  note: string;
  /** 排着队还没轮到的原因。 */
  waiting: string;
  by: string; session: string | null; todo: number | null;
  /** 内容改过几次。卡上写的是哪一版，点的时候对一遍。 */
  rev: number;
  /** 主人点头的那个动作，点头时是第几版。 */
  act: string | null; nodded: number | null;
  /** 排到哪家 AI、最近一次派的活。checking 是等验的起点，-1 表示主脑没额度，暂不计时。 */
  assigned: string | null; job: string | null; checking: number | null; result: string;
  deliveryId: string | null; deliveryVersion: number;
  queued: number | null; created: number; updated: number;
}
/** 建一个或者改一个时能写的。 */
export interface Draft { title?: string; body?: string; project?: string; machine?: string; agent?: string | null; speed?: Speed | null; then?: Then | null; after?: number[] }
export interface Origin { by: string; machine: string; session?: string; todo?: number }

const TITLE = 200, BODY = 20_000, BATCH = 200;
const LIVE = "('triage','queued','doing','needs_user')";
const COLUMNS = { after: "after_ids", then: "then_what", by: "made_by", queued: "queued_at", created: "created_at", updated: "updated_at", checking: "checking_at", deliveryId: "delivery_id", deliveryVersion: "delivery_version" } as Record<string, string>;
const column = (key: string) => COLUMNS[key] ?? key;

/** 显示 Issue #3，旧的 I3、#3 和纯数字仍可用。 */
export function idOf(text: unknown): number {
  const id = issueNumber(String(text));
  if (id === undefined) throw new Refused(`编号要写成 Issue #3 这样，看不懂 ${String(text)}`);
  return id;
}
export const refOf = (id: number) => `Issue #${id}`;

/** issue 自己的库。只管存和对不对得上，不管该不该做。 */
export class Book {
  private readonly db: Database;
  readonly chat: ChatBoard;
  readonly integrations: Integrations;
  constructor(dir: string, private readonly now: () => number, /** 那台电脑的主目录。 */ private readonly home: (machine: string) => string | undefined, /** 项目插件拔掉了就没有。 */ private readonly projects: () => Projects | undefined = () => undefined) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new Database(join(dir, "issues.db"), { create: true });
    this.db.run("pragma journal_mode=wal");
    this.db.run(`create table if not exists issues (
      id integer primary key autoincrement, title text not null, body text not null, status text not null default 'triage',
      machine text not null, project text not null, agent text, then_what text, after_ids text not null default '[]', note text not null default '', waiting text not null default '',
      made_by text not null, session text, todo integer, rev integer not null default 1, act text, nodded integer,
      job text, checking_at integer, result text not null default '', queued_at integer, created_at integer not null, updated_at integer not null)`);
    // 后来加的：绑着哪个项目；是不是点了名要在那台做。
    for (const column of ["bind integer", "pin integer not null default 1"]) try { this.db.run(`alter table issues add column ${column}`); } catch { /* 已经有了 */ }
    if (!this.db.query("select 1 from pragma_table_info('issues') where name='files'").get()) this.db.run("alter table issues add column files text not null default '[]'");
    if (!this.db.query("select 1 from pragma_table_info('issues') where name='assigned'").get()) this.db.run("alter table issues add column assigned text");
    if (!this.db.query("select 1 from pragma_table_info('issues') where name='speed'").get()) this.db.run("alter table issues add column speed text");
    this.tx(() => {
      if (!this.db.query("select 1 from pragma_table_info('issues') where name='delivery_id'").get()) this.db.run("alter table issues add column delivery_id text");
      if (!this.db.query("select 1 from pragma_table_info('issues') where name='delivery_version'").get()) this.db.run("alter table issues add column delivery_version integer not null default 0");
    });
    this.db.run("create table if not exists quota_wait (agent text primary key, until integer not null, known integer not null, probe text)");
    this.db.run("create table if not exists history (id integer primary key autoincrement, issue integer not null, at integer not null, who text not null, text text not null)");
    this.db.run("create index if not exists issues_status on issues(status)");
    this.integrations = new Integrations(this.db, this);
    this.chat = new ChatBoard(this.db, this, (machine, path) => {
      // 这是已经派出去的目录，按执行机的路径规则展示。不能让一条旧路径挡住整个看板。
      const home = this.home(machine), at = home ? resolve(home, path.replace(/^~(?=\/|$)/, home)) : path;
      const project = home && (at === home || at.startsWith(`${home}/`)) ? `~${at.slice(home.length)}` : at;
      return { project, bind: this.projects()?.at(machine, project, true)?.id ?? null };
    });
  }

  waits(): Wait[] { return this.db.query("select * from quota_wait").all() as Wait[]; }
  wait({ agent, until, known, probe }: Wait): void {
    this.db.query("insert or replace into quota_wait (agent, until, known, probe) values (?, ?, ?, ?)").run(agent, until, known, probe);
  }
  tried(job: string): void { this.db.query("delete from quota_wait where probe=?").run(job); }

  private read(row: Record<string, any>): Issue {
    return { ...Object.fromEntries(["id", "title", "body", "status", "machine", "project", "agent", "speed", "note", "waiting", "session", "bind", "pin", "todo", "rev", "act", "nodded", "assigned", "job", "result", "then", "by", "queued", "created", "updated", "checking", "deliveryId", "deliveryVersion"].map(key => [key, row[column(key)]])), after: JSON.parse(row.after_ids) as number[], files: JSON.parse(row.files) } as Issue;
  }
  where(sql: string, ...values: SQLQueryBindings[]): Issue[] { return this.db.query(`select * from issues where ${sql}`).all(...values).map(row => this.read(row as Record<string, any>)); }
  find(id: number): Issue | undefined { return this.where("id=?", id)[0]; }
  /** 补做会换掉当前活号，迟到的回信仍要对照这张单的最新进展。 */
  byJob(job: string): Issue | undefined {
    return this.where("job=?", job)[0] ?? this.where("id in (select issue from history where who='程序' and text=?)", "派出去了，" + job)[0];
  }
  get(id: number): Issue { const one = this.find(id); if (!one) throw new Refused(`没有 ${refOf(id)}`); return one; }
  live(): Issue[] { return this.where(`status in ${LIVE} order by id`); }
  count(status: Status): number { return (this.db.query("select count(*) n from issues where status=?").get(status) as { n: number }).n; }
  history(id: number): Array<{ at: number; who: string; text: string }> { return this.db.query("select at, who, text from history where issue=? order by id").all(id) as Array<{ at: number; who: string; text: string }>; }
  log(id: number, who: string, text: string): void { this.db.query("insert into history (issue, at, who, text) values (?,?,?,?)").run(id, this.now(), who, text); }
  tx<T>(work: () => T): T { return this.db.transaction(work)(); }

  isCurrent({ id, rev, act, job, deliveryId }: import("../delivery/issueChange.ts").IssueBinding, retry = false): boolean {
    const one = this.find(id);
    return one?.rev === rev && one.act === act && one.job === job && one.deliveryId === deliveryId &&
      (one.status === "doing" || retry && (one.status === "needs_user" || one.status === "done"));
  }

  recoverOffline(host: import("../../package.ts").Host) {
    for (const one of this.where("status='needs_user' and delivery_id is not null")) {
      const delivery = one.job ? host.changeJob(one.job) : undefined;
      if (delivery?.reconnecting) this.syncDelivery(one, delivery);
    }
  }

  syncDelivery(one: Issue, delivery: { verdict?: { audit?: unknown }; deliveryId: string; version: number; rev: number; phase: string; reason?: string;
    reconnecting?: boolean; jobRef: string; issue?: { id: number; rev: number; act: string } }): void {
    const { issue } = delivery;
    if (one.deliveryId !== delivery.deliveryId || one.job !== delivery.jobRef || !issue || one.id !== issue.id ||
      one.act !== issue.act || one.rev !== issue.rev) return;
    if (delivery.verdict?.audit) {
      if (one.deliveryVersion >= delivery.version) return;
      const active = ["reviewing", "verifying", "checking", "preparing", "editing", "capturing", "unknown"].includes(delivery.phase);
      const status = active ? "doing" : "needs_user";
      const note = active ? (["preparing", "editing", "capturing", "unknown"].includes(delivery.phase)
        ? "正在由原作者补做" : "正在复核，等待原评审和主脑结论") : delivery.reason ?? "复核未完成";
      this.tx(() => {
        const changed = this.db.run(`update issues set status=?,note=?,delivery_version=?,updated_at=max(updated_at+1,?)
          where id=? and rev=? and job=? and delivery_id=? and status in ('doing','needs_user') and delivery_version<?`,
          [status, note, delivery.version, this.now(), one.id, one.rev, one.job, one.deliveryId, delivery.version]);
        if (changed.changes && (one.note !== note || one.status !== status)) this.log(one.id, "程序", note);
      });
      return;
    }
    if (one.status === "needs_user" && delivery.rev === 1) {
      // 旧版把失联当成要主人处理。只接回原来那一版原话仍在的单，主人已经改过的不碰。
      if (delivery.reconnecting && one.deliveryVersion === delivery.version && one.note === delivery.reason) {
        this.set(one.id, { status: "doing" });
      }
      return;
    }
    if (one.deliveryVersion >= delivery.version) return;
    const status = delivery.phase === "delivered" || delivery.phase === "manual" ? "done"
      : delivery.phase === "blocked" || delivery.phase === "failed" || delivery.phase === "unknown" && !delivery.reconnecting ? "needs_user"
      : delivery.phase === "stopped" ? "triage" : "doing";
    const note = delivery.reason ?? (delivery.phase === "checking" ? "做完了，等着验收" : "");
    this.tx(() => {
      const { changes } = this.db.run(`update issues set status=?, delivery_version=?, note=?, checking_at=null, updated_at=max(updated_at+1,?)
        where id=? and rev=? and job=? and delivery_id=? and delivery_version<? and status in ('doing','needs_user')`,
      [status, delivery.version, note, this.now(), one.id, one.rev, one.job, delivery.deliveryId, delivery.version]);
      if (changes && (status !== "doing" || note && note !== one.note)) this.log(one.id, "程序", note || STATUS[status]);
    });
  }

  bindRepair(target: { audit?: boolean; id: number; rev: number; act: string; previousJob: string; job: string; deliveryId: string }): boolean {
    const { id, rev, act, previousJob, job, deliveryId } = target;
    const one = this.find(id);
    if (one?.rev !== rev || one.act !== act || one.deliveryId !== deliveryId || one.status !== "doing" && !(target.audit && one.status === "needs_user")) return false;
    if (one.job === job) return true;
    return this.tx(() => {
      const result = this.db.run(`update issues set status='doing', job=?, checking_at=null, note='正在补做', updated_at=max(updated_at+1,?)
        where id=? and rev=? and act=? and job=? and delivery_id=? and status=?`, [job, this.now(), id, rev, act, previousJob, deliveryId, one.status]);
      if (result.changes) this.log(id, "程序", `把验收问题交回原来的会话，${job}`);
      return result.changes === 1;
    });
  }

  set(id: number, values: Partial<Omit<Issue, "id">>): void {
    // 撤回和重新打开可能在同一毫秒。旧详情里的版本不能再用，也不改变正文的版本号。
    const entries = Object.entries({ ...values, updated: this.now() });
    this.db.query(`update issues set ${entries.map(([key]) => key === "updated" ? "updated_at=max(updated_at+1,?)" : `${column(key)}=?`).join(",")} where id=?`).run(...entries.map(([, value]) => (Array.isArray(value) ? JSON.stringify(value) : value) as SQLQueryBindings), id);
  }

  /** queued_at 同时是队位。钟没走时也接在队尾，给限额退回的活留着原位。 */
  queueTail(): number {
    const row = this.db.query("select max(queued_at) last from issues where status in ('queued','doing')").get() as { last: number | null };
    return Math.max(this.now(), (row.last ?? 0) + 1);
  }
  /** 只换排队的位子，不碰开工凭据、补充和续做的活号。老数据里同一毫秒可能挤了好几张。 */
  reorder(issue: number, target: number, side: "before" | "after"): boolean {
    return this.tx(() => {
      const rows = this.db.query("select id, queued_at from issues where status='queued' order by queued_at, id").all() as Array<{ id: number; queued_at: number }>;
      const list = rows.filter(row => row.id !== issue);
      const at = list.findIndex(row => row.id === target), moved = rows.find(row => row.id === issue);
      if (!moved || at < 0) return false;
      list.splice(side === "before" ? at : at + 1, 0, moved);
      let slot = -1;
      list.forEach((row, i) => {
        slot = Math.max(slot + 1, rows[i].queued_at);
        if (slot !== row.queued_at) this.set(row.id, { queued: slot });
      });
      this.log(issue, "主人", `排到 ${refOf(target)} ${side === "before" ? "前面" : "后面"}`);
      return true;
    });
  }

  /** 同一个目录只留一种写法。 */
  private place(machine: string, project: string): string {
    const path = project.trim().replace(/(.)\/+$/, "$1"), home = this.home(machine);
    if (!/^[~/]/.test(path) || path.length > 1000 || path.split("/").includes("..")) throw new Refused("项目要写目录，从 ~ 或 / 开头");
    return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
  }
  /** 写的是项目名，或者登记过的目录，就绑上那个项目；没登记的照目录记。没点名哪台的，目录先记个现在的，开始时再定。 */
  private spot(project: string, machine: string | undefined, from: string): Pick<Issue, "machine" | "project" | "bind" | "pin"> {
    const projects = this.projects(), text = project.trim();
    if (/^[~/]/.test(text) || !projects || !text) {
      const path = this.place(machine ?? from, text), one = projects?.at(machine ?? from, path, true);
      return { machine: machine ?? from, project: path, bind: one?.id ?? null, pin: machine || !one ? 1 : 0 };
    }
    const { id } = projects.need(text);
    if (machine) return { ...projects.place(id, machine), bind: id, pin: 1 };
    let at = { machine: from, project: "" };
    try { at = projects.place(id); } catch (error) { if (!(error instanceof Refused)) throw error; }
    return { ...at, bind: id, pin: 0 };
  }
  private check(one: Pick<Issue, "title" | "body" | "then"> & Pick<Draft, "speed">): void {
    if (one.speed) speedOf(one.speed);
    if (!one.title || one.title.length > TITLE || /\n/.test(one.title)) throw new Refused(`标题要写一行，${TITLE} 个字以内`);
    if (!/验收|acceptance/i.test(one.body)) throw new Refused("正文里没写验收标准，做完没法验");
    if (one.body.length > BODY) throw new Refused(`正文太长，最多 ${BODY} 个字，细节写在仓库的文件里再指过去`);
    if (one.then && one.then !== "push" && one.then !== "deploy") throw new Refused("then 只能是 push 或 deploy，不推就不写");
  }
  /** 顺着依赖走，走回自己就是绕成了圈。 */
  private circle(id: number, after: number[]): void {
    const seen = new Set<number>(), next = [...after];
    while (next.length) {
      const one = next.pop()!;
      if (one === id) throw new Refused(`${refOf(id)} 的依赖绕成圈了，等来等去谁都开始不了`);
      if (!seen.has(one)) { seen.add(one); next.push(...this.get(one).after); }
    }
  }

  /** 建一批，要么全建上，要么一个都不建。after 里可以写这一批里别人的代号。 */
  create(list: Array<Omit<Draft, "after"> & { key?: string; after?: unknown[] }>, from: Origin): Issue[] {
    if (!list.length || list.length > BATCH) throw new Refused(`一次建 1 到 ${BATCH} 个`);
    return this.tx(() => {
      const keys = new Map<string, number>(), made: number[] = [];
      list.forEach((draft, i) => {
        const where = list.length > 1 ? `第 ${i + 1} 个：` : "";
        try {
          const one = { title: (draft.title ?? "").trim(), body: (draft.body ?? "").trim(), then: draft.then || null, speed: draft.speed || null };
          this.check(one);
          const { machine, project, bind, pin } = this.spot(draft.project ?? "", draft.machine?.trim() || undefined, from.machine);
          const twin = this.where(`status in ${LIVE} and title=? and ((machine=? and project=?) or bind=?)`, one.title, machine, project, bind)[0];
          if (twin) throw new Refused(`已经有一个一样的：${refOf(twin.id)} ${twin.title}（${STATUS[twin.status]}）。要改就改它`);
          const id = Number(this.db.query("insert into issues (title, body, machine, project, bind, pin, agent, speed, then_what, made_by, session, todo, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .run(one.title, one.body, machine, project, bind, pin, draft.agent?.trim() || null, one.speed, one.then, from.by, from.session ?? null, from.todo ?? null, this.now(), this.now()).lastInsertRowid);
          if (draft.key !== undefined) { if (keys.has(draft.key)) throw new Refused(`代号 ${draft.key} 写了两遍`); keys.set(draft.key, id); }
          made.push(id);
          this.log(id, from.by, `在 ${from.machine} 上建的`);
        } catch (error) { throw error instanceof Refused ? new Refused(`${where}${error.message}`) : error; }
      });
      list.forEach((draft, i) => {
        const after = [...new Set((draft.after ?? []).map(one => keys.get(String(one)) ?? idOf(one)))];
        for (const one of after) if (!this.find(one)) throw new Refused(`第 ${i + 1} 个依赖的 ${refOf(one)} 不存在`);
        this.set(made[i], { after });
      });
      for (const id of made) this.circle(id, this.get(id).after);
      return made.map(id => this.get(id));
    });
  }

  /** 改待定的。没写到的不动。 */
  edit(id: number, draft: Draft, who: string): Issue {
    return this.tx(() => {
      const old = this.get(id);
      if (old.status !== "triage" && old.status !== "needs_user") throw new Refused(`${refOf(id)} 现在是“${STATUS[old.status]}”，内容不能改。要改先挪回待定`);
      const next = { ...old, ...Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== undefined)) } as Issue;
      next.title = next.title.trim(); next.body = next.body.trim(); next.then ||= null; next.speed ||= null; next.agent = next.agent?.trim() || null;
      this.check(next);
      const { machine: said, project: where } = { machine: draft.machine?.trim() || undefined, project: draft.project };
      if (where !== undefined) Object.assign(next, this.spot(where, said ?? (old.pin && /^\s*[~/]/.test(where) ? old.machine : undefined), old.machine));
      else if (said) Object.assign(next, this.spot(old.bind && this.projects()?.get(old.bind).name || old.project, said, old.machine));
      for (const one of next.after) this.get(one);
      this.circle(id, next.after);
      const { title, body, then, agent, speed, machine, project, bind, pin, after } = next;
      this.chat.detach(id);
      this.set(id, { title, body, then, agent, speed, machine, project, bind, pin, after, rev: old.rev + 1, ...(machine !== old.machine || project !== old.project ? { job: null } : {}) });
      this.log(id, who, "改了内容");
      return this.get(id);
    });
  }
}
