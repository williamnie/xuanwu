import { businessHeld } from "../../collaboration/commands.ts";
import { authorBrief, basisText, bindBasis, sameBasis } from "./reviewBasis.ts";
import { assessment, checkReplay, disposition, priorCases, type Followup, type Reviewed } from "./reviewLoop.ts";
import { verifiedChangeView, missingAcceptance } from "../issues/executions.ts";
import { carryReview, auditDecision } from "./issueReview.ts";
import { randomUUID } from "node:crypto";
import type { Core } from "../../core.ts";
import type { JobState } from "../../package.ts";
import { Refused, type Turn } from "../../turn.ts";
import type { Cause } from "../../gateRows.ts";
import type { ChangeFacts, ChangeObservation, ChangeTarget, ChangeTransport, OriginalSessionGuard, Preflight } from "./changeTypes.ts";
import { authorOf, bindingOf, type ChangeRow, editKeys, type EditReceipt, letterOf, message, note, type Phase, type Repair, type Request, requestOf, subjectsOf, terminal, type Verdict } from "./changeRow.ts";
import { createDeliveryStore, createChangeStore } from "./store.ts";
import { advanceReview, originalReview, readDecision, reviewedVerdict } from "./managedReview.ts";
import { isChangeCheck, MAX_REQUIREMENTS, requirementsOf, reviewNeeded } from "./changeChecks.ts";
import type { EffectPlan, EffectSource } from "./effectTypes.ts";
import { subjectVersion } from "../../subjects.ts";
import { changeSnapshot } from "../../followup/takeovers.ts";
import { type ExactFacts, sameRepository, unread } from "./changeEvidence.ts";
import { ChatChanges } from "./chatChange.ts";
import { ChangeLooks } from "./changeCapture.ts";
import { roundCommits, checkedText, evidenceOf, factsText, unverified } from "./handover.ts";
import type { HandedOver } from "./shipping.ts";
import { listed } from "../codeReport.ts";
import type { ChangeReceipt, ChangeReport } from "../node/deliveryChangeWire.ts";
import { authorMismatch, issueContinuation, reserveRepair, sendIssueImages } from "./issueChange.ts";
import { editStart } from "./remoteChanges.ts";
import { ResultExtensions } from "./resultExtension.ts";
import { MINUTE } from "../../clock.ts";
import { askBeforeShip, parseTask } from "./changeRequest.ts";
import { assignment, checkDispatch, direct, reporting } from "./agentDispatch.ts";
import { releaseEnvironment, sawRelease } from "./deploymentRead.ts";

