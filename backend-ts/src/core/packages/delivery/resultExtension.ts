import type { Core } from "../../core.ts";
import { subjectVersion } from "../../subjects.ts";
import { Refused } from "../../turn.ts";
import { askBeforeShip } from "./changeRequest.ts";
import { factsKey, viewFacts } from "./changeEvidence.ts";
import type { ChangeFacts, ChangeTarget, ChangeTransport } from "./changeTypes.ts";
import type { EffectKind, EffectPlan, EffectSource, ReleaseProfile } from "./effectTypes.ts";

type Prior = {
  delivery_id: string; rev: number; version: number; job_id: number; attempt_id: string; candidate_id: string;
  phase: "delivered" | "blocked"; reason: string | null; outcome_json: string; request_json: string; snapshot_json: string;
  baseline_json: string; profile_json: string; receipt_json: string;
};
type History = { source_json: string; local_reason: string | null };
type Candidate = ChangeFacts & { paths: string[]; mixed: string[] };
export interface ResultExtension {
  source: EffectSource;
  recheck(): Promise<void>;
  commit(): boolean;
}

/** 本地交付后再次要求推送。旧验收保留在原版，另存这次只读重核的依据。 */
export class ResultExtensions {
  constructor(private readonly core: Core, private readonly transport: ChangeTransport) {
    core.store.run(`create table if not exists delivery_extensions (
      delivery_id text not null, rev integer not null, parent_version text not null, local_reason text,
      parent_json text not null, source_json text not null, primary key(delivery_id,rev)
    )`);
  }

  current(id: string, rev: number, version: number): EffectSource | undefined {
    const row = this.core.store.get<History>("select source_json from delivery_extensions where delivery_id=? and rev=?", id, rev);
    if (!row) return undefined;
    const source = JSON.parse(row.source_json) as EffectSource;
    // 手动部署先推后上。重试推送通过后，第二步仍须另行批准。
    if (source.onlyEffect === "push" && source.limit === "deploy" && this.core.store.get(
      "select 1 from delivery_effects where delivery_id=? and rev=? and kind='push' and state='confirmed'", id, rev)) source.onlyEffect = "deploy";
    return { ...source, version: subjectVersion([id, rev, version]) };
  }

  offer(id: string, kind: EffectKind) {
    const row = this.core.store.get<Prior>(`
      select d.*, c.snapshot_json, first.baseline_json, first.profile_json, a.receipt_json
      from deliveries d join delivery_candidates c on c.candidate_id=d.candidate_id
      join delivery_attempts a on a.attempt_id=d.attempt_id
      join delivery_attempts first on first.rowid=(select min(rowid) from delivery_attempts where delivery_id=d.delivery_id and rev=d.rev)
      where d.delivery_id=? and d.kind='change' and d.phase in ('delivered','blocked') and c.rev=d.rev and a.rev=d.rev
    `, id);
    if (!row?.snapshot_json || !row.profile_json || !row.baseline_json || !row.receipt_json) return undefined;
    const input = JSON.parse(row.request_json) as { target: ChangeTarget; limit: string; original: string; askBeforeShip?: boolean; from: { todo?: number }; issue?: { id: number; rev: number }; act: string };
    if (input.issue && !this.core.packages.some(pack => pack.changeIssueCurrent?.({
      ...input.issue!, act: input.act, job: `J${row.job_id}`, deliveryId: id,
    }, true))) return;
    if (input.from.todo && this.core.store.get("select state from todos where id=?", input.from.todo)?.state === "stopped") return;
    const retry = row.phase === "blocked";
    if (retry) {
      // 只有已确认未开始的那一步能重新申请。未知、执行过或有复测前提的动作不跨版重试。
      if (!this.core.store.get(`select 1 from delivery_effects e where delivery_id=? and rev=? and candidate_id=? and kind=?
        and occurred='no' and state in ('void','notStarted') and not exists (select 1 from watch_releases where effect_id=e.effect_id)`,
        id, row.rev, row.candidate_id, kind)) return;
    } else if (input.limit !== "commit" || this.core.store.get(
      "select 1 from delivery_effects where delivery_id=? and rev=? and occurred='yes'", id, row.rev)) return;
    const candidate = JSON.parse(row.snapshot_json) as Candidate, baseline = JSON.parse(row.baseline_json) as ChangeFacts;
    const author = JSON.parse(row.receipt_json) as { agent?: string; thread?: string };
    const { profile } = JSON.parse(row.profile_json) as { profile: ReleaseProfile };
    if (!author.thread || !author.agent || !baseline.head || !candidate.head || baseline.head === candidate.head
      || candidate.dirty.length || candidate.mixed.length || !candidate.paths.length) return undefined;
    const { root, gitDir, commonDir, branch, objectFormat, head: oid } = candidate;
    const revision = row.rev + 1, version = subjectVersion([id, row.rev, row.version]);
    const source: EffectSource = {
      deliveryId: id, version: subjectVersion([id, revision, row.version + 1]), rev: revision,
      attemptId: subjectVersion([id, revision, version, kind, "effect-probe"]), candidateId: subjectVersion([id, revision, version, kind, "effect-candidate"]),
      nodeId: input.target.nodeId, cwd: input.target.cwd, oid, basis: baseline.head,
      limit: retry && input.limit === "deploy" ? "deploy" : kind, onlyEffect: kind, profileRevision: profile.revision, todoId: input.from.todo, repository: { root, gitDir, commonDir, branch, objectFormat },
      askBeforeShip: input.askBeforeShip ?? askBeforeShip(input.original),
      author: { agent: author.agent, thread: author.thread, jobRef: `J${row.job_id}` },
    };
    return { version, source, row, candidate };
  }

