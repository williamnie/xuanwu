import { randomUUID } from "node:crypto";
import type { Core } from "../../core.ts";
import { Refused } from "../../turn.ts";
import type { CandidateFacts, InspectResult } from "../node/deliveryWire.ts";
import type { ReviewInput, ReviewLink, ReviewReceipt, ReviewReport, ReviewTask, ReviewTransport } from "./reviewTypes.ts";
import { createDeliveryStore } from "./store.ts";

type Phase = "preparing" | "dispatching" | "running" | "unknown" | "stopping" | "stopped" | "failed" | "done";
interface DeliveryRow {
  delivery_id: string; source_key: string; request_json: string; rev: number; version: number; phase: Phase;
  attempt_id: string; candidate_id: string | null; job_id: number; created_at: number; updated_at: number;
  outcome_json: string | null; reason: string | null;
}
const knownReason = {
  offline: "那台电脑没连着", unsupported: "这台电脑暂时不能只读核对这个仓库", denied: "这个位置或文件不让看",
  notGit: "这里没有 Git 仓库", ambiguous: "短提交号对得上不止一个，请选完整提交号", missingObject: "缺少这版的提交、文件或对象",
  changed: "取证时仓库变了", tooLarge: "要看的材料太多，请缩小文件范围", timeout: "这次没等到取证回话", unknown: "这次没能核实版本",
};
const verified = (got: InspectResult): CandidateFacts => {
  if (!got.ok) throw new Refused(knownReason[got.reason]);
  if (got.kind !== "candidate") throw new Refused("没有拿到指定提交的材料");
  return got.facts;
};
const sameRepo = (one: CandidateFacts, other: CandidateFacts) =>
  one.root === other.root && one.gitDir === other.gitDir && one.commonDir === other.commonDir && one.objectFormat === other.objectFormat;
const terminal = (phase: Phase) => phase === "done" || phase === "failed" || phase === "stopped";
const requestOf = (row: DeliveryRow): ReviewInput => JSON.parse(row.request_json) as ReviewInput;
const linkOf = (row: DeliveryRow, nodeId: string): ReviewLink => ({
  deliveryId: row.delivery_id, rev: row.rev, attemptId: row.attempt_id, nodeId, jobRef: `J${row.job_id}`,
});
const receiptFor = (receipt: ReviewReceipt, link: ReviewLink) =>
  receipt.link.deliveryId === link.deliveryId && receipt.link.rev === link.rev && receipt.link.attemptId === link.attemptId
  && receipt.link.nodeId === link.nodeId && receipt.link.jobRef === link.jobRef;
const oidInput = (text: unknown): text is string => typeof text === "string" && /^[0-9a-fA-F]{4,64}$/.test(text);

export class Reviews {
  private readonly pending = new Set<string>();
  private readonly abort = new AbortController();
  constructor(private readonly core: Core, private readonly transport: ReviewTransport) {
    createDeliveryStore(core.store);
  }

  openReview(input: ReviewInput): { deliveryId: string; rev: number } {
    const { source, sourceKey, subjectKey, todoId, todoRev, target, expected, oid, base, paths, requirements, requestedAgent, deep, localReviewer } = input;
    if (!(source === "chat" || source === "session" || source === "change" || source === "followup") || typeof sourceKey !== "string" || !sourceKey || sourceKey.length > 300
      || source === "followup" && (!Number.isSafeInteger(todoId) || !Number.isSafeInteger(todoRev) || todoId! < 1 || todoRev! < 1)
      || !target || typeof target.cwd !== "string" || !target.cwd || target.cwd.length > 2048
      || !/^[\w-]{1,100}$/.test(target.nodeId) || !oidInput(oid) || base !== undefined && !oidInput(base)
      || !Array.isArray(paths) || paths.length > 32 || paths.some(path => typeof path !== "string" || !path || path.length > 2048)
      || !Array.isArray(requirements) || !requirements.length || requirements.length > 12
      || requirements.some(rule => typeof rule !== "string" || !rule.trim() || rule.length > 1000)
      || requestedAgent !== undefined && (typeof requestedAgent !== "string" || requestedAgent.length > 80)) {
      throw new Refused("请给出一个确切提交和要核对的要求");
    }
    if (deep && (source !== "change" || !expected || requestedAgent !== "codex" || paths.length || !deep.goal.trim()))
      throw new Refused("深度复查需要原任务、仓库和独立的 Codex");
    if (localReviewer && (!deep || deep.previous || target.nodeId !== "local")) throw new Refused("只允许在本机接回主人指定的旧评审");
    const { core } = this;
    const request = JSON.stringify({
      source, sourceKey, subjectKey, todoId, todoRev, target: { nodeId: target.nodeId, cwd: target.cwd, authorAgent: target.authorAgent }, expected,
      oid: oid.toLowerCase(), base: base?.toLowerCase(), paths, requirements, requestedAgent, deep, localReviewer,
    });
    const key = `${source}:${sourceKey}`;
    const row = core.store.tx(() => {
      const before = core.store.get<DeliveryRow>("select * from deliveries where source_key=?", key);
      if (before) {
        if (before.request_json !== request) throw new Refused("这次请求的编号已经用过，要求或版本对不上");
        return before;
      }
      const deliveryId = randomUUID(), attempt = randomUUID(), now = core.clock.now();
      const job = core.jobs.reserve("code_look", "指定版本独立评审", { byOwner: true, todo: todoId });
      core.store.run("insert into deliveries (delivery_id,source_key,request_json,rev,version,phase,attempt_id,job_id,created_at,updated_at) values (?,?,?,1,1,'preparing',?,?,?,?)", deliveryId, key, request, attempt, job, now, now);
      core.store.run("insert into delivery_attempts (attempt_id,delivery_id,rev,node_id,job_ref,state,created_at,updated_at) values (?,?,1,?,?,'preparing',?,?)", attempt, deliveryId, target.nodeId, `J${job}`, now, now);
      return this.row(deliveryId)!;
    });
    queueMicrotask(() => { if (!core.dead) { this.kick(row); core.changed(); } });
    return { deliveryId: row.delivery_id, rev: row.rev };
  }

