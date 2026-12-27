import { randomUUID } from "node:crypto";
import { redactSensitiveText } from "../../../util/redact.ts";
import type { Core } from "../../core.ts";
import type { JobState } from "../../package.ts";
import { Refused } from "../../turn.ts";
import { forbidsCommit } from "../code.ts";
import type { ChangeAuthor, ChangeFacts, ChangeLimit, ChangeObservation, ChangeTarget, ChangeTransport, OriginalSessionGuard } from "./changeTypes.ts";
import { createDeliveryStore } from "./store.ts";
import { type ChangeCheck, isChangeCheck, requirementsOf, reviewNeeded, testCommand } from "./changeChecks.ts";
import type { EffectPlan, EffectSource, ReleaseProfile } from "./effectTypes.ts";
import { subjectVersion } from "../../subjects.ts";
import { changeSnapshot } from "../../followup/takeovers.ts";
import { factsKey, viewFacts } from "./changeEvidence.ts";
import type { ChangeReceipt, ChangeReport } from "../node/deliveryChangeWire.ts";
import { editStart } from "./remoteChanges.ts";

type Phase = "preparing" | "editing" | "capturing" | "checking" | "verifying" | "reviewing" | "ready" | "blocked" | "unknown" | "failed" | "stopped" | "delivered" | "manual";
interface ChangeRow {
  delivery_id: string; rev: number; version: number; phase: Phase; attempt_id: string; job_id: number;
  request_json: string; candidate_id: string | null; reason: string | null; outcome_json: string | null;
}
interface Request {
  source: "chat" | "issue" | "followup"; act: string; limit: ChangeLimit; original: string; task: string; error?: string;
  takeover?: { fingerprint: string; actionId: number; session: OriginalSessionGuard };
  target: ChangeTarget; args: Record<string, unknown>; issue?: { id: number; rev: number };
  from: { todo?: number; byOwner: boolean; turn?: number };
}
interface Evidence { id: number; command: string; exitCode: number | null; at: number; coversCandidate: boolean }
interface EditReceipt { ok: boolean; said: string; failure?: JobState["failure"]; agent?: string; thread?: string }
interface Candidate extends ChangeFacts { paths: string[]; mixed: string[] }
interface Repair { author: ChangeAuthor; expected: Candidate; reason: string }
interface Verdict { items: ChangeCheck["items"]; reviewId?: string }
const requestOf = (row: ChangeRow): Request => JSON.parse(row.request_json) as Request;
const message = (err: unknown, fallback: string) => err instanceof Refused ? err.message : fallback;
const note = (text: string) => redactSensitiveText(text).slice(0, 4000);
const terminal = (state: Phase) => state === "stopped" || state === "failed" || state === "blocked" || state === "delivered" || state === "manual";
const editKeys = ["project", "machine", "agent", "model", "effort", "speed", "issueId", "issueRev"] as const;
function parseTask(original: string): { task: string; error?: string } {
  const parts = original.split(/(?<=[，。；,;\n])/);
  const removal = /^(?:(?:修完|改完|做完|完成后)[，、\s]*)?(?:请)?(?:先|直接|就)?(?:推上去|推送|上线|部署|发布|发版|提(?:个)?(?:PR|MR))$/i;
  const mentions = /(?:\bgit\s+push\b|\b(?:gh|glab)\s+(?:pr|mr)\s+(?:create|merge)\b|推上去|推到(?:远端|分支|线上)|推送到|部署到|上线到|发到生产|合并到(?:主分支|main)|发布到)/i;
  const safe = parts.filter(part => !removal.test(part.trim().replace(/[，。；,;]+$/, "").trim())).join("").trim().replace(/[，。；,;]+$/, "");
  return safe && !mentions.test(safe) ? { task: safe } : { task: "", error: "没法把修改要求和对外操作分清，请先说明只改什么" };
}
const matches = (old: ChangeFacts, after: ChangeFacts) => old.root === after.root && old.gitDir === after.gitDir
  && old.commonDir === after.commonDir && old.branch === after.branch && old.objectFormat === after.objectFormat;
export class Changes {
  private readonly pending = new Set<string>();
  private readonly observations = new Map<string, Set<Promise<void>>>();
  private readonly args = new Map<string, Pick<Record<string, unknown>, "issueTitle" | "issueImages">>();
  private readonly abort = new AbortController();
  private readonly polled = new Map<string, number>();
  constructor(private readonly core: Core, private readonly transport: ChangeTransport) {
    const { store } = core;
    createDeliveryStore(store);
    store.tx(() => {
      store.sqlite.run(`
      create table if not exists delivery_claims (
        node_id text not null, root text not null, delivery_id text not null, attempt_id text not null,
        primary key(node_id, root)
      );
      create table if not exists delivery_evidence (
        id integer primary key autoincrement, attempt_id text not null, candidate_id text,
        command text not null, exit_code integer, observed_at integer not null
      );
      create index if not exists delivery_evidence_attempt on delivery_evidence(attempt_id);
    `);
      if (!store.get("select 1 from pragma_table_info('delivery_evidence') where name='observed_key'")) {
        store.run("alter table delivery_evidence add column observed_key text");
      }
      if (!store.get("select 1 from pragma_table_info('delivery_attempts') where name='repair_json'")) {
        store.run("alter table delivery_attempts add column repair_json text");
      }
      if (!store.get("select 1 from pragma_table_info('delivery_attempts') where name='profile_json'")) {
        store.run("alter table delivery_attempts add column profile_json text");
      }
      if (!store.get("select 1 from pragma_table_info('delivery_attempts') where name='stop_requested'")) {
        store.run("alter table delivery_attempts add column stop_requested integer not null default 0");
      }
    });
  }

