import { Type } from "typebox";
import type { AppTakeover } from "../../app/appSubjectsContract.ts";
import type { Core } from "../core.ts";
import type { Cause } from "../gateRows.ts";
import type { Action } from "../package.ts";
import type { ChangeFacts, ChangeTransport, OriginalSessionGuard } from "../packages/delivery/changeTypes.ts";
import type { ReviewInput, ReviewTarget } from "../packages/delivery/reviewTypes.ts";
import { subjectVersion } from "../subjects.ts";
import { parseRef, Refused, type Turn } from "../turn.ts";
import { todoVersion } from "./todos.ts";

export interface SessionActivity extends ReviewTarget {
  agent: string; id: string; promptAt: number; stopAt: number; busy?: boolean; pending: boolean; lastOwner?: string; version?: string;
  createdFiles?: CreatedFileEvidence[];
}
export interface CreatedFileEvidence { root: string; path: string; head: string; digest: string; at: number; base?: string }
type Repository = NonNullable<ReviewInput["expected"]>;
type Takeover = {
  v: 1; kind: "takeover"; key: string; binding: string; target: ReviewTarget; repository: Repository; instruction: string;
  actionId?: number; stage: "proposed" | "waiting" | "editing"; openedPromptAt?: number; checkpoint?: string; job?: number;
  deliveryId?: string; approvedDevice?: string;
};
type Row = { id: number; rev: number; version: number; session_task: string; next_at: number | null; known: string; state: string };
type Proof = { session: OriginalSessionGuard; fingerprint: string; owns?: string[] };

const project = ({ root, gitDir, commonDir, branch, objectFormat }: Repository): Repository => ({ root, gitDir, commonDir, branch, objectFormat });
const versionOf = (row: Row) => todoVersion(row.id, row.rev, row.version);
const taskOf = (row: Row) => JSON.parse(row.session_task) as Takeover;
const bindingOf = (seen: SessionActivity) => subjectVersion([seen.nodeId, seen.agent, seen.id]);
export const checkpointOf = (seen: Pick<SessionActivity, "cwd" | "promptAt" | "stopAt" | "lastOwner">) =>
  subjectVersion([seen.cwd, seen.promptAt, seen.stopAt, seen.lastOwner]);
const ready = (seen: SessionActivity) => !seen.pending && seen.busy === false && seen.promptAt > 0 && seen.stopAt >= seen.promptAt && !!seen.lastOwner;
const localOnly = /(?:\bgit\s+(?:push|commit)\b|\b(?:gh|glab)\s+(?:pr|mr)\s+(?:create|merge)\b|(?:推送|部署|上线|发布|提交)(?:到|给)|推上去)/i;

export class Takeovers {
  private readonly pending = new Set<number>();
  private readonly shutdown = new AbortController();
  constructor(private readonly core: Core, private readonly transport: ChangeTransport) {}

  private async activity(key: string) {
    return await this.core.packages.find(one => one.takeoverSession)?.takeoverSession?.(key);
  }
  async prepare(input: AppTakeover) {
    const instruction = input.instruction.trim();
    if (!instruction || localOnly.test(instruction.replace(/(?:不|不要|别)(?:推送|部署|上线|发布|发版|提交)/g, ""))) throw new Refused("请写清这次只在本机改什么");
    const found = await this.core.delivery?.selection(input.subjectKey, this.shutdown.signal);
    const seen = await this.activity(input.subjectKey);
    if (!found || !seen || found.target.nodeId !== seen.nodeId || found.target.cwd !== seen.cwd ||
      input.version !== seen.version && input.version !== subjectVersion([input.subjectKey, found.target, found.identity])) throw new Refused("没能确认你原来的会话和仓库");
    if (!this.core.changes?.canTakeover(seen.nodeId)) throw new Refused("这台电脑还不能安全接手修改");
    return { v: 1, kind: "takeover", key: input.subjectKey, binding: bindingOf(seen),
      target: found.target, repository: found.identity, instruction, openedPromptAt: seen.promptAt, stage: "proposed" } satisfies Takeover;
  }

  register(task: Takeover, channel: string) {
    const { store, clock, gate, journal } = this.core;
    const previous = store.get<Row>("select * from todos where state='open' and takeover_key=?", task.binding);
    if (previous) {
      const existing = taskOf(previous);
      if (task.instruction !== existing.instruction || !existing.actionId) throw new Refused("这段会话已有一件在接手，请先确认那件怎么处理");
      return { todoId: previous.id, rev: previous.rev, actionRef: `A${existing.actionId}` };
    }
    const now = clock.now();
    const todo = this.core.todos.addSessionTask("接手修改", task.instruction, task, null, null, task.binding);
    const turn: Turn = { id: journal.newTurn("主人要求接手修改"), name: "主人", from: "owner",
      startedAt: now, hand: channel, channel, todo: todo.id, mails: [], did: [], tools: 0, followsUp: false };
    const id = gate.requestLinked("takeover_edit", { todoId: todo.id, rev: todo.rev }, turn, actionId => {
      this.core.todos.updateSessionTask(todo.id, todo.version, { session_task: JSON.stringify({ ...task, actionId }), known: "正在等你确认接手" });
    });
    return { todoId: todo.id, rev: todo.rev, actionRef: `A${id}` };
  }