  get(id: string) {
    const row = this.row(id);
    return row && this.view(row);
  }

  list() {
    return this.core.store.all<DeliveryRow>(`select * from deliveries where kind='review' and source_key not like 'change:%'
      and (phase not in ('done','failed','stopped') or delivery_id in
        (select delivery_id from deliveries where kind='review' and source_key not like 'change:%' order by updated_at desc, delivery_id limit 100))
      order by updated_at desc, delivery_id`).map(row => this.view(row));
  }

  private view(row: DeliveryRow) {
    const input = requestOf(row);
    const candidate = row.candidate_id && this.core.store.get<{ snapshot_json: string }>("select snapshot_json from delivery_candidates where candidate_id=?", row.candidate_id);
    const origin = candidate ? JSON.parse(candidate.snapshot_json) as { oid: string; base?: string; scope?: string[] } : undefined;
    return {
      deliveryId: row.delivery_id, rev: row.rev, version: row.version, phase: row.phase, oid: origin?.oid ?? input.oid,
      attemptId: row.attempt_id, series: input.deep?.series, source: input.source, sourceKey: input.sourceKey, subjectKey: input.subjectKey, nodeId: input.target.nodeId, jobRef: `J${row.job_id}`,
      base: origin?.base ?? input.base, paths: origin?.scope ?? input.paths, requirements: input.requirements, updatedAt: row.updated_at,
      todoId: input.todoId, result: row.outcome_json ? JSON.parse(row.outcome_json) as ReviewReport : undefined, reason: row.reason ?? undefined,
    };
  }

  owns(job: number): boolean { return !!this.core.store.get("select 1 from deliveries where job_id=? and kind='review'", job); }
  stoppable(todo?: number): number[] {
    return this.core.store.all<{ job_id: number }>(
      "select job_id from deliveries where kind='review' and source_key not like 'change:%' and phase not in ('done','failed','stopped')" +
        (todo === undefined ? "" : " and json_extract(request_json,'$.todoId')=?"),
      ...(todo === undefined ? [] : [todo]),
    ).map(row => row.job_id);
  }
  async selection(subjectKey: string, signal?: AbortSignal) {
    const target = await this.core.packages.find(one => one.reviewTarget)?.reviewTarget?.(subjectKey);
    if (!target) return undefined;
    const got = await this.transport.inspectTarget({
      v: 1, probeId: randomUUID(), nodeId: target.nodeId, cwd: target.cwd, block: [], kind: "local",
    }, signal);
    if (!got.ok) throw new Refused(knownReason[got.reason]);
    if (got.kind !== "local") throw new Refused("没有拿到这次选版的列表");
    const { recent, head: _, ...identity } = got.facts;
    return { target, identity, recent };
  }
  tick(): void {
    for (const row of this.core.store.all<DeliveryRow>("select * from deliveries where kind='review' and phase not in ('done','failed','stopped') order by updated_at limit 50")) this.kick(row);
  }
  close(): void { this.abort.abort(); }