  open(task: string, args: Record<string, unknown>, act: string, from: Request["from"]): number {
    const target = this.transport.changeTarget(args);
    const issue = typeof args.issueId === "number" && typeof args.issueRev === "number" && typeof args.issueTitle === "function"
      ? { id: args.issueId, rev: args.issueRev } : undefined;
    const source = issue ? "issue" : "chat";
    const key = issue ? `change:issue:${issue.id}:${issue.rev}:${act}` : `change:chat:${act}`;
    const limit = forbidsCommit(task) ? "local" : args.then === "push" || args.then === "deploy" ? args.then : "commit";
    const parsed = parseTask(task);
    if (args.continue) parsed.error = "请先核对原来的交付和作者会话，这次还没有续派";
    const workerArgs = Object.fromEntries(editKeys.flatMap(key => typeof args[key] === "string" || typeof args[key] === "number" ? [[key, args[key]]] : []));
    const request: Request = { source, act, limit, original: task, ...parsed, target, args: workerArgs, from, issue };
    const row = this.reserve(key, request);
    if (issue && row.phase === "preparing") this.args.set(row.delivery_id, { issueTitle: args.issueTitle, issueImages: args.issueImages });
    queueMicrotask(() => this.kick(row));
    return row.job_id;
  }
  openTakeover(task: string, target: ChangeTarget, actionId: number, todo: number, rev: number, proof: { session: OriginalSessionGuard; fingerprint: string }): number {
    const gate = this.core.gate.row(actionId);
    if (!gate || gate.state !== "done" || gate.action !== "takeover_edit" || gate.todo !== todo || JSON.parse(gate.args).rev !== rev) {
      throw new Refused("接手的开工批准已经失效");
    }
    const parsed = parseTask(task);
    const row = this.reserve(`change:followup:takeover/${todo}/${rev}`, {
      source: "followup", act: `A${actionId}`, ...parsed, original: task, target, limit: "local", args: {},
      from: { todo, byOwner: true }, takeover: { ...proof, actionId },
    });
    queueMicrotask(() => this.kick(row));
    return row.job_id;
  }
  private reserve(key: string, request: Request): ChangeRow {
    const { core } = this, { store, clock } = core, { target, original, from } = request, content = JSON.stringify(request);
    const row = store.tx(() => {
      const before = store.get<ChangeRow>("select * from deliveries where source_key=?", key);
      if (before) {
        if (before.request_json !== content) throw new Refused("这次开工的范围已经变了，请重新交代");
        return before;
      }
      const id = randomUUID(), attempt = randomUUID(), now = clock.now(), job = core.jobs.reserve("code", original, from);
      store.run("insert into deliveries (delivery_id,source_key,request_json,rev,version,phase,attempt_id,job_id,created_at,updated_at,kind) values (?,?,?,1,1,'preparing',?,?,?,?,'change')",
        id, key, content, attempt, job, now, now);
      store.run("insert into delivery_attempts (attempt_id,delivery_id,rev,node_id,job_ref,state,created_at,updated_at) values (?,?,1,?,?,'preparing',?,?)",
        attempt, id, target.nodeId, `J${job}`, now, now);
      return this.row(id)!;
    });
    return row;
  }
  private row(id: string) { return this.core.store.get<ChangeRow>("select * from deliveries where delivery_id=? and kind='change'", id); }
  private job(id: number) { return this.core.store.get<ChangeRow>("select * from deliveries where job_id=? and kind='change'", id); }
  private attempt(row: ChangeRow) {
    return this.core.store.get<{ baseline_json: string | null; receipt_json: string | null; repair_json: string | null; stop_requested: number }>(
      "select baseline_json,receipt_json,repair_json,stop_requested from delivery_attempts where attempt_id=?", row.attempt_id);
  }
  effectSource(id: string): EffectSource | undefined {
    const row = this.row(id);
    if (!row || row.phase !== "ready" || !row.candidate_id) return undefined;
    const input = requestOf(row), view = this.forJob(row.job_id), raw = this.attempt(row)?.receipt_json;
    const initial = this.core.store.get<{ baseline_json: string | null; profile_json: string | null }>(
      "select baseline_json,profile_json from delivery_attempts where delivery_id=? and rev=? order by rowid limit 1", id, row.rev);
    if (!initial?.baseline_json || !initial.profile_json || !raw || !view?.candidate?.head || view.candidate.mixed.length || view.candidate.dirty.length) return undefined;
    const author = JSON.parse(raw) as EditReceipt, before = JSON.parse(initial.baseline_json) as ChangeFacts;
    const { profile } = JSON.parse(initial.profile_json) as { profile: ReleaseProfile; remoteBefore: string | null };
    if (!before.head || !author.agent || !author.thread) return undefined;
    const { root, gitDir, commonDir, branch, objectFormat, head: oid } = view.candidate;
    return { deliveryId: id, version: subjectVersion([id, row.rev, row.version]), rev: row.rev, candidateId: row.candidate_id,
      attemptId: row.attempt_id, nodeId: input.target.nodeId, cwd: input.target.cwd, oid, basis: before.head,
      repository: { root, gitDir, commonDir, branch, objectFormat }, limit: input.limit, profileRevision: profile.revision, todoId: input.from.todo,
      author: { jobRef: `J${row.job_id}`, agent: author.agent, thread: author.thread } };
  }
  effectFinished(plan: EffectPlan, passed: boolean, message: string) {
    const row = this.row(plan.deliveryId);
    if (row?.phase !== "ready" || row.rev !== plan.rev || row.attempt_id !== plan.attemptId || row.candidate_id !== plan.candidateId) return;
    const another = plan.kind === "push" && plan.profile.trigger === "manual" && requestOf(row).limit === "deploy";
    this.update(row, !passed ? "blocked" : another ? "ready" : "delivered", message);
  }
  subjects() {
    return this.core.store.all<ChangeRow & { updated_at: number }>(
      "select * from deliveries where kind='change' order by updated_at desc limit 100").map(row => {
      const input = requestOf(row);
      return { deliveryId: row.delivery_id, rev: row.rev, version: row.version, phase: row.phase, reason: row.reason,
        title: input.original.split("\n", 1)[0], todo: input.from.todo, issue: input.issue?.id,
        jobRef: `J${row.job_id}`, updatedAt: row.updated_at };
    });
  }
  owns(id: number): boolean { return !!this.job(id); }
  currentJob(deliveryId: string) { return this.row(deliveryId)?.job_id; }
  canTakeover(nodeId: string) { return nodeId === "local" || this.transport.remoteChanges?.supports(nodeId) === true; }
  stoppable(todo?: number): number[] {
    return this.core.store.all<ChangeRow>("select * from deliveries where kind='change' and phase not in ('stopped','failed','blocked','delivered','manual')")
      .filter(row => todo === undefined || requestOf(row).from.todo === todo).map(row => row.job_id);
  }
  forJob(id: number) {
    const row = this.job(id);
    if (!row) return undefined;
    const input = requestOf(row), attempt = this.attempt(row);
    const saved = row.candidate_id && this.core.store.get<{ snapshot_json: string }>("select snapshot_json from delivery_candidates where candidate_id=?", row.candidate_id);
    const candidate = saved ? JSON.parse(saved.snapshot_json) as Candidate : undefined;
    const fingerprint = candidate && factsKey(candidate);
    const evidence = this.core.store.all<{ id: number; command: string; exit_code: number | null; observed_at: number; observed_key: string | null }>(
      "select id,command,exit_code,observed_at,observed_key from delivery_evidence where attempt_id=? and candidate_id=? order by id", row.attempt_id, row.candidate_id);
    return {
      deliveryId: row.delivery_id, rev: row.rev, version: row.version, attemptId: row.attempt_id, phase: row.phase, limit: input.limit, source: input.source,
      reason: row.reason ?? undefined, candidateId: row.candidate_id,
      requirements: requirementsOf(input.task), verdict: row.outcome_json ? JSON.parse(row.outcome_json) as Verdict : undefined,
      before: attempt?.baseline_json ? JSON.parse(attempt.baseline_json) as ChangeFacts : undefined,
      candidate,
      evidence: evidence.map(({ id, command, exit_code, observed_at, observed_key }): Evidence =>
        ({ id, command, exitCode: exit_code, at: observed_at, coversCandidate: observed_key !== null && observed_key === fingerprint })),
    };
  }

