import type { AppPickWatchCommit, AppWatchNext } from "../../app/appSubjectsContract.ts";
import { MINUTE } from "../clock.ts";
import type { Core } from "../core.ts";
import type { ReviewInput, ReviewTarget, ReviewTransport } from "../packages/delivery/reviewTypes.ts";
import type { GitIdentity, HistoryPage, InspectAsk } from "../packages/node/deliveryWire.ts";
import type { CommitEvidence } from "../packages/remote/ear.ts";
import { subjectVersion } from "../subjects.ts";
import { Refused } from "../turn.ts";
import { todoVersion } from "./todos.ts";

type Candidate = HistoryPage["commits"][number];
type Identity = NonNullable<ReviewInput["expected"]>;
type Watch = {
  v: 1; kind: "nextCommit"; key: string; target: ReviewTarget; repository: Identity;
  path: string; base: string; requirements: string[]; binding: string; reportBy: number;
  candidates: Candidate[]; tip?: string; offset?: number; selected?: string; deliveryId?: string;
  since?: number; provenance?: CommitEvidence;
  count?: number; completed?: number; choicesAt?: number;
};
type Row = { id: number; rev: number; version: number; next_at: number | null; report_by: number; reported_at: number | null; known: string; session_task: string };
const interval = MINUTE;
const versionOf = (row: Row) => todoVersion(row.id, row.rev, row.version);
const repoOf = ({ root, gitDir, commonDir, branch, objectFormat }: GitIdentity): Identity => ({ root, gitDir, commonDir, branch, objectFormat });
const sameRepo = (expected: Identity, got: GitIdentity) => subjectVersion(repoOf(got)) === subjectVersion(expected);
const sessionOf = (row: Row) => JSON.parse(row.session_task) as Watch;
const attach = (target: ReviewTarget): Pick<InspectAsk, "v" | "nodeId" | "cwd" | "block"> & { probeId: string } => ({
  v: 1, probeId: crypto.randomUUID(), nodeId: target.nodeId, cwd: target.cwd, block: [],
});

/** 等版只读已绑定的机器和分支，Git 作者姓名不作为会话归属。 */
export class SessionTasks {
  private readonly pending = new Map<number, AbortController>();
  private readonly closed = new AbortController();
  constructor(private readonly core: Core, private readonly transport: ReviewTransport) {}

  async prepare(input: AppWatchNext) {
    const delivery = this.core.delivery;
    if (!delivery || input.reportBy <= this.core.clock.now()) throw new Refused("请定一个还没到的报告时间");
    const found = await delivery.selection(input.subjectKey, this.closed.signal);
    if (!found || input.version !== subjectVersion([input.subjectKey, found.target, found.identity])) throw new Refused("会话的仓库或分支变了，请重新打开");
    const { target, identity: repository } = found;
    const check = await this.transport.inspectTarget({
      ...attach(target), kind: "local", paths: [input.path], history: { base: input.baseSha },
    }, this.closed.signal);
    if (!check.ok || check.kind !== "local" || !check.facts.history || !sameRepo(repository, check.facts)) {
      throw new Refused("这台电脑没能核实目标文件和分支上的完整基线");
    }
    const base = await this.transport.inspectTarget({
      ...attach(target), kind: "candidate", oid: input.baseSha, paths: [input.path],
    }, this.closed.signal);
    if (!base.ok || base.kind !== "candidate" || base.facts.oid !== input.baseSha || !sameRepo(repository, base.facts)) throw new Refused("基线没有可查的这个文件");
    const live = await delivery.selection(input.subjectKey, this.closed.signal);
    if (!live || input.version !== subjectVersion([input.subjectKey, live.target, live.identity])) throw new Refused("查证时会话的仓库或分支变了");
    const requirements = input.requirements ?? ["检查这个文件在选定提交中实际改了什么，指出可能的问题"];
    const count = input.count && input.count > 1 ? input.count : undefined;
    const binding = subjectVersion([input.subjectKey, target, repository, input.path, input.baseSha, input.reportBy, requirements, ...(count ? [count] : [])]);
    return { v: 1, kind: "nextCommit", key: input.subjectKey, target, repository, path: input.path,
      base: input.baseSha, reportBy: input.reportBy, requirements, binding, candidates: [], count } satisfies Watch;
  }