/** 做完这么久没人验，就停在那里告诉主人，别悄悄挂着。 */
const UNCHECKED = 30 * MINUTE;
/** 交活时一直读不到提交，等这么久就停下来说。那台没连着的不算，连上再看。 */
const UNREAD = 10 * MINUTE;
const auditOf = (row: ChangeRow) => row.outcome_json ? (JSON.parse(row.outcome_json) as Verdict).audit : undefined;
export class Changes {
  /** 从这一刻起才有人能验。刚开机、主脑没额度的时候都不算时间。 */
  private awake: number;
  private readonly pending = new Set<string>();
  private readonly abort = new AbortController();
  private readonly polled = new Map<string, number>();
  private readonly looks: ChangeLooks;
  readonly chat: ChatChanges;
  readonly extensions: ResultExtensions;
  constructor(private readonly core: Core, private readonly transport: ChangeTransport) {
    const { store } = core;
    createDeliveryStore(store);
    this.chat = new ChatChanges(core, transport);
    this.looks = new ChangeLooks(core, transport, this.abort.signal);
    this.extensions = new ResultExtensions(core);
    createChangeStore(store);
    // 受管改动不走普通派活通道。查改动和过程时也要回执行它的那台电脑。
    transport.bindChangeNode?.(job => core.dead ? undefined : store.get<{ node_id: string }>(
      "select node_id from delivery_attempts where job_ref=?", job)?.node_id);
    this.awake = core.clock.now();
  }
  open(task: string, args: Record<string, unknown>, act: string, from: Request["from"]): number {
    const issue = typeof args.issueId === "number" && typeof args.issueRev === "number" && typeof args.issueTitle === "function"
      ? { id: args.issueId, rev: args.issueRev } : undefined;
    const target = issue ? this.transport.changeTarget(args) : this.chat.target(args);
    const source = issue ? "issue" : "chat";
    // 额度用完退回去再派的，还是那一次点头，得按上一个活分开。
    const key = issue ? `change:issue:${issue.id}:${issue.rev}:${act}${typeof args.resumeIssueJob === "string" ? `:${args.resumeIssueJob}` : ""}` : `change:chat:${act}`;
    const gate = this.core.gate.row(Number(act.slice(1)));
    const cause = gate && JSON.parse(gate.cause) as Cause;
    const scope = assignment(task, args, cause);
    const workerArgs = Object.fromEntries(editKeys.flatMap(key => typeof args[key] === "string" || typeof args[key] === "number" ? [[key, args[key]]] : []));
    const resume = issue ? issueContinuation(this.core, args.resumeIssueJob, issue.id, target, args.agent) : this.chat.resume(args, target, from);
    const request: Request = { source, act, ...scope, target, args: workerArgs, from, issue, resume };
    bindBasis(this.core, request, cause || undefined);
    if (issue && resume) request.reviewLine = carryReview(this.core, request, resume);
    return this.reserve(key, request).job_id;
  }
  openTakeover(task: string, target: ChangeTarget, actionId: number, todo: number, rev: number, proof: { session: OriginalSessionGuard; fingerprint: string; owns?: string[] }): number {
    const gate = this.core.gate.row(actionId);
    if (!gate || gate.state !== "done" || gate.action !== "takeover_edit" || gate.todo !== todo || JSON.parse(gate.args).rev !== rev) {
      throw new Refused("接手的开工批准已经失效");
    }
    const parsed = parseTask(task);
    if (proof.owns && !parsed.error) parsed.task += `\n\n只改这些文件：${JSON.stringify(proof.owns)}。其余文件和原暂存区保持原样。`;
    const row = this.reserve(`change:followup:takeover/${todo}/${rev}`, {
      source: "followup", act: `A${actionId}`, ...parsed, original: task, target, limit: "local", args: {},
      from: { todo, byOwner: true }, takeover: { ...proof, actionId },
    });
    return row.job_id;
  }
  openRetest(todo: number, rev: number, action: number, task: string, source: EffectSource) {
    if (!this.core.watches.repairs.active(todo, rev, action, source)) throw new Refused("原复测或批准已经失效");
    const row = this.reserve('change:retest/' + todo + '/' + rev, {
      source: "followup", act: 'A' + action, ...parseTask(task), original: task, limit: "local",
      target: { nodeId: source.nodeId, cwd: source.cwd }, args: {}, from: { todo, byOwner: false }, retest: { source, rev, action },
    });
    return row.delivery_id;
  }
  private reserve(key: string, request: Request): ChangeRow {
    const { core } = this, { store, clock } = core, { target, original, from } = request, content = JSON.stringify(request);
    const row = store.tx(() => {
      const before = store.get<ChangeRow>("select * from deliveries where source_key=?", key);
      if (before) {
        if (before.request_json !== content) throw new Refused("这次开工的范围已经变了，请重新交代");
        return before;
      }
      if (request.source === "chat") this.chat.guard(target, from.todo, request.resume?.jobRef);
      const id = randomUUID(), attempt = randomUUID(), now = clock.now(), job = core.jobs.reserve("code", original, { ...from, priorJob: request.resume?.jobRef });
      store.run("insert into deliveries (delivery_id,source_key,request_json,rev,version,phase,attempt_id,job_id,created_at,updated_at,kind) values (?,?,?,1,1,'preparing',?,?,?,?,'change')",
        id, key, content, attempt, job, now, now);
      store.run("insert into delivery_attempts (attempt_id,delivery_id,rev,node_id,job_ref,state,created_at,updated_at) values (?,?,1,?,?,'preparing',?,?)",
        attempt, id, target.nodeId, `J${job}`, now, now);
      return this.row(id)!;
    });
    queueMicrotask(() => this.kick(row));
    return row;
  }
  private row(id: string) { return this.core.store.get<ChangeRow>("select * from deliveries where delivery_id=? and kind='change'", id); }
  private job(id: number) { return this.core.store.get<ChangeRow>("select * from deliveries where job_id=? and kind='change'", id); }
  private attempt(row: ChangeRow) {
    return this.core.store.get<{ baseline_json: string | null; receipt_json: string | null; repair_json: string | null; stop_requested: number; profile_json: string | null }>(
      "select baseline_json,receipt_json,repair_json,stop_requested,profile_json from delivery_attempts where attempt_id=?", row.attempt_id);
  }
  effectSource(id: string): EffectSource | undefined {
    const row = this.row(id);
    if (!row || row.phase !== "ready" || !row.candidate_id) return undefined;
    const extended = this.extensions.current(id, row.rev, row.version);
    if (!this.currentIssue(row, requestOf(row), !!extended)) return undefined;
    if (extended) return extended;
    const input = requestOf(row), view = this.forJob(row.job_id), raw = this.attempt(row)?.receipt_json, first = this.first(row);
    if (!first?.baseline_json || !first.profile_json || !raw || !view?.candidate?.head || view.candidate.mixed?.length) return undefined;
    const author = JSON.parse(raw) as EditReceipt, before = JSON.parse(first.baseline_json) as ChangeFacts;
    const { profile } = JSON.parse(first.profile_json) as Preflight;
    if (!before.head || !author.agent || !author.thread) return undefined;
    const { root, gitDir, commonDir, branch, objectFormat, head: oid } = view.candidate, onlyEffect = view.verdict?.only;
    return { deliveryId: id, version: subjectVersion([id, row.rev, row.version]), rev: row.rev, candidateId: row.candidate_id,
      attemptId: row.attempt_id, nodeId: input.target.nodeId, cwd: input.target.cwd, oid, basis: before.head,
      repository: { root, gitDir, commonDir, branch, objectFormat }, limit: input.limit, profileRevision: profile.revision, todoId: input.from.todo,
      askBeforeShip: input.askBeforeShip ?? askBeforeShip(input.original), ...(onlyEffect ? { onlyEffect } : {}),
      author: { jobRef: `J${row.job_id}`, agent: author.agent, thread: author.thread } };
  }
  /** 收活时认下的：哪几个提交是这件活的、还有什么没验。以前的记录没有。 */
  handedOver(id: string): HandedOver | undefined {
    const row = this.row(id), view = row && this.forJob(row.job_id), { candidate } = view ?? {};
    if (!row || !candidate?.commits) return undefined;
    const profile = this.first(row)?.profile_json;
    return { commits: candidate.commits.map(one => one.oid), unnamed: !!candidate.unnamed, uncommitted: candidate.uncommitted, open: unverified(view!.requirements, view!.verdict),
      started: profile ? (JSON.parse(profile) as Preflight).remoteBefore : null, shipOnly: !!requestOf(row).shipOnly };
  }
  private first(row: ChangeRow) {
    return this.core.store.get<{ baseline_json: string | null; profile_json: string | null }>(
      "select baseline_json,profile_json from delivery_attempts where delivery_id=? and rev=? order by rowid limit 1", row.delivery_id, row.rev);
  }
  /** 推完、上完，把这件活也结了。返回要告诉主人的整句话：没验的、没上线的都带上。 */
  effectFinished(plan: EffectPlan, passed: boolean, message: string): string {
    const row = this.row(plan.deliveryId);
    if (row?.phase !== "ready" || row.rev !== plan.rev || row.attempt_id !== plan.attemptId || row.candidate_id !== plan.candidateId) return message;
    const wanted = plan.kind === "push" && requestOf(row).limit === "deploy", { trigger } = plan.profile;
    const open = unverified(requirementsOf(requestOf(row).task), row.outcome_json ? JSON.parse(row.outcome_json) as Verdict : undefined), more = open.length ? `。还没验的：${open.join("；")}` : "";
    const rest = !wanted || !passed ? "" : trigger === "none" ? "。没上线：这个项目没登记怎么上线" : trigger === "manual" ? "。还没上线，等主人点头" : "", said = passed ? message + rest + more : message;
    this.update(row, !passed || wanted && trigger === "none" ? "blocked" : wanted && trigger === "manual" ? "ready" : "delivered", said);
    return said;
  }
  /** 点推送时才看到主人自己已经推上去了。只要推的就算完，还要上线的改成只差上线。whole 是远端正好停在这一版。 */
  landed(id: string, candidateId: string, whole: boolean): void {
    const row = this.row(id);
    if (row?.phase !== "ready" || row.candidate_id !== candidateId || !row.outcome_json || this.extensions.current(id, row.rev, row.version)) return;
    const verdict = JSON.parse(row.outcome_json) as Verdict, { limit } = requestOf(row);
    if (limit === "push") this.finalize(row, "delivered", "远端已经有这个提交了，不用再推", verdict);
    else if (whole) this.finalize(row, "ready", "远端已经是这一版，还没上线，等主人点头", { ...verdict, only: "deploy" });
  }
  subjects() { return subjectsOf(this.core.store); }
  owns(id: number): boolean { return !!this.job(id); }
  currentJob(deliveryId: string) { return this.row(deliveryId)?.job_id; }
  canTakeover(nodeId: string) { return nodeId === "local" || this.transport.remoteChanges?.supports(nodeId) === true; }
  stoppable(todo?: number): number[] {
    return this.core.store.all<ChangeRow>("select * from deliveries where kind='change' and phase not in ('stopped','failed','blocked','accepted','delivered','manual')")
      .filter(row => todo === undefined || requestOf(row).from.todo === todo).map(row => row.job_id);
  }
  forJob(id: number) {
    const row = this.job(id);
    if (!row) return undefined;
    return verifiedChangeView(this.core, row);
  }
  check(input: unknown, fromAttempt: string, turn?: Turn): string {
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
    if (input.items.some(one => one.refs?.some(ref => !view.evidence.some(seen => seen.id === ref)))) throw new Refused("引用的命令编号不是这一轮的，照信里的写");
    if (view.verdict?.awaitingReview) throw new Refused("这版已经验过，请用 decide_code_review 处理评审意见");
    const deep = (input.review === "deep" && !!view.candidate?.commits?.length) || !!originalReview(this.attempt(row)?.repair_json) || !!requestOf(row).reviewLine;
    const facts = assessment(input, view.requirements);
    const verdict: Reviewed = { assessment: facts, ...(deep ? { deep } : {}), items: input.items.map(one => ({ ...one, reason: note(one.reason).slice(0, 500) })) };
    const failed = verdict.items.filter(one => one.verdict === "fail");
    const request = requestOf(row);
    if (request.dispatch === "deploy" && sawRelease(turn, row.attempt_id, request, view.before, view.candidate?.head))
      Object.assign(verdict, { live: true, releaseEnvironment: releaseEnvironment(request.original) });
    if (!failed.length && disposition("accept", facts.cases) === "recheck") throw new Refused("尚有反例未核实，不能直接验收通过");
    if (!failed.length && !deep) checkReplay(this.core, row, facts.cases, verdict.items);
    if (failed.length && !direct(request)) return this.repair(row, failed.map(one => one.reason).join("\n"), verdict);
    const { core } = this;
    const changed = core.store.tx(() => this.update(row, "verifying") && !!this.judged(row, verdict));
    if (!changed) throw new Refused("验收前这件事变了，请重新核对");
    this.tick();
    core.changed();
    return "记下了。程序再看一眼提交还在不在，结果另外来信";
  }
  private judged(row: ChangeRow, verdict: Verdict) {
    return this.core.store.run("update deliveries set outcome_json=? where delivery_id=?", JSON.stringify(verdict), row.delivery_id);
  }