  check(input: unknown, fromAttempt: string): string {
    if (!isChangeCheck(input)) throw new Refused("验收填写不完整");
    const row = this.row(input.deliveryId);
    if (!row || row.rev !== input.rev || row.candidate_id !== input.candidateId || row.attempt_id !== input.attemptId
        || fromAttempt !== input.attemptId || row.phase !== "checking" || !this.currentIssue(row, requestOf(row))) {
      throw new Refused("现在这版的待验改动和回信对不上");
    }
    const view = this.forJob(row.job_id)!, ids = new Set(input.items.map(one => one.requirementId));
    if (ids.size !== input.items.length || ids.size !== view.requirements.length || !view.requirements.every(one => ids.has(one.id))) {
      throw new Refused("每条验收要求都要写明结果，没验到的写未知");
    }
    const evidence = new Map(view.evidence.map(one => [one.id, one]));
    for (const item of input.items) {
      if (item.refs.some(ref => !evidence.has(ref))) throw new Refused("这条证据不属于当前待验版本");
      if (item.verdict !== "pass") continue;
      const passes = item.refs.map(ref => evidence.get(ref)!).filter(one => one.exitCode === 0 && testCommand(one.command));
      if (!passes.length) {
        throw new Refused("没有这版检查命令通过的退出码，不能填通过");
      }
      if (!passes.some(one => one.coversCandidate)) throw new Refused("测试通过时看到的不是待交付版本，不能填通过");
      const requirement = view.requirements.find(one => one.id === item.requirementId)!;
      if (/真机|人工确认|客户确认|线上复测/.test(requirement.text)) throw new Refused("这条要求要本人或指定环境确认，不能用命令结果代替");
    }
    const ok = input.items.every(one => one.verdict === "pass");
    const verdict: Verdict = { items: input.items.map(one => ({ ...one, reason: note(one.reason).slice(0, 500) })) };
    const failed = verdict.items.filter(one => one.verdict === "fail" && one.refs.some(ref => {
      const found = evidence.get(ref);
      return found?.coversCandidate && found.exitCode !== null && found.exitCode !== 0 && testCommand(found.command);
    }));
    if (failed.length) return this.repair(row, view.candidate!, failed.map(one => one.reason).join("\n"));
    const { core } = this;
    const changed = core.store.tx(() => {
      if (!this.update(row, ok ? "verifying" : "checking", ok ? null : "还有要求没通过验收")) return false;
      core.store.run("update deliveries set outcome_json=? where delivery_id=?", JSON.stringify(verdict), row.delivery_id);
      return true;
    });
    if (!changed) throw new Refused("验收前这件事变了，请重新核对");
    this.tick();
    core.changed();
    return ok ? "已登记逐条验收，程序正重新核对待交付的版本" : "还有要求没通过，先保留改动和依据";
  }