  register(task: Watch) {
    const { store, clock } = this.core, now = clock.now();
    if (task.reportBy <= now) throw new Refused("报告时间已经过了");
    const existing = store.get<Row>("select * from todos where state='open' and json_extract(session_task,'$.binding')=?", task.binding);
    if (existing) return { todoId: existing.id, rev: existing.rev };
    const amount = task.count ? `接下来的 ${task.count} 版` : "下一版";
    const made = this.core.todos.addSessionTask(`等 ${task.path.slice(-160)} 的${amount}`,
      task.count ? "等这个文件的新提交，核实归属后逐版看" : "等这个文件的新提交，核实归属后看这一版",
      { ...task, since: now }, Math.min(now + interval, task.reportBy), task.reportBy);
    return { todoId: made.id, rev: made.rev };
  }

  private row(key: string) {
    const id = /^todo:([1-9]\d*)$/.exec(key)?.[1];
    return id ? this.core.store.get<Row>("select * from todos where id=? and json_extract(session_task,'$.kind')='nextCommit'", Number(id)) : undefined;
  }
  read(key: string) {
    const row = this.row(key);
    if (!row) return undefined;
    const task = sessionOf(row), open = this.openRow(row.id);
    return { subjectKey: key, version: this.selectionVersion(row, task), choicesAt: task.choicesAt, sessionKey: task.key, path: task.path, baseSha: task.base,
      candidates: task.candidates, reportBy: task.reportBy, known: row.known, nextAt: row.next_at,
      count: task.count ?? 1, completed: task.completed,
      selected: task.selected, deliveryId: task.deliveryId, provenance: task.provenance, canPick: !!open && !task.selected && task.reportBy > this.core.clock.now() };
  }
  private selectionVersion(row: Row, task: Watch) {
    return subjectVersion([row.id, row.rev, task.binding, task.base, task.selected, task.candidates, task.choicesAt]);
  }
  private openRow(id: number) {
    return this.core.store.get<Row>("select * from todos where id=? and state='open' and json_extract(session_task,'$.kind')='nextCommit'", id);
  }
  private active(row: Row) {
    if (this.closed.signal.aborted || this.core.dead) return undefined;
    const now = this.openRow(row.id);
    return now && now.rev === row.rev ? now : undefined;
  }

  async preparePick(input: AppPickWatchCommit) {
    const found = this.row(input.subjectKey), row = found && this.active(found), task = row && sessionOf(row);
    if (!row || !task || task.selected || task.reportBy <= this.core.clock.now() || input.version !== this.selectionVersion(row, task)) throw new Refused("等版事项已经变了");
    const candidate = task.candidates.find(one => one.oid === input.sha);
    if (!candidate || !task.tip) throw new Refused("这版不在已经核实的候选里");
    const proof = await this.transport.inspectTarget({
      ...attach(task.target), kind: "local", paths: [task.path], history: { base: task.base, tip: task.tip },
    }, this.closed.signal);
    const checked = await this.transport.inspectTarget({
      ...attach(task.target), kind: "candidate", oid: candidate.oid, base: candidate.parent, paths: [task.path], allowMissing: true,
    }, this.closed.signal);
    if (!proof.ok || proof.kind !== "local" || !proof.facts.history || !sameRepo(task.repository, proof.facts)
      || !checked.ok || checked.kind !== "candidate" || !sameRepo(task.repository, checked.facts)
      || checked.facts.oid !== candidate.oid || checked.facts.parents[0] !== candidate.parent) throw new Refused("这版或分支已经变了，暂时不能开始评审");
    return { row, task, candidate };
  }
  select({ row, task, candidate }: Awaited<ReturnType<SessionTasks["preparePick"]>>) {
    if (task.reportBy <= this.core.clock.now() || !this.core.todos.updateSessionTask(row.id, versionOf(row), {
      session_task: JSON.stringify({ ...task, selected: candidate.oid }), next_at: null,
      next_kind: "do_now", next_text: `独立看看 ${candidate.oid.slice(0, 12)}`, known: task.provenance ? "已核实这是原会话的提交" : "主人已选定这版",
    })) throw new Refused("等版事项已经改了，请重新打开");
    return { todoId: row.id, rev: row.rev, sha: candidate.oid };
  }