  finishIssue(job: number, byHand: boolean): void {
    const row = this.job(job);
    if (!row || row.phase === "delivered" || row.phase === "manual") return;
    if (!byHand) throw new Refused(row.phase === "accepted" ? "技术验收通过，等待主人明确放行" : "这件事没有通过程序验收，不能挪到完成");
    if (row.phase === "accepted" && this.forJob(job)?.reviewState !== "accepted") throw new Refused(missingAcceptance);
    if (row.phase === "accepted") { this.finalize(row, "delivered", "技术验收通过，主人确认放行"); return; }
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
    for (const row of this.core.store.all<ChangeRow>("select * from deliveries where kind='change' and phase in ('preparing','editing','unknown','capturing','checking','verifying','reviewing') order by updated_at limit 50")) this.kick(row);
  }
  close(): void { this.abort.abort(); }
  holdIdle(job: number) {
    const row = this.job(job);
    if (row && businessHeld(this.core, job) && ["ready", "checking"].includes(row.phase) && !this.core.effects?.activeFor(row.delivery_id).length)
      this.end(row, "blocked", "已按暂停要求保留现场，恢复前请重新核对版本和范围");
  }
  private kick(row: ChangeRow): void {
    if (this.core.dead || this.pending.has(row.delivery_id)) return;
    if ((row.phase === "editing" || row.phase === "unknown") && requestOf(row).target.nodeId !== "local") { this.poll(row); return; }
    if (row.phase === "editing") { if (!this.core.jobs.active(row.job_id)) this.resume(row); return; }
    if (row.phase === "unknown") return this.stopAgain(row);
    if (row.phase === "checking") return this.unchecked(row);
    if (row.phase !== "preparing" && row.phase !== "capturing" && row.phase !== "verifying" && row.phase !== "reviewing") return;
    const id = row.delivery_id;
    if (row.phase === "capturing" && Date.now() - (this.polled.get(row.attempt_id) ?? 0) < 2000) return;
    this.pending.add(id);
    const perform = row.phase === "preparing" ? this.prepare(row) : row.phase === "capturing" ? this.capture(row) : this.verify(row);
    void perform.catch(error => {
      if (this.core.dead) return;
      const now = this.row(id);
      if (now?.phase === "preparing" || now?.phase === "capturing") this.end(now, "blocked", message(error, "这次没能核对改动范围"));
      else if (now?.phase === "verifying" || now?.phase === "reviewing") this.finalize(now, "blocked", message(error, "最后没能核对待交付版本"));
    }).finally(() => this.pending.delete(id));
  }
  /** 改到一半玄武重启了：回到原来那段对话接着干。接不上才说不清楚。 */
  private resume(row: ChangeRow): void {
    const request = requestOf(row), attempt = this.attempt(row);
    // 接手和复测的准许可能在关着的时候收回了，收回了就不接着改。
    if (!businessHeld(this.core, row.job_id) && attempt?.baseline_json && !attempt.stop_requested && (!request.issue && !request.takeover && !request.retest || this.currentIssue(row, request))) try {
      if (this.core.jobs.resumeReserved(row.job_id, {
        change: bindingOf(row, JSON.parse(attempt.baseline_json), attempt.repair_json ? JSON.parse(attempt.repair_json) : undefined),
        observe: fact => this.observe(row, fact), finish: (ok, result, failure) => this.completed(row, ok, result, failure),
      })) return;
    } catch (error) { console.error(`[core] J${row.job_id} 重启后没接上`, error); }
    this.update(row, "unknown", "玄武重启过，接不上原来的会话，不知道它停了没有。改动留在原目录，叫停这件，项目才让出来");
  }
  /** 叫停过、还没确认的，隔一会儿再停一次，停住了项目就让出来。 */
  private stopAgain(row: ChangeRow): void {
    const now = Date.now();
    if (!this.attempt(row)?.stop_requested || !this.core.jobs.active(row.job_id) || now - (this.polled.get(row.attempt_id) ?? 0) < 30_000) return;
    this.polled.set(row.attempt_id, now);
    void this.stopJob(row.job_id).then(() => this.core.changed(), () => undefined);
  }
  private unchecked(row: ChangeRow): void {
    const { clock, loop } = this.core, now = clock.now();
    if (loop.quotaPaused) this.awake = now;
    else if (now - Math.max(row.updated_at, this.awake) > UNCHECKED) this.finalize(row, "blocked",
      row.outcome_json && JSON.parse(row.outcome_json).awaitingReview ? "评审意见还没决定，未自动返工，改动留在原目录" : "改完半小时了，还没人验，先停在这里。改动留在原目录");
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
    const status = stopping ? remote.stop(link) : businessHeld(this.core, row.job_id) ? remote.pausedStatus?.(link) : remote.status(link);
    void Promise.resolve(status).then(outcome => { if (outcome) this.remoteResult(row, outcome); }).catch(() => undefined)
      .finally(() => this.pending.delete(row.delivery_id));
  }
  private remoteResult(row: ChangeRow, receipt: ChangeReceipt) {
    if (this.core.dead) return;
    const current = this.row(row.delivery_id), { store } = this.core;
    if (!current || current.attempt_id !== row.attempt_id || current.rev !== row.rev || !["editing", "unknown"].includes(current.phase)) return;
    const stopping = !!this.attempt(current)?.stop_requested;
    if (receipt.state === "unknown" || stopping && receipt.state === "running") {
      if (current.phase === "editing") this.update(current, "unknown", receipt.state === "unknown" ? receipt.reason ?? "原电脑还没回改动结果" : "还没确认停下");
    } else if (stopping || receipt.state === "stopped") {
      store.tx(() => {
        if (this.update(current, "stopped", receipt.state === "stopped" && receipt.reason || "原电脑已回话，工作区保留")) this.release(row);
      });
    } else if (receipt.state === "notStarted") this.end(current, "blocked", receipt.reason ?? "执行机没有开工");
    else if (receipt.state === "done") this.completed(current, receipt.ok, receipt.said, undefined, receipt);
    else if (current.phase === "unknown") this.update(current, "editing");
    if (receipt.state === "done" || receipt.state === "notStarted" || receipt.state === "stopped") this.polled.delete(row.attempt_id);
    this.core.changed();
  }