  finishIssue(job: number, byHand: boolean): void {
    const row = this.job(job);
    if (!row || row.phase === "delivered" || row.phase === "manual") return;
    if (!byHand) throw new Refused("这件事没有通过程序验收，不能挪到完成");
    if (["preparing", "editing", "capturing", "unknown"].includes(row.phase)) throw new Refused("原改动还在进行或没确认停下，先核对");
    const reviewId = (JSON.parse(row.outcome_json ?? "{}") as Verdict).reviewId;
    if (reviewId) void this.stopReview(reviewId);
    this.finalize(row, "manual", "主人自己定的，没有另外验");
  }

  private async stopReview(reviewId: string) {
    const ref = this.core.delivery?.get(reviewId)?.jobRef;
    return ref ? await this.core.jobs.stopResult(Number(ref.slice(1))).catch(() => ({ confirmed: false, text: "尚未确认独立复查停下" }))
      : { confirmed: false, text: "找不到这次独立复查的回执" };
  }

  tick(): void {
    for (const row of this.core.store.all<ChangeRow>("select * from deliveries where kind='change' and phase in ('preparing','editing','unknown','capturing','verifying','reviewing') order by updated_at limit 50")) this.kick(row);
  }
  close(): void { this.abort.abort(); }
  private kick(row: ChangeRow): void {
    if (this.core.dead || this.pending.has(row.delivery_id)) return;
    if ((row.phase === "editing" || row.phase === "unknown") && requestOf(row).target.nodeId !== "local") { this.poll(row); return; }
    if (row.phase === "editing") {
      if (!this.core.jobs.active(row.job_id)) this.update(row, "unknown", "没有确认上次改动是否停下，先保留原记录");
      return;
    }
    if (row.phase !== "preparing" && row.phase !== "capturing" && row.phase !== "verifying" && row.phase !== "reviewing") return;
    const id = row.delivery_id;
    this.pending.add(id);
    const perform = row.phase === "preparing" ? this.prepare(row) : row.phase === "capturing" ? this.capture(row) : this.verify(row);
    void perform.catch(error => {
      if (this.core.dead) return;
      const now = this.row(id);
      if (now?.phase === "preparing" || now?.phase === "capturing") this.end(now, "blocked", message(error, "这次没能核对改动范围"));
      else if (now?.phase === "verifying" || now?.phase === "reviewing") this.finalize(now, "blocked", message(error, "最后没能核对待交付版本"));
    }).finally(() => this.pending.delete(id));
  }
  private link(row: ChangeRow) {
    return { deliveryId: row.delivery_id, rev: row.rev, attemptId: row.attempt_id, nodeId: requestOf(row).target.nodeId, jobRef: `J${row.job_id}` };
  }
  private poll(row: ChangeRow) {
    const remote = this.transport.remoteChanges, then = this.polled.get(row.attempt_id) ?? 0;
    if (!remote || Date.now() - then < 2000) return;
    this.polled.set(row.attempt_id, Date.now());
    const stopping = !!this.attempt(row)?.stop_requested, link = this.link(row);
    this.pending.add(row.delivery_id);
    void (stopping ? remote.stop(link) : remote.status(link)).then(outcome => this.remoteResult(row, outcome)).catch(() => undefined)
      .finally(() => this.pending.delete(row.delivery_id));
  }
  private remoteResult(row: ChangeRow, receipt: ChangeReceipt) {
    if (this.core.dead) return;
    const current = this.row(row.delivery_id), { store, clock } = this.core;
    if (!current || current.attempt_id !== row.attempt_id || current.rev !== row.rev || !["editing", "unknown"].includes(current.phase)) return;
    const stopping = !!this.attempt(current)?.stop_requested;
    if (receipt.state === "unknown" || stopping && receipt.state === "running") {
      if (current.phase === "editing") this.update(current, "unknown", receipt.state === "unknown" ? receipt.reason ?? "原电脑还没回改动结果" : "还没确认停下");
    } else if (stopping || receipt.state === "stopped") {
      store.tx(() => {
        if (!this.update(current, "stopped", "原电脑已回话，工作区保留")) return;
        store.run("update jobs set state='stopped',ended_at=? where id=? and state='running'", clock.now(), row.job_id);
        store.run("delete from delivery_claims where attempt_id=?", row.attempt_id);
      });
    } else if (receipt.state === "notStarted") this.end(current, "blocked", receipt.reason ?? "执行机没有开工");
    else if (receipt.state === "done") this.completed(current, receipt.ok, receipt.said, undefined, receipt);
    else if (current.phase === "unknown") this.update(current, "editing");
    if (receipt.state === "done" || receipt.state === "notStarted" || receipt.state === "stopped") this.polled.delete(row.attempt_id);
    this.core.changed();
  }