  async stopJob(job: number): Promise<{ confirmed: boolean; text: string }> {
    const row = this.core.store.get<DeliveryRow>("select * from deliveries where job_id=?", job);
    if (!row || terminal(row.phase)) return { confirmed: true, text: `J${job} 已结束` };
    if (row.phase === "preparing") {
      this.finish(row, { link: linkOf(row, requestOf(row).target.nodeId), state: "stopped" });
      return { confirmed: true, text: `J${job} 已停` };
    }
    const stopping = row.phase === "stopping" ? row : this.advance(row, "stopping");
    if (stopping) await this.pollStop(stopping);
    const confirmed = !this.core.dead && this.row(row.delivery_id)?.phase === "stopped";
    return { confirmed, text: confirmed ? `J${job} 已停` : `J${job} 已要求停，尚未确认` };
  }

  private row(id: string) { return this.core.store.get<DeliveryRow>("select * from deliveries where delivery_id=? and kind='review'", id); }

  private advance(row: DeliveryRow, phase: Phase): DeliveryRow | undefined {
    const { store, clock } = this.core, now = clock.now();
    return store.tx(() => {
      if (!store.run("update deliveries set phase=?, version=version+1, updated_at=? where delivery_id=? and rev=? and version=? and attempt_id=?",
        phase, now, row.delivery_id, row.rev, row.version, row.attempt_id)) return undefined;
      store.run("update delivery_attempts set state=?, updated_at=? where attempt_id=?", phase, now, row.attempt_id);
      return this.row(row.delivery_id);
    });
  }

  private kick(row: DeliveryRow): void {
    const id = row.delivery_id;
    if (this.core.dead || terminal(row.phase) || this.pending.has(id)) return;
    this.pending.add(id);
    void (row.phase === "preparing" ? this.prepare(row) : row.phase === "stopping" ? this.pollStop(row) : this.poll(row))
      .catch(() => {
        // 执行状态不明时保留原尝试，让下次只查原回执。
        if (this.core.dead) return;
        const current = this.row(id);
        if (current?.phase === "preparing") this.finish(current, { link: linkOf(current, requestOf(current).target.nodeId), state: "failed", reason: "没能准备好评审材料" });
        else if (current?.phase === "dispatching") this.advance(current, "unknown");
      }).finally(() => this.pending.delete(id));
  }

  private async prepare(row: DeliveryRow): Promise<void> {
    const input = requestOf(row), { target, paths, oid, base } = input;
    const link = linkOf(row, target.nodeId);
    if (input.deep) {
      // 由代码所在节点在启动前核对 Git 身份和两次提交。Hub 不再读取、序列化文件正文。
      const { root, gitDir, commonDir, objectFormat } = input.expected!;
      const dispatched = this.advance(row, "dispatching");
      if (!dispatched) return;
      this.apply(dispatched, link, await this.transport.startReview({
        link, candidateId: input.sourceKey, cwd: target.cwd, repository: { root, gitDir, commonDir, objectFormat },
        oid, base, scope: [], files: [], before: [], requirements: input.requirements,
        authorAgent: target.authorAgent, requestedAgent: "codex", deep: input.deep, localReviewer: input.localReviewer,
      }));
      return;
    }
    const factsAsk = { v: 1, deliveryId: link.deliveryId, attemptId: link.attemptId, rev: link.rev, nodeId: link.nodeId, cwd: target.cwd, block: [], kind: "candidate", allowMissing: true };
    let current: CandidateFacts, previous: CandidateFacts | undefined;
    const signal = this.abort.signal;
    try {
      current = verified(await this.transport.inspectTarget({ ...factsAsk, oid, ...(paths.length ? { paths } : {}), ...(base ? { base } : {}) }, signal));
      const expected = input.expected;
      // 改完的活按提交号看，主人这会儿打开的是哪个分支都一样。
      if (expected && (current.root !== expected.root || current.gitDir !== expected.gitDir || current.commonDir !== expected.commonDir
          || current.objectFormat !== expected.objectFormat || input.source !== "change" && current.branch !== expected.branch)) throw new Refused("会话的仓库或分支已经变了，请重新选版");
      const baseline = current.base ?? (current.parents.length === 1 ? current.parents[0] : undefined);
      if (!baseline && current.parents.length > 1) throw new Refused("这次合并有多个父提交，请指定比较基线");
      if (baseline) {
        previous = verified(await this.transport.inspectTarget({ ...factsAsk, oid: baseline, paths: current.scope }, signal));
        if (!sameRepo(current, previous) || previous.oid !== baseline) throw new Refused("比较基线不在同一仓库或已经变化");
      }
      if (current.missingPaths.some(path => !previous?.files.some(file => file.path === path))) throw new Refused("有文件在目标和基线两版都没有找到");
    } catch (error) {
      if (!this.core.dead) this.finish(row, { link, state: "failed", reason: error instanceof Refused ? error.message : "没能读到指定版本" });
      return;
    }
    if (this.core.dead) return;
    const { store, clock } = this.core, candidateId = randomUUID(), now = clock.now();
    const { files, ...identity } = current;
    const snapshot = JSON.stringify({
      ...identity, base: previous?.oid,
      files: files.map(({ path, mode, blob }) => ({ path, mode, blob })),
      before: previous?.files.map(({ path, mode, blob }) => ({ path, mode, blob })) ?? [],
    });
    const dispatched = store.tx(() => {
      if (!store.run("update deliveries set phase='dispatching', candidate_id=?, version=version+1, updated_at=? where delivery_id=? and rev=? and version=? and attempt_id=? and phase='preparing'",
        candidateId, now, row.delivery_id, row.rev, row.version, row.attempt_id)) return undefined;
      store.run("update delivery_attempts set state='dispatching', candidate_id=?, updated_at=? where attempt_id=?", candidateId, now, row.attempt_id);
      store.run("insert into delivery_candidates values (?,?,?,?,?,?)", candidateId, row.delivery_id, row.rev, row.attempt_id, snapshot, now);
      return this.row(row.delivery_id);
    });
    if (!dispatched) return;
    const { root, gitDir, commonDir, objectFormat } = current;
    const task: ReviewTask = { link, candidateId, cwd: target.cwd, repository: { root, gitDir, commonDir, objectFormat },
      oid: current.oid, base: previous?.oid, scope: current.scope, files, before: previous?.files ?? [],
      requirements: input.requirements, authorAgent: target.authorAgent, requestedAgent: input.requestedAgent };
    this.apply(dispatched, link, await this.transport.startReview(task));
  }