  prepare(id: string, version: string, kind: EffectKind): ResultExtension | undefined {
    const offer = this.offer(id, kind);
    if (!offer || offer.version !== version) return undefined;
    const { source, row, candidate } = offer, { store, clock } = this.core;
    const unchanged = () => this.offer(id, kind)?.version === version;
    return {
      source,
      recheck: async () => {
        if (!unchanged()) throw new Refused("本地交付已经变了，请重新打开");
        const seen = viewFacts(await this.transport.inspectTarget({ v: 1, deliveryId: id, rev: source.rev, attemptId: source.attemptId,
          nodeId: source.nodeId, cwd: source.cwd, block: [], kind: "local", includeDirty: true }));
        if (this.core.dead || !unchanged() || factsKey(seen) !== factsKey(candidate)) throw new Refused("待交付的本地版本已经变了，请重新验收");
      },
      commit: () => {
        if (!unchanged()) return false;
        const now = clock.now();
        if (!store.run(`update deliveries set rev=?,version=version+1,phase='ready',attempt_id=?,candidate_id=?,outcome_json=null,reason=?,updated_at=?
          where delivery_id=? and rev=? and version=? and phase=?`, source.rev, source.attemptId, source.candidateId,
          kind === "push" ? "已重新核对本地版本，等批准推送" : "已重新核对版本和远端，等批准上线", now, id, row.rev, row.version, row.phase)) return false;
        const check = this.core.jobs.reserve("delivery_check", "重新核对待推的本地版本", { todo: source.todoId, byOwner: true });
        store.run("update jobs set state='done',ended_at=? where id=?", now, check);
        store.run(`insert into delivery_attempts (attempt_id,delivery_id,rev,node_id,job_ref,state,candidate_id,created_at,updated_at,baseline_json,profile_json,receipt_json)
          values (?,?,?,?,?,'ready',?,?,?,?,?,?)`, source.attemptId, id, source.rev, source.nodeId, `J${check}`, source.candidateId,
          now, now, row.baseline_json, row.profile_json, row.receipt_json);
        store.run("insert into delivery_candidates values (?,?,?,?,?,?)", source.candidateId, id, source.rev, source.attemptId, row.snapshot_json, now);
        store.run("insert into delivery_extensions values (?,?,?,?,?,?)", id, source.rev, version, row.reason,
          JSON.stringify({ phase: row.phase, rev: row.rev, version: row.version, attemptId: row.attempt_id, candidateId: row.candidate_id, verdict: JSON.parse(row.outcome_json ?? "null") }),
          JSON.stringify(source));
        return true;
      },
    };
  }

  replay(id: string, parentVersion: string, kind: EffectKind): EffectSource | undefined {
    const row = this.core.store.get<History>(`select e.source_json,e.local_reason from delivery_extensions e join deliveries d on e.delivery_id=d.delivery_id
      and e.rev=d.rev where e.delivery_id=? and e.parent_version=? and d.phase='ready'`, id, parentVersion);
    const source = row && JSON.parse(row.source_json) as EffectSource;
    return source?.onlyEffect === kind ? source : undefined;
  }

  cancel(plan: EffectPlan) {
    const { store, clock } = this.core;
    const row = store.get<History>(`select source_json,local_reason from delivery_extensions where delivery_id=? and rev=?
      and coalesce(json_extract(parent_json,'$.phase'),'delivered')='delivered'`, plan.deliveryId, plan.rev);
    if (!row) return;
    return store.run("update deliveries set phase='delivered',reason=?,version=version+1,updated_at=? where delivery_id=? and rev=? and candidate_id=? and phase='ready'",
      row.local_reason ?? "本地交付已核实", clock.now(), plan.deliveryId, plan.rev, plan.candidateId);
  }
}