  private update(row: ChangeRow, phase: Phase, reason: string | null = null): boolean {
    const { store, clock } = this.core, now = clock.now();
    if (!store.run("update deliveries set phase=?,reason=?,version=version+1,updated_at=? where delivery_id=? and rev=? and version=? and attempt_id=?",
      phase, reason, now, row.delivery_id, row.rev, row.version, row.attempt_id)) return false;
    store.run("update delivery_attempts set state=?,updated_at=? where attempt_id=?", phase, now, row.attempt_id);
    return true;
  }

  private currentIssue(row: ChangeRow, request: Request): boolean {
    const { issue, takeover, from } = request;
    if (takeover && (!from.todo || !this.core.takeovers?.isActive(from.todo, takeover.actionId))) return false;
    return !issue || this.core.packages.some(pack => pack.changeIssueCurrent?.({ ...issue, act: request.act, job: `J${row.job_id}`, deliveryId: row.delivery_id }) === true);
  }

  private ask(row: ChangeRow, target: ChangeTarget) {
    return { v: 1, nodeId: target.nodeId, cwd: target.cwd, block: [], deliveryId: row.delivery_id, rev: row.rev, attemptId: row.attempt_id };
  }

  private async prepare(row: ChangeRow): Promise<void> {
    const request = requestOf(row), { core } = this, { target, limit } = request;
    const rawRepair = this.attempt(row)?.repair_json, repair = rawRepair ? JSON.parse(rawRepair) as Repair : undefined;
    if (request.error) return this.end(row, "blocked", request.error);
    if (repair && request.issue && !core.packages.some(pack => pack.bindIssueRepair?.({
      ...request.issue!, act: request.act, previousJob: repair.author.jobRef, job: `J${row.job_id}`, deliveryId: row.delivery_id,
    }) === true)) return this.end(row, "blocked", "看板的补做单已经变了");
    if (!this.currentIssue(row, request)) return this.end(row, "blocked", "看板的开工单已经变了，没派出去");
    const before = viewFacts(await this.transport.inspectTarget({ ...this.ask(row, target), kind: "local", includeDirty: true }, this.abort.signal));
    if (core.dead) return;
    if (repair && factsKey(repair.expected) !== factsKey(before)) return this.end(row, "blocked", "补做前工作区已经变了，需要重新核对");
    if (!this.currentIssue(row, request)) return this.end(row, "blocked", "看板的开工单已经变了，没派出去");
    const preflight = before.hasRemote ? await this.transport.changePreflight?.(target, before) : undefined;
    if (core.dead) return;
    if (!this.currentIssue(row, request)) return this.end(row, "blocked", "看板的开工单已经变了，没派出去");
    if (before.hasRemote && !preflight) return this.end(row, "blocked", "还没核清推上去会不会自动上线，先把风险说清再改");
    if (target.nodeId !== "local" && !this.transport.remoteChanges) return this.end(row, "blocked", "这台节点还不能接经过验收的改动");
    const takeover = request.takeover;
    if (takeover && (!repair && changeSnapshot(before) !== takeover.fingerprint || !request.from.todo ||
      !await core.takeovers?.mayLaunch(request.from.todo, takeover.actionId, takeover.session.checkpoint))) {
      if (!core.dead) this.end(row, "blocked", "接手前工作区或本人会话已经变了，没有开工");
      return;
    }
    if (core.dead || !this.currentIssue(row, request)) return;
    const { store } = core;
    const reserved = store.tx(() => {
      if (!this.update(row, "editing")) return undefined;
      if (!store.run("insert or ignore into delivery_claims values (?,?,?,?)", target.nodeId, before.root, row.delivery_id, row.attempt_id)) {
        return this.row(row.delivery_id);
      }
      store.run("update delivery_attempts set baseline_json=?, profile_json=? where attempt_id=?",
        JSON.stringify(before), preflight ? JSON.stringify(preflight) : null, row.attempt_id);
      return this.row(row.delivery_id);
    });
    if (!reserved) return;
    if (!this.attempt(reserved)?.baseline_json) return this.end(reserved, "blocked", "同一个项目上还有一件事没核清，暂时不派第二个");
    if (target.nodeId !== "local") {
      const start = editStart(this.link(reserved), target, request.args, before, limit, request.act, request.task, repair?.author, takeover?.session);
      const outcome = await this.transport.remoteChanges!.start(start).catch(() => undefined);
      if (outcome) this.remoteResult(reserved, outcome);
      return;
    }
    const bound = { deliveryId: row.delivery_id, rev: row.rev, attemptId: row.attempt_id, nodeId: target.nodeId, before, limit, author: repair?.author };
    const args = { ...request.args, project: target.cwd, ...(repair && request.issue ? { issueTitle: async () => null } : this.args.get(row.delivery_id)) };
    this.args.delete(row.delivery_id);
    try {
      core.jobs.launchReserved(row.job_id, { task: repair ? `${request.task}\n\n验收没过，要补的是：${repair.reason}` : request.task, args, turn: request.from.turn, change: bound,
        observe: fact => this.observe(reserved, fact), finish: (ok, result, failure) => this.completed(reserved, ok, result, failure) });
    } catch (error) { this.end(reserved, "failed", message(error, "编辑器没能开工")); }
    core.changed();
  }