  private async poll(row: DeliveryRow): Promise<void> {
    const link = linkOf(row, requestOf(row).target.nodeId);
    this.apply(row, link, await this.transport.reviewStatus(link));
  }
  private async pollStop(row: DeliveryRow): Promise<void> {
    const link = linkOf(row, requestOf(row).target.nodeId);
    const receipt = await this.transport.stopReview(link).catch(() => undefined);
    if (!this.core.dead && receipt && receiptFor(receipt, link) && (receipt.state === "stopped" || receipt.state === "done" || receipt.state === "failed")) {
      this.finish(row, { link, state: "stopped" });
    }
  }

  private apply(row: DeliveryRow, link: ReviewLink, receipt: ReviewReceipt): void {
    if (this.core.dead || !receiptFor(receipt, link)) return;
    if (receipt.state === "running" || receipt.state === "unknown") {
      if (row.phase !== receipt.state && this.advance(row, receipt.state)) this.core.changed();
    } else this.finish(row, receipt);
  }

  private finish(row: DeliveryRow, receipt: ReviewReceipt): void {
    if (!terminal(receipt.state as Phase) || terminal(row.phase)) return;
    const { core } = this, { store, clock } = core, now = clock.now();
    const result = receipt.state === "done" ? JSON.stringify(receipt.result) : null;
    const reason = receipt.state === "failed" ? receipt.reason : null;
    const mailed = store.tx(() => {
      if (!store.run("update deliveries set phase=?, outcome_json=?, reason=?, version=version+1, updated_at=? where delivery_id=? and rev=? and version=? and attempt_id=?",
        receipt.state, result, reason, now, row.delivery_id, row.rev, row.version, row.attempt_id)) return false;
      store.run("update delivery_attempts set state=?, receipt_json=?, updated_at=? where attempt_id=?",
        receipt.state, JSON.stringify(receipt), now, row.attempt_id);
      store.run("update jobs set state=?, result=?, ended_at=? where id=? and state='running'",
        receipt.state, receipt.state === "done" ? receipt.result.text ?? result : reason ?? "", now, row.job_id);
      if (receipt.state === "stopped" || requestOf(row).source === "change") return false;
      const view = this.get(row.delivery_id)!;
      const body = receipt.state === "done"
        ? receipt.result.text ? `看完了 ${view.oid}。以下是评审意见，仅供核对：\n${receipt.result.text}`
          : `看完了 ${view.oid}。发现：${receipt.result.findings.map(one => `${one.path}:${one.line} ${one.text}`).join("；") || "没有"}。没验：${receipt.result.unchecked.join("；")}`
        : `没能独立评审 ${view.oid}：${reason}`;
      core.inbox.put({ who: "result", name: `活 J${row.job_id}`, channel: "code_look", body,
        key: `delivery:${row.delivery_id}:${row.rev}`, followsUp: true, note: "版本评审的回信，结论仅适用上面这版" });
      return true;
    });
    core.changed();
    if (mailed) core.loop.kick();
  }
}