  action(): Action {
    return {
      name: "takeover_edit", level: "change", description: "接手这次修改", params: Type.Object({ todoId: Type.Integer(), rev: Type.Integer() }),
      offered: () => false, deviceApproval: true, confirmEach: true, about: ({ todoId }) => String(todoId),
      preview: ({ todoId }) => {
        const row = this.row(todoId), task = row && taskOf(row);
        return task ? `接手这次修改 T${todoId}\n${task.instruction}\n等原会话停稳后另开会话，改动留在本机` : "确认接手修改";
      },
      run: async ({ todoId, rev }, act) => {
        const id = parseRef(act)?.id, grant = id ? this.core.gate.row(id) : undefined, row = this.row(todoId);
        const cause = grant ? JSON.parse(grant.cause) as Cause : undefined;
        const task = row && taskOf(row);
        if (!task || !row || row.rev !== rev || task.actionId !== id || !cause?.approvedDevice || !this.trusted(cause.approvedDevice)) {
          return { ok: false, text: "配对或接手事项已经变了" };
        }
        const ok = this.core.todos.updateSessionTask(row.id, versionOf(row), { known: "正在等你的原会话停下",
          session_task: JSON.stringify({ ...task, stage: "waiting", approvedDevice: cause.approvedDevice }), next_at: this.core.clock.now() + 1 });
        return { ok, text: ok ? "接手请求已确认，原会话停稳后再开始" : "接手事项已经变了" };
      },
    };
  }
  private trusted(id: string) { return this.core.options.takeoverDevice?.(id) ?? true; }
  private row(id: number) {
    return this.core.store.get<Row>("select * from todos where id=? and state='open' and takeover_key is not null", id);
  }
  private rows() { return this.core.store.all<Row>("select * from todos where state='open' and takeover_key is not null order by id"); }
  read(key: string) {
    const id = /^todo:([1-9]\d{0,15})$/.exec(key)?.[1];
    const row = id && this.core.store.get<Row>("select * from todos where id=? and takeover_key is not null", Number(id));
    if (!row) return undefined;
    const task = taskOf(row), job = task.deliveryId ? this.core.changes?.currentJob(task.deliveryId) : task.job;
    return { state: row.state, stage: task.stage, instruction: task.instruction, sessionKey: task.key, known: row.known,
      nextAt: row.state === "open" ? row.next_at : null, job: job ? `J${job}` : undefined,
      action: task.actionId ? `A${task.actionId}` : undefined };
  }
  private current(row: Row) {
    if (this.core.dead) return undefined;
    const found = this.row(row.id);
    return found && found.rev === row.rev && found.version === row.version ? found : undefined;
  }
  private defer(row: Row, known: string, wait = 30_000) {
    this.core.todos.updateSessionTask(row.id, versionOf(row), { next_at: this.core.clock.now() + wait, known });
  }
  private finish(row: Row, known: string, state: "done" | "stopped" = "stopped") {
    this.core.todos.updateSessionTask(row.id, versionOf(row), { state, known, next_at: null, next_text: null, next_kind: null });
  }
  isActive(todoId: number, actionId: number) {
    const row = this.row(todoId), task = row && taskOf(row);
    return task?.stage === "editing" && task.actionId === actionId && !!task.approvedDevice && this.trusted(task.approvedDevice);
  }

  async mayLaunch(todoId: number, actionId: number, checkpoint: string) {
    const row = this.row(todoId), task = row && taskOf(row);
    if (!task || !this.isActive(todoId, actionId) || task.checkpoint !== checkpoint) return false;
    const seen = await this.activity(task.key);
    return !this.core.dead && this.isActive(todoId, actionId) && !!seen && ready(seen) &&
      bindingOf(seen) === task.binding && checkpointOf(seen) === checkpoint;
  }

  tick() {
    for (const row of this.rows()) {
      if (this.pending.has(row.id)) continue;
      const task = taskOf(row), now = this.core.clock.now();
      if (task.stage === "proposed") {
        const grant = task.actionId && this.core.gate.row(task.actionId);
        if (grant && ["late", "failed", "void", "unclear"].includes(grant.state)) this.finish(row, "接手批准已失效，没开始");
        continue;
      }
      if (row.next_at === null || row.next_at > now) continue;
      this.pending.add(row.id);
      const work = task.stage === "waiting" ? this.wait(row, task) : this.monitor(row, task);
      void work.catch(() => {
        if (this.current(row)) this.defer(row, "这次没能核实原会话，先保留现场");
      }).finally(() => {
        this.pending.delete(row.id);
        if (!this.core.dead) this.core.changed();
      });
    }
  }
  nextAt() {
    const due = this.rows().flatMap(row => row.next_at !== null && !this.pending.has(row.id) ? [row.next_at] : []);
    return due.length ? Math.min(...due) : undefined;
  }
  close() { this.shutdown.abort(); }