  private observe(row: ChangeRow, fact: ChangeObservation) {
    if (this.core.dead) return;
    const current = this.row(row.delivery_id);
    if (current?.phase !== "editing" || current.attempt_id !== row.attempt_id) return;
    const { store, clock } = this.core;
    if (fact.thread || fact.agent) {
      const receipt = JSON.parse(this.attempt(row)?.receipt_json ?? "{}") as Partial<EditReceipt>;
      store.run("update delivery_attempts set receipt_json=? where attempt_id=?",
        JSON.stringify({ ...receipt, ...(fact.thread ? { thread: fact.thread } : {}), ...(fact.agent ? { agent: fact.agent } : {}) }), row.attempt_id);
    }
    if (!fact.ran || store.get<{ n: number }>("select count(*) n from delivery_evidence where attempt_id=?", row.attempt_id)!.n >= 100) return;
    const command = note(fact.ran.command);
    const evidence = store.insert("delivery_evidence", { attempt_id: row.attempt_id, command, exit_code: fact.ran.code, observed_at: clock.now() });
    if (fact.ran.code === null || !testCommand(command)) return;
    const pending = this.observations.get(row.attempt_id) ?? new Set();
    this.observations.set(row.attempt_id, pending);
    const ask = this.ask(row, requestOf(row).target);
    const seen = this.transport.inspectTarget({ ...ask, kind: "local", includeDirty: true }, this.abort.signal).then(result => {
      if (this.core.dead) return;
      const key = factsKey(viewFacts(result));
      store.run("update delivery_evidence set observed_key=? where id=? and attempt_id=? and candidate_id is null", key, evidence, row.attempt_id);
    }).catch(() => undefined).finally(() => {
      pending.delete(seen);
      if (!pending.size) this.observations.delete(row.attempt_id);
    });
    pending.add(seen);
  }

  private completed(row: ChangeRow, ok: boolean, text: string, failure?: JobState["failure"], remote?: ChangeReport) {
    if (this.core.dead) return;
    const { store } = this.core;
    const changed = store.tx(() => {
      if (!this.update(row, "capturing")) return false;
      const author = JSON.parse(this.attempt(row)?.receipt_json ?? "{}") as Partial<EditReceipt>;
      if (remote) for (const fact of remote.evidence) store.insert("delivery_evidence", { attempt_id: row.attempt_id, command: fact.command,
        exit_code: fact.code, observed_at: remote.observedAt, observed_key: fact.observedKey });
      store.run("update delivery_attempts set receipt_json=? where attempt_id=?",
        JSON.stringify({ ...author, ...(remote ? { agent: remote.agent, thread: remote.thread } : {}), ok, said: note(text),
          failure: failure && { agent: failure.agent, problem: note(failure.problem), stalled: failure.stalled } }), row.attempt_id);
      return true;
    });
    if (!changed) return;
    this.core.jobs.forget(row.job_id);
    queueMicrotask(() => this.tick());
  }

  private async capture(row: ChangeRow): Promise<void> {
    await Promise.all(this.observations.get(row.attempt_id) ?? []);
    if (this.core.dead) return;
    const request = requestOf(row), { target, limit } = request;
    const attempt = this.attempt(row);
    if (!attempt?.baseline_json || !attempt.receipt_json) return this.end(row, "blocked", "没有原执行者的完整回执");
    const before = JSON.parse(attempt.baseline_json) as ChangeFacts;
    const receipt = JSON.parse(attempt.receipt_json) as EditReceipt;
    const ask = this.ask(row, target);
    const after = viewFacts(await this.transport.inspectTarget({ ...ask, kind: "local", includeDirty: true }, this.abort.signal));
    if (this.core.dead) return;
    if (!this.currentIssue(row, request) || !matches(before, after) || after.hasRemote !== before.hasRemote)
      return this.end(row, "blocked", "开工单、仓库、分支或远端已变化，需要重新核对");
    const repair = attempt.repair_json ? JSON.parse(attempt.repair_json) as Repair : undefined;
    const paths = new Set<string>(repair?.expected.paths ?? []);
    if (before.head !== after.head && after.head) {
      const got = await this.transport.inspectTarget({ ...ask, kind: "candidate", oid: after.head, ...(before.head ? { base: before.head } : {}) }, this.abort.signal);
      if (this.core.dead) return;
      if (!got.ok || got.kind !== "candidate" || got.facts.head !== after.head || !matches(after, { ...after, ...got.facts }))
        return this.end(row, "blocked", "没能完整核对新增提交");
      got.facts.scope.forEach(path => paths.add(path));
    }
    const current = new Map(after.dirty.map(file => [file.path, file]));
    const old = new Map(before.dirty.map(file => [file.path, file]));
    const mixed = before.dirty.filter(file => paths.has(file.path) || JSON.stringify(file) !== JSON.stringify(current.get(file.path))).map(file => file.path);
    for (const file of after.dirty) if (JSON.stringify(file) !== JSON.stringify(old.get(file.path))) paths.add(file.path);
    const candidate: Candidate = { ...after, paths: [...paths].sort(), mixed };
    const reason = !receipt.ok ? receipt.failure?.problem || "原执行者说没做成" : mixed.length ? "和主人原有改动混在一起，不能交付"
      : limit === "local" && before.head !== after.head ? "主人说不要提交，但提交号变了"
      : limit !== "local" && candidate.paths.length && (!after.head || after.head === before.head || after.dirty.some(file => !old.has(file.path))) ? "有改动还没提交，只保留在这台"
      : undefined;
    const { store, clock } = this.core, now = clock.now(), candidateId = randomUUID();
    const saved = store.tx(() => {
      if (!this.update(row, reason ? "blocked" : "checking", reason ?? null)) return false;
      store.run("insert into delivery_candidates values (?,?,?,?,?,?)", candidateId, row.delivery_id, row.rev, row.attempt_id, JSON.stringify(candidate), now);
      store.run("update deliveries set candidate_id=? where delivery_id=?", candidateId, row.delivery_id);
      store.run("update delivery_attempts set candidate_id=? where attempt_id=?", candidateId, row.attempt_id);
      store.run("update delivery_evidence set candidate_id=? where attempt_id=? and candidate_id is null", candidateId, row.attempt_id);
      store.run("delete from delivery_claims where attempt_id=?", row.attempt_id);
      this.mail(row, reason ?? "改动已取证，等逐条验收。尚未推送或上线。", receipt.said);
      return true;
    });
    if (saved) { this.core.changed(); this.core.loop.kick(); }
  }