  /** 确认停下了：活算停，项目让出来。 */
  private release(row: ChangeRow): void {
    const { store, clock } = this.core;
    store.run("update jobs set state='stopped',ended_at=? where id=? and state='running'", clock.now(), row.job_id);
    store.run("delete from delivery_claims where attempt_id=?", row.attempt_id);
  }
  private update(row: ChangeRow, phase: Phase, reason: string | null = null): boolean {
    const { store, clock } = this.core, now = clock.now();
    if (!store.run("update deliveries set phase=?,reason=?,version=version+1,updated_at=? where delivery_id=? and rev=? and version=? and attempt_id=?",
      phase, reason, now, row.delivery_id, row.rev, row.version, row.attempt_id)) return false;
    store.run("update delivery_attempts set state=?,updated_at=? where attempt_id=?", phase, now, row.attempt_id);
    if (terminal(phase) && requestOf(row).retest) this.core.watches.repairs.finish(row.delivery_id, phase === "delivered", reason ?? "已停止");
    return true;
  }

  private currentIssue(row: ChangeRow, request: Request, retry = false): boolean {
    if (businessHeld(this.core, row.job_id) || !sameBasis(this.core, request)) return false;
    const { issue, takeover, from, retest } = request;
    if (retest && (!from.todo || !this.core.watches.repairs.active(from.todo, retest.rev, retest.action, retest.source))) return false;
    if (takeover && (!from.todo || !this.core.takeovers?.isActive(from.todo, takeover.actionId))) return false;
    if (issue && row.outcome_json && (JSON.parse(row.outcome_json) as Verdict).audit) {
      if (!this.core.packages.some(pack => ["needs_user", "doing"].includes(pack.reportIssue?.(issue.id)?.status ?? ""))) return false;
      retry = true;
    }
    return !issue || this.core.packages.some(pack => pack.changeIssueCurrent?.({ ...issue, act: request.act, job: `J${row.job_id}`, deliveryId: row.delivery_id }, retry) === true);
  }