  private rows() { return this.core.store.all<Row>("select * from todos where state='open' and json_extract(session_task,'$.kind')='nextCommit' order by id"); }

  nudge(key: string) {
    const now = this.core.clock.now();
    const rows = this.core.store.all<Row>(`select * from todos where state='open' and json_extract(session_task,'$.kind')='nextCommit'
      and json_extract(session_task,'$.key')=? and json_extract(session_task,'$.selected') is null and report_by>? and next_at>?`, key, now, now + 1000);
    for (const row of rows) if (!this.pending.has(row.id)) this.core.todos.updateSessionTask(row.id, versionOf(row), { next_at: now + 1 });
    if (rows.length) this.core.changed();
  }

  tick() {
    const now = this.core.clock.now();
    for (const row of this.rows()) {
      const task = sessionOf(row);
      if (task.selected) { this.review(row, task); continue; }
      if (task.reportBy <= now) {
        this.pending.get(row.id)?.abort();
        if (row.reported_at !== null) this.core.todos.updateSessionTask(row.id, versionOf(row), { state: "done", next_at: null, next_kind: null, next_text: null });
        continue;
      }
      if (row.next_at === null || row.next_at > now || this.pending.has(row.id)) continue;
      const signal = new AbortController();
      this.pending.set(row.id, signal);
      void this.scan(row, task, signal.signal).catch(() => this.observed(row, task, "这次没能核实新提交")).finally(() => {
        this.pending.delete(row.id);
        if (!this.core.dead) this.core.changed();
      });
    }
    for (const [id, signal] of this.pending) if (!this.openRow(id)) signal.abort();
  }

  nextAt(): number | undefined {
    const due = this.rows().filter(row => !this.pending.has(row.id)).flatMap(row =>
      row.next_at === null ? [] : [row.next_at]);
    return due.length ? Math.min(...due) : undefined;
  }
  close() {
    this.closed.abort();
    for (const signal of this.pending.values()) signal.abort();
  }
  stop(id?: number) {
    for (const [todo, signal] of this.pending) if (id === undefined || todo === id) signal.abort();
  }

  private observed(row: Row, task: Watch, known: string, more = false) {
    if (!this.active(row) || task.reportBy <= this.core.clock.now()) return;
    this.core.todos.updateSessionTask(row.id, versionOf(row), {
      next_at: Math.min(this.core.clock.now() + (more ? 1000 : interval), task.reportBy),
      known: task.completed ? `已看 ${task.completed} 版。${known}` : known, session_task: JSON.stringify(task),
      next_text: task.candidates.length ? "请选你要看的提交" : "继续等这个文件的提交",
    });
  }
  private async scan(row: Row, task: Watch, signal: AbortSignal) {
    const got = await this.transport.inspectTarget({
      ...attach(task.target), kind: "local", paths: [task.path], history: {
        base: task.base, ...(task.offset ? { tip: task.tip, offset: task.offset } : {}),
      },
    }, signal);
    if (signal.aborted) return;
    if (!got.ok || got.kind !== "local" || !got.facts.history || !sameRepo(task.repository, got.facts)) {
      this.observed(row, { ...task, offset: undefined }, got.ok || got.reason === "changed" ? "分支或仓库有变动，候选需要重新核实" : "暂时看不到原电脑上的提交");
      return;
    }
    const page = got.facts.history;
    const earlier = task.tip === page.tip ? task.candidates : [];
    const candidates = [...new Map([...earlier, ...page.commits].map(one => [one.oid, one])).values()].slice(0, 25);
    const choicesAt = task.choicesAt && subjectVersion(task.candidates) === subjectVersion(candidates) ? task.choicesAt : this.core.clock.now();
    const next = { ...task, candidates, choicesAt: candidates.length ? choicesAt : undefined, tip: page.tip, offset: page.next ?? undefined };
    const first = candidates[0];
    if (first && !first.merge && first.change === "M" && task.since !== undefined) {
      const proofs = await this.core.packages.find(one => one.reviewCommitEvidence)?.reviewCommitEvidence?.(task.key) ?? [];
      const proof = Array.isArray(proofs) && proofs.find(one => one.root === task.repository.root && one.branch === task.repository.branch
        && one.at >= task.since! && one.at <= this.core.clock.now() && one.oid === first.oid && one.before === first.parent);
      if (proof && !signal.aborted && this.active(row) && task.reportBy > this.core.clock.now()) {
        const checked = await this.transport.inspectTarget({ ...attach(task.target), kind: "candidate", oid: first.oid, base: first.parent, paths: [task.path] }, signal);
        if (!signal.aborted && this.active(row) && checked.ok && checked.kind === "candidate" && sameRepo(task.repository, checked.facts)
          && checked.facts.oid === first.oid && checked.facts.parents[0] === first.parent) {
          this.select({ row, task: { ...next, provenance: proof }, candidate: first });
          return;
        }
      }
    }
    const label = candidates.length ? "找到了这个文件的提交，但归属还不能确定"
      : page.next === null ? "已查完这一版，还没有这个文件的新提交" : "正在查这个文件的提交";
    this.observed(row, next, label, page.next !== null && candidates.length < 25);
  }