  private async verify(row: ChangeRow): Promise<void> {
    const input = requestOf(row), view = this.forJob(row.job_id), receipt = this.attempt(row)?.receipt_json;
    if (!view?.candidate || !view.before || !view.verdict || !receipt) return this.finalize(row, "blocked", "找不到本次验收要对应的版本");
    const { candidate, before, verdict } = view;
    const readOnly = this.core.delivery;
    if (row.phase === "reviewing") {
      const review = verdict.reviewId && readOnly?.get(verdict.reviewId);
      if (!review || review.phase === "failed" || review.phase === "stopped") return this.finalize(row, "blocked", "独立复查没验成，请看原因");
      if (review.phase !== "done") return;
      if (review.oid !== candidate.head || !review.result) return this.finalize(row, "blocked", "复查的版本和候选对不上");
      if (review.result.findings.length) {
        this.repair(row, candidate, review.result.findings.map(one => `${one.path}:${one.line} ${one.text}`).join("\n"));
        return;
      }
    }
    const after = viewFacts(await this.transport.inspectTarget({ ...this.ask(row, input.target), kind: "local", includeDirty: true }, this.abort.signal));
    if (this.core.dead) return;
    if (!this.currentIssue(row, input) || !matches(candidate, after) || after.head !== candidate.head
        || after.hasRemote !== candidate.hasRemote || JSON.stringify(after.dirty) !== JSON.stringify(candidate.dirty)) {
      return this.finalize(row, "blocked", "核对时待交付版本已经变了，旧验收不能沿用");
    }
    if (row.phase === "verifying" && reviewNeeded(input.task, candidate.paths)) {
      if (!readOnly || !candidate.head || before.head === candidate.head || !candidate.paths.length || candidate.dirty.some(file => candidate.paths.includes(file.path))) {
        return this.finalize(row, "blocked", "这次需要独立复查，暂时没有可独立核对的提交");
      }
      const { store } = this.core;
      store.tx(() => {
        if (!this.update(row, "reviewing")) return;
        const author = JSON.parse(receipt) as EditReceipt;
        const review = readOnly.openReview({
          source: "change", sourceKey: row.candidate_id!, target: { ...input.target, authorAgent: author.agent }, expected: candidate,
          oid: candidate.head!, base: before.head ?? undefined, paths: candidate.paths,
          requirements: view.requirements.map(one => one.text.slice(0, 1000)),
        });
        store.run("update deliveries set outcome_json=? where delivery_id=?", JSON.stringify({ ...verdict, reviewId: review.deliveryId }), row.delivery_id);
      });
      this.core.changed();
      return;
    }
    const external = input.limit === "push" || input.limit === "deploy";
    this.finalize(row, external ? "ready" : "delivered", external ? "已检查，等核对对外范围。" : "已验收，改动留在这台。");
  }