  private async prepare(row: ChangeRow): Promise<void> {
    const request = requestOf(row), { core } = this, { target, limit } = request;
    const rawRepair = this.attempt(row)?.repair_json, repair = rawRepair ? JSON.parse(rawRepair) as Followup : undefined;
    if (request.error) return this.end(row, "blocked", request.error);
    if (requirementsOf(request.task).length > MAX_REQUIREMENTS) return this.end(row, "blocked", `一次最多能核对 ${MAX_REQUIREMENTS} 条验收要求，请分成几件再开工`);
    if (businessHeld(core, row.job_id)) return this.end(row, "blocked", "已经暂停，没有继续派工");
    if (repair && request.issue && !core.packages.some(pack => pack.bindIssueRepair?.({
      ...request.issue!, audit: !!auditOf(row) || !!repair.resumed, act: request.act, previousJob: repair.author.jobRef, job: `J${row.job_id}`, deliveryId: row.delivery_id,
    }) === true)) return this.end(row, "blocked", "看板的补做单已经变了");
    if (!this.currentIssue(row, request)) return this.end(row, "blocked", "看板的开工单已经变了，没派出去");
    const before = await this.looks.start(row, request);
    if (core.dead) return;
    if (!this.currentIssue(row, request)) return this.end(row, "blocked", "看板的开工单已经变了，没派出去");
    let why = "还没核清推送目标和上线方式";
    if (request.dispatch && before.hasRemote) await this.looks.rememberRemote(target, before, request);
    const preflight = !request.dispatch && before.hasRemote ? await this.transport.changePreflight?.(target, before, info => { why = info; }) : undefined;
    if (core.dead) return;
    if (!this.currentIssue(row, request)) return this.end(row, "blocked", "看板的开工单已经变了，没派出去");
    if (!request.dispatch && before.hasRemote && !preflight && (limit === "push" || limit === "deploy")) return this.end(row, "blocked", `没有开工：${why}。条件没变，不要重复派`);
    if (target.nodeId !== "local" && !this.transport.remoteChanges) return this.end(row, "blocked", "这台节点还不能接经过验收的改动");
    if (repair?.resumed?.baseline && before.head !== repair.resumed.baseline) return this.end(row, "blocked", "诊断后的基线已变，未派作者");
    const retest = request.retest?.source;
    if (retest && (preflight?.remoteBefore !== retest.oid || !repair && (before.dirty?.length || before.head !== retest.oid ||
      !sameRepository(before, { ...before, ...retest.repository })))) return this.end(row, "blocked", "复测版本或工作区已变，没开始补做");
    const author = authorOf(request, repair);
    const takeover = request.takeover;
    if (takeover && (!repair && changeSnapshot(before as ExactFacts) !== takeover.fingerprint || !request.from.todo ||
      !await core.takeovers?.mayLaunch(request.from.todo, takeover.actionId, takeover.session.checkpoint))) {
      if (!core.dead) this.end(row, "blocked", "接手前工作区或本人会话已经变了，没有开工");
      return;
    }
    if (core.dead || !this.currentIssue(row, request)) return;
    const materials = request.issue && core.packages.find(pack => pack.changeIssueMaterials)?.changeIssueMaterials?.(request.issue.id, `J${row.job_id}`);
    const active = () => !core.dead && this.row(row.delivery_id)?.version === row.version && this.currentIssue(row, request);
    const issue = target.nodeId !== "local" && request.issue && materials?.issueImages
      ? await sendIssueImages(core, this.transport, target.nodeId, request.issue.id, `J${row.job_id}`, materials.issueImages, active) : undefined;
    if (!active()) return;
    const task = [authorBrief(request, repair?.reason),
      before.half && `目录里 ${listed(before.half)} 是上一轮留下还没提交的。是你改的就接着用，做完一起提交；不是你改的别动。`].filter(Boolean).join("\n\n");
    const { store } = core;
    const reserved = store.tx(() => {
      if (!this.update(row, "editing")) return undefined;
      if (!store.run("insert or ignore into delivery_claims values (?,?,?,?)", target.nodeId, before.root, row.delivery_id, row.attempt_id)) {
        return this.row(row.delivery_id);
      }
      store.run("update delivery_attempts set baseline_json=?, profile_json=? where attempt_id=?",
        JSON.stringify(before), preflight ? JSON.stringify({ profile: preflight.profile, remoteBefore: preflight.remoteBefore }) : null, row.attempt_id);
      return this.row(row.delivery_id);
    });
    if (!reserved) return;
    if (!this.attempt(reserved)?.baseline_json) return this.end(reserved, "blocked", "同一个项目上还有一件事没核清，暂时不派第二个");
    if (target.nodeId !== "local") {
      const start = editStart(this.link(reserved), target, { ...request.args, usual: this.transport.changeDefaults?.(target) }, before, limit, request.act, task, author, takeover?.session);
      const { send, shipOnly } = bindingOf(row, before, repair);
      if (send || shipOnly) Object.assign(start, { ...(send ? { send } : {}), ...(shipOnly ? { shipOnly } : {}) });
      if (issue) start.issue = issue;
      const outcome = await this.transport.remoteChanges!.start(start).catch(() => undefined);
      if (outcome) this.remoteResult(reserved, outcome);
      return;
    }
    const args = { ...request.args, project: target.cwd, ...materials,
      ...(repair && request.issue ? { issueNote: task } : {}) };
    try {
      core.jobs.launchReserved(row.job_id, { task, args, turn: request.from.turn, change: bindingOf(row, before, repair),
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
    store.insert("delivery_evidence", { attempt_id: row.attempt_id, command: note(fact.ran.command), exit_code: fact.ran.code, observed_at: clock.now() });
  }

  private completed(row: ChangeRow, ok: boolean, text: string, failure?: JobState["failure"], remote?: ChangeReport) {
    if (this.core.dead) return;
    const { store } = this.core;
    const changed = store.tx(() => {
      if (!this.update(row, "capturing")) return false;
      const author = JSON.parse(this.attempt(row)?.receipt_json ?? "{}") as Partial<EditReceipt>;
      if (remote) for (const fact of remote.evidence) store.insert("delivery_evidence", { attempt_id: row.attempt_id, command: fact.command,
        exit_code: fact.code, observed_at: remote.observedAt });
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
    const request = requestOf(row), attempt = this.attempt(row), { store, clock } = this.core;
    if (!attempt?.baseline_json || !attempt.receipt_json) return this.end(row, "blocked", "没有原执行者的完整回执");
    if (!this.currentIssue(row, request) && !businessHeld(this.core, row.job_id)) return this.end(row, "blocked", "开工单已经变了，需要重新核对");
    const receipt = JSON.parse(attempt.receipt_json) as EditReceipt;
    this.polled.set(row.attempt_id, Date.now());
    const got = await this.looks.collect(row, request, { baseline_json: attempt.baseline_json, profile_json: attempt.profile_json }, receipt);
    if (this.core.dead) return;
    if ("later" in got) {
      const offline = got.later === "offline" && request.target.nodeId !== "local";
      // 断了多久都不算时间，连上以后重新数。
      if (offline !== !!row.reason) { if (this.update(row, "capturing", offline ? "做完了，那台电脑这会儿没连着，连上就接着看提交" : null)) this.core.changed(); }
      else if (!offline && clock.now() - row.updated_at > UNREAD) this.end(row, "blocked", `做完了，可是${unread(got.later)}`);
      return;
    }
    this.polled.delete(row.attempt_id);
    if (!this.currentIssue(row, request) && !businessHeld(this.core, row.job_id)) return this.end(row, "blocked", "开工单已经变了，需要重新核对");
    const { candidate, start } = got, now = clock.now(), candidateId = randomUUID(), audit = auditOf(row);
    const repaired = audit || originalReview(attempt.repair_json) || request.reviewLine;
    const reason = businessHeld(this.core, row.job_id) ? "本轮已经结束，按暂停要求保留现场，推送、CI 和上线结果还要另行核对"
      : got.reason ?? authorMismatch(request, attempt.repair_json, receipt) ?? (repaired && !roundCommits(start, candidate).length ? "补做没有交回可核实的新提交，未复用旧版放行" : undefined);
    const saved = store.tx(() => {
      if (!this.update(row, reason ? "blocked" : audit ? "verifying" : "checking", reason ?? null)) return false;
      store.run("insert into delivery_candidates values (?,?,?,?,?,?)", candidateId, row.delivery_id, row.rev, row.attempt_id, JSON.stringify(candidate), now);
      store.run("update deliveries set candidate_id=? where delivery_id=?", candidateId, row.delivery_id);
      store.run("update delivery_attempts set candidate_id=? where attempt_id=?", candidateId, row.attempt_id);
      store.run("update delivery_evidence set candidate_id=? where attempt_id=? and candidate_id is null", candidateId, row.attempt_id);
      store.run("delete from delivery_claims where attempt_id=?", row.attempt_id);
      const job = { ref: `J${row.job_id}`, state: receipt.ok ? "done" : "failed", ok: receipt.ok, progress: "", result: receipt.said, failure: receipt.failure };
      const quiet = !!request.issue && candidate.outbound !== "changed" && this.core.each(pack => pack.changeEnded?.(job)).includes(true);
      this.mail(row, reason ?? reporting(request), { said: receipt.said, facts: factsText(candidate, start, request.target.cwd), quiet: quiet || !!audit && !reason });
      return true;
    });
    if (saved) { this.core.changed(); this.core.loop.kick(); }
  }

  private async verify(row: ChangeRow): Promise<void> {
    const input = requestOf(row), view = this.forJob(row.job_id), receipt = this.attempt(row)?.receipt_json;
    if (!view?.candidate || !view.before || !view.verdict || !receipt) return this.finalize(row, "blocked", "找不到本次验收要对应的版本");
    const { candidate, before, verdict } = view, { core } = this;
    if (!this.currentIssue(row, input)) return this.finalize(row, "blocked", "开工单已经变了，需要重新核对");
    const state = advanceReview(core, row, candidate, before, verdict, receipt, this.attempt(row)?.repair_json,
      (phase, result) => this.update(row, phase) && !!this.judged(row, result));
    if (state === "wait") return;
    if (state !== "verified") return this.finalize(row, "blocked", state);
    if (direct(input) || input.dispatch === "hold") {
      const result = await checkDispatch(this.transport, input, before, candidate, verdict);
      if (!core.dead && this.currentIssue(row, input)) this.finalize(row, result.phase, result.text, verdict);
      return;
    }
    const started = this.first(row)?.profile_json, next = await this.looks.after(row, input, candidate, started ? (JSON.parse(started) as Preflight).remoteBefore : null);
    if (core.dead || !this.currentIssue(row, input)) return;
    const last: Verdict = { ...verdict, ...(next.only ? { only: next.only } : {}) };
    this.finalize(row, next.phase, checkedText(candidate, unverified(view.requirements, last), last.items.some(one => one.verdict === "pass"), next.then), last);
  }

  decideReview(input: unknown, turn: Turn) {
    const d = readDecision(this.core, input, turn), row = this.row(d.deliveryId), { core } = this;
    if (!row || !this.currentIssue(row, requestOf(row))) throw new Refused("这版已经变了，请重新核对");
    return core.store.tx(() => {
      const next = reviewedVerdict(core, row, d, turn), { action, reason } = next.reviewDecision!;
      if (next.audit && (action === "accept" || action === "hold")) return auditDecision(core, row, next);
      if (action === "hold") {
        this.finalize(row, "blocked", reason, next);
        return "已保留改动和评审意见，暂不继续";
      }
      if (action === "repair") {
        if (direct(requestOf(row))) throw new Refused("已交代过对外交付，请核实实际结果，不能自动再发一次");
        return this.repair(row, reason, next, d.reviewId);
      }
      if (!this.update(row, action === "recheck" ? "reviewing" : "verifying") || !this.judged(row, next))
        throw new Refused("这版已经变了，请重新核对");
      core.changed();
      return action === "recheck" ? "已交给原评审会话补验" : "已记下采纳依据，继续核实交付";
    });
  }

  private repair(row: ChangeRow, reason: string, verdict: Reviewed, reviewId?: string): string {
    const result = this.core.store.tx(() => reserveRepair(this.core, row, reason, verdict, reviewId));
    if (result.stop) { this.finalize(row, "blocked", result.stop, verdict); return result.stop; }
    queueMicrotask(() => { if (!this.core.dead) this.kick(this.row(row.delivery_id)!); });
    this.core.changed();
    return "交回原来的 AI 接着补了，补完另外来信，再验一遍";
  }

  private finalize(row: ChangeRow, phase: "blocked" | "ready" | "delivered" | "manual", text: string, verdict?: Verdict): void {
    const { core } = this;
    if (!core.store.tx(() => {
      if (!this.update(row, phase, text)) return false;
      if (phase === "blocked") core.store.run("update jobs set state='failed', result=? || char(10) || coalesce(result, '') where id=? and state='done'", text, row.job_id);
      if (verdict) this.judged(row, verdict);
      if (phase === "delivered") core.requester.accept(row.job_id);
      if (phase === "blocked" && verdict) core.issueReports.diagnosis(row, verdict);
      const input = requestOf(row);
      core.inbox.put({ who: "result", name: `活 J${row.job_id}`, channel: "code", body: text, todo: input.from.todo,
        key: `change-result:${row.attempt_id}`, followsUp: input.from.byOwner });
      return true;
    })) return;
    core.changed();
    core.loop.kick();
  }

  private mail(row: ChangeRow, text: string, { said, facts, quiet = false }: { said?: string; facts?: string; quiet?: boolean } = {}): void {
    const { core } = this, { store, clock } = core, view = this.forJob(row.job_id), checking = view?.phase === "checking";
    store.run("update jobs set state=?,result=?,ended_at=? where id=? and state='running'", view?.phase === "failed" || view?.phase === "blocked" ? "failed" : "done",
      [[checking ? "" : text, said].filter(Boolean).join("\n"), facts].filter(Boolean).join("\n\n"), clock.now(), row.job_id);
    if (quiet) return; // 看板已经退回去排队，到点接着做，不用谁来处理
    const { from } = requestOf(row);
    const checks = checking ? JSON.stringify({
      reviewHint: view.candidate?.commits?.length && reviewNeeded(requestOf(row).task, view.candidate.paths) ? "有值得复查的改动，请主脑判断是否需要独立评审" : undefined,
      basis: basisText(requestOf(row)), previous: priorCases(core, row), deliveryId: row.delivery_id, rev: row.rev, candidateId: view.candidateId, attemptId: row.attempt_id, requirements: view.requirements, evidence: evidenceOf(view.evidence),
    }) : undefined;
    core.inbox.put({ who: "result", name: `活 J${row.job_id}`, channel: "code", key: `change:${row.attempt_id}`, todo: from.todo, followsUp: from.byOwner, ...letterOf(text, said, facts, checks) });
  }

  private end(row: ChangeRow, phase: "blocked" | "failed", reason: string): void {
    const { core } = this;
    if (!core.store.tx(() => {
      if (!this.update(row, phase, reason)) return false;
      core.store.run("delete from delivery_claims where attempt_id=?", row.attempt_id);
      this.mail(row, reason);
      return true;
    })) return;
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
      return { confirmed, text: confirmed ? `J${id} 已确认停下，原目录保留。${this.row(row.delivery_id)?.reason ?? ""}` : `J${id} 尚未确认停下，连到原机再查` };
    }
    this.core.store.run("update delivery_attempts set stop_requested=1 where attempt_id=?", row.attempt_id);
    if (row.phase === "unknown") {
      const found = this.core.jobs.active(id) ? await this.core.jobs.stopRegistered(id)
        : { confirmed: true, text: `J${id} 停了，项目让出来了。玄武重启过，看不到原来的进程，再派之前先看一眼那个目录还有没有在改` };
      if (found.confirmed && !this.core.dead) this.core.store.tx(() => { if (this.update(row, "stopped")) this.release(row); });
      return found;
    }
    const asking = this.core.store.tx(() => this.update(row, "stopped") ? this.row(row.delivery_id) : undefined);
    if (!asking) return { confirmed: false, text: `J${id} 状态变了，请重新核对` };
    if (row.phase === "ready" && this.core.effects) return this.core.effects.stopDelivery(row.delivery_id, id);
    const child = row.phase === "reviewing" ? (JSON.parse(row.outcome_json ?? "{}") as Verdict).reviewId : undefined;
    const result = row.phase === "editing" ? await this.core.jobs.stopRegistered(id)
      : child ? await this.stopReview(child) : { confirmed: true, text: `J${id} 已停` };
    if (!this.core.dead) this.core.store.tx(() => {
      if (result.confirmed) this.release(row); else this.update(asking, "unknown", result.text);
    });
    return result;
  }
}