  private async wait(row: Row, task: Takeover) {
    const act = task.actionId ? this.core.gate.row(task.actionId) : undefined;
    if (!act || act.state !== "done" || !task.approvedDevice || !this.trusted(task.approvedDevice)) {
      if (act?.state === "started") this.defer(row, "接手批准正在登记", 1000);
      else this.finish(row, "接手批准已失效，没开始");
      return;
    }
    if (act.latest_at !== null && act.latest_at <= this.core.clock.now()) return this.finish(row, "等到批准过期，没开始");
    const seen = await this.activity(task.key);
    if (!this.current(row)) return;
    if (!seen || bindingOf(seen) !== task.binding || seen.cwd !== task.target.cwd) return this.defer(row, "暂时看不到原会话，一会儿再查");
    if (task.openedPromptAt !== undefined && task.openedPromptAt !== seen.promptAt) return this.finish(row, "主人已给原会话新的交代，这次接手还没开始");
    if (!ready(seen)) return this.defer(row, seen.busy || seen.pending ? "正在等你的原会话停下" : "还没确认最后一句交代和停下的状态");
    const checkpoint = checkpointOf(seen);
    const got = await this.transport.inspectTarget({ v: 1, probeId: crypto.randomUUID(), nodeId: task.target.nodeId, cwd: task.target.cwd, block: [],
      kind: "local", includeDirty: true }, this.shutdown.signal);
    if (!this.current(row)) return;
    if (!got.ok || got.kind !== "local" || !got.facts.head || !got.facts.dirty || typeof got.facts.hasRemote !== "boolean"
      || subjectVersion(project(got.facts)) !== subjectVersion(task.repository)) return this.finish(row, "仓库或分支已经变了，先保留现场");
    const writes = seen.createdFiles ?? [];
    const owns = got.facts.dirty.filter(file => file.kind === "file" && !!file.digest && !/[\x00-\x1f\x7f]/.test(file.path) &&
      writes.some(proof => proof.root === got.facts.root && proof.head === got.facts.head && proof.at >= seen.promptAt && proof.at <= seen.stopAt &&
        proof.path === file.path && proof.digest === file.digest && (proof.base === undefined ? file.index === "?" && file.worktree === "?" :
          file.index === "." && file.worktree === "M" && file.indexOid === proof.base && file.indexMode === file.mode))).map(file => file.path);
    if (got.facts.dirty.length && !owns.length) return this.finish(row, "工作区或暂存区有改动，归属还没核实。现有改动都保留");
    const proof: Proof = { session: { id: seen.id, agent: seen.agent, checkpoint },
      ...(owns.length ? { owns } : {}),
      fingerprint: changeSnapshot({ ...got.facts, dirty: got.facts.dirty, hasRemote: got.facts.hasRemote }) };
    const again = await this.activity(task.key);
    if (!this.current(row)) return;
    if (!again || bindingOf(again) !== task.binding || !ready(again) || checkpointOf(again) !== checkpoint) return this.defer(row, "你刚动过原会话，继续等它停下");
    const changes = this.core.changes;
    if (!changes || !this.trusted(task.approvedDevice)) return this.finish(row, "接手入口已经失效，没开始");
    this.core.store.tx(() => {
      if (!this.current(row)) return;
      const job = changes.openTakeover(task.instruction, task.target, act.id, row.id, row.rev, proof);
      this.core.todos.updateSessionTask(row.id, versionOf(row), {
        session_task: JSON.stringify({ ...task, stage: "editing", checkpoint, job, deliveryId: changes.forJob(job)?.deliveryId }),
        next_kind: "do_now", next_text: "在新会话里修改并核对",
        next_at: this.core.clock.now() + 3000, known: owns.length ? "我接了，只改已核实归属的文件，其他改动保留" : "我接了，先在新会话里改，改动留在本机",
      });
      this.core.record("system", "我接了，先在新会话里改。改动留在本机。", "接手");
    });
  }

  private async monitor(row: Row, task: Takeover) {
    const job = task.deliveryId ? this.core.changes?.currentJob(task.deliveryId) : task.job;
    if (!job) return this.finish(row, "找不到当时的编辑器，先保留现场");
    const view = this.core.changes?.forJob(job);
    if (view && ["blocked", "failed", "delivered", "stopped", "manual"].includes(view.phase)) {
      return this.finish(row, view.reason ?? "这次修改已交回", view.phase === "delivered" ? "done" : "stopped");
    }
    const seen = await this.activity(task.key);
    if (!this.current(row)) return;
    if (view && view.phase !== "unknown" && task.actionId && this.isActive(row.id, task.actionId)
      && seen && ready(seen) && bindingOf(seen) === task.binding && checkpointOf(seen) === task.checkpoint) {
      return this.defer(row, row.known, 3000);
    }
    const note = seen ? "主人回到了原会话，接手已收回" : "暂时核实不了原会话，接手已收回";
    this.finish(row, note);
    const stopped = await this.core.jobs.stopResult(job);
    if (!this.core.dead) this.core.record("system", `${note}。${stopped.text}。现场保留。`, "接手");
  }
}

export function changeSnapshot(facts: ChangeFacts) {
  return subjectVersion([project(facts), facts.head, facts.dirty, facts.hasRemote]);
}