  private repair(row: ChangeRow, expected: Candidate, reason: string): string {
    const { store, clock } = this.core, input = requestOf(row);
    const count = store.get<{ n: number }>("select count(*) n from delivery_attempts where delivery_id=? and rev=?", row.delivery_id, row.rev)!.n;
    const rawAuthor = this.attempt(row)?.receipt_json, author = JSON.parse(rawAuthor ?? "{}") as Partial<EditReceipt>;
    const safe = parseTask(reason);
    const stop = count >= 3 ? "已经补做两次，这次验收仍有问题"
      : !author.agent || !author.thread ? "找不到原作者的会话，没派补做"
      : safe.error ? "补做内容和对外动作分不开，没派补做"
      : !this.currentIssue(row, input) ? "看板的补做单已经变了" : undefined;
    if (stop) { this.finalize(row, "blocked", stop); return stop; }
    const result = store.tx(() => {
      if (!this.update(row, "preparing", "验收发现问题，准备让原作者补做")) return undefined;
      const id = randomUUID(), now = clock.now(), job = this.core.jobs.reserve("code", "补做验收发现的问题", input.from);
      const repair: Repair = { author: { jobRef: `J${row.job_id}`, agent: author.agent!, thread: author.thread! }, expected, reason: safe.task };
      store.run("insert into delivery_attempts (attempt_id,delivery_id,rev,node_id,job_ref,state,created_at,updated_at,repair_json) values (?,?,?,?,?,'preparing',?,?,?)",
        id, row.delivery_id, row.rev, input.target.nodeId, `J${job}`, now, now, JSON.stringify(repair));
      store.run("update deliveries set attempt_id=?,job_id=?,candidate_id=null,outcome_json=null where delivery_id=?",
        id, job, row.delivery_id);
      return this.row(row.delivery_id);
    });
    if (!result) throw new Refused("要补做的版本已经变了");
    queueMicrotask(() => this.kick(result));
    this.core.changed();
    return "已登记补做，修完会取新候选重新验";
  }

  private finalize(row: ChangeRow, phase: "blocked" | "ready" | "delivered" | "manual", text: string): void {
    const { core } = this;
    if (!core.store.tx(() => {
      if (!this.update(row, phase, text)) return false;
      const input = requestOf(row);
      core.inbox.put({ who: "result", name: `活 J${row.job_id}`, channel: "code", body: text, todo: input.from.todo,
        key: `change-result:${row.attempt_id}`, followsUp: input.from.byOwner });
      return true;
    })) return;
    core.changed();
    core.loop.kick();
  }

  private mail(row: ChangeRow, text: string, said?: string): void {
    const { core } = this, { store, clock } = core;
    store.run("update jobs set state=?,result=?,ended_at=? where id=? and state='running'",
      this.row(row.delivery_id)?.phase === "failed" ? "failed" : "done", text, clock.now(), row.job_id);
    const from = requestOf(row).from;
    const view = this.forJob(row.job_id);
    const checks = view?.phase === "checking" ? JSON.stringify({
      deliveryId: row.delivery_id, rev: row.rev, candidateId: view.candidateId, attemptId: row.attempt_id,
      requirements: view.requirements, files: view.candidate?.paths, evidence: view.evidence,
    }) : undefined;
    core.inbox.put({ who: "result", name: `活 J${row.job_id}`, channel: "code", key: `change:${row.attempt_id}`, todo: from.todo, followsUp: from.byOwner,
      body: [text, said && `执行器说：${said}`, checks && `验收依据：${checks}`].filter(Boolean).join("\n"),
      note: checks ? "先对照验收依据用 record_delivery_check，模型自报不能给自己验收" : "这是改动阶段的回信，不能当作验收通过或对外操作的许可" });
  }

  private end(row: ChangeRow, phase: "blocked" | "failed", reason: string): void {
    const { core } = this;
    if (!core.store.tx(() => {
      if (!this.update(row, phase, reason)) return false;
      core.store.run("delete from delivery_claims where attempt_id=?", row.attempt_id);
      this.mail(row, reason);
      return true;
    })) return;
    this.args.delete(row.delivery_id);
    core.changed();
    core.loop.kick();
  }

  async stopJob(id: number): Promise<{ confirmed: boolean; text: string }> {
    const row = this.job(id);
    if (!row || terminal(row.phase)) return { confirmed: true, text: `J${id} 已结束` };
    if (requestOf(row).target.nodeId !== "local" && (row.phase === "editing" || row.phase === "unknown") && this.transport.remoteChanges) {
      this.core.store.run("update delivery_attempts set stop_requested=1 where attempt_id=?", row.attempt_id);
      const found = await this.transport.remoteChanges.stop(this.link(row)).catch(() => undefined);
      if (found) this.remoteResult(row, found);
      const confirmed = !this.core.dead && this.row(row.delivery_id)?.phase === "stopped";
      return { confirmed, text: confirmed ? `J${id} 已确认停下，原目录保留` : `J${id} 尚未确认停下，连到原机再查` };
    }
    if (row.phase === "unknown") return { confirmed: false, text: `J${id} 尚未确认停下` };
    const asking = this.core.store.tx(() => this.update(row, "stopped") ? this.row(row.delivery_id) : undefined);
    if (!asking) return { confirmed: false, text: `J${id} 状态变了，请重新核对` };
    const child = row.phase === "reviewing" ? (JSON.parse(row.outcome_json ?? "{}") as Verdict).reviewId : undefined;
    const result = row.phase === "editing" ? await this.core.jobs.stopRegistered(id)
      : child ? await this.stopReview(child) : { confirmed: true, text: `J${id} 已停` };
    if (!this.core.dead) this.core.store.tx(() => {
      if (result.confirmed) {
        this.core.store.run("update jobs set state='stopped',ended_at=? where id=? and state='running'", this.core.clock.now(), id);
        this.core.store.run("delete from delivery_claims where attempt_id=?", row.attempt_id);
      } else this.update(asking, "unknown", result.text);
    });
    return result;
  }
}