  private review(row: Row, task: Watch) {
    const delivery = this.core.delivery, candidate = task.candidates.find(one => one.oid === task.selected);
    if (!delivery || !candidate) return;
    try {
      this.core.store.tx(() => {
        if (!this.active(row)) return;
        if (!task.deliveryId) {
          const start = delivery.openReview({ source: "followup", sourceKey: `next/${row.id}/${row.rev}/${candidate.oid}`, subjectKey: task.key,
            todoId: row.id, todoRev: row.rev, target: task.target, expected: task.repository,
            oid: candidate.oid, base: candidate.parent, paths: [task.path], requirements: task.requirements });
          this.core.todos.updateSessionTask(row.id, versionOf(row), { session_task: JSON.stringify({ ...task, deliveryId: start.deliveryId }),
            known: `正在核对 ${candidate.oid.slice(0, 12)}${task.provenance ? "（原会话的提交）" : "（主人选定）"}` });
          return;
        }
        const result = delivery.get(task.deliveryId);
        if (result && ["done", "failed", "stopped"].includes(result.phase)) {
          this.finishReview(row, task, candidate, result.phase === "done", result.reason);
        }
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.core.todos.updateSessionTask(row.id, versionOf(row), { state: "done", next_kind: null, next_text: null, known: error.message });
    }
  }

  private finishReview(row: Row, task: Watch, candidate: Candidate, passed: boolean, reason?: string) {
    const count = task.count ?? 1, completed = (task.completed ?? 0) + Number(passed);
    const now = this.core.clock.now(), bits = candidate.oid.slice(0, 12);
    if (passed && completed < count && now < task.reportBy) {
      this.core.todos.updateSessionTask(row.id, versionOf(row), { next_kind: "wait_for", next_at: Math.min(now + 1, task.reportBy),
        next_text: "继续等这个文件的新提交", known: `已看 ${completed} 版，最近核对 ${bits}，继续等下一版`,
        session_task: JSON.stringify({ ...task, completed, base: candidate.oid, selected: undefined, deliveryId: undefined,
          provenance: undefined, tip: undefined, offset: undefined, candidates: [] }) });
      return;
    }
    const known = !passed ? reason ?? "选定的这版没能看完" : count === 1 ? `看了 ${bits}，其他版还没看`
      : `已看 ${completed}/${count} 版，最近核对 ${bits}${completed < count ? "，等版时间到了" : ""}`;
    this.core.todos.updateSessionTask(row.id, versionOf(row), { state: "done", next_kind: null, next_text: null,
      known, session_task: JSON.stringify({ ...task, completed }) });
  }
}
