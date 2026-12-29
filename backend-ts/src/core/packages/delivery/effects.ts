import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import type { Core } from "../../core.ts";
import type { Cause } from "../../gateRows.ts";
import type { Action, PhoneDevice } from "../../package.ts";
import { parseRef, Refused, type Turn } from "../../turn.ts";
import type { EffectKind, EffectObservation, EffectPlan, EffectReceipt, EffectRepo, EffectSource, EffectsOptions, ReleaseObservation, ReleaseProfile } from "./effectTypes.ts";
import { ReleaseScopes, type ScopeLimit } from "./releaseScopes.ts";
import { ConditionalPush, type ConditionalGrant } from "./conditionalPush.ts";
import { unread } from "./changeEvidence.ts";
import { already, askFirst, gone, keyTrouble, noteLines, notesOf, packTrouble, pushTrouble, type ShipNotes } from "./shipping.ts";

type Occurred = "yes" | "no" | "unknown";
type Verified = "pass" | "fail" | "pending" | "unknown";
type State = "planned" | "authorized" | "dispatching" | "verifying" | "confirmed" | "void" | "notStarted" | "failed" | "unclear";
interface EffectRow {
  effect_id: string; delivery_id: string; rev: number; candidate_id: string; kind: EffectKind; action_id: number | null;
  state: State; version: number; plan_json: string; source_json: string; occurred: Occurred; verified: Verified;
  release_json: string | null; message: string | null; created_at: number; updated_at: number;
  stop_requested: number;
  scope_id: number | null;
  conditional_origin: number | null;
  notes_json: string | null;
}
const SCHEMA = `create table if not exists delivery_effects (
  effect_id text primary key not null, delivery_id text not null, rev integer not null, candidate_id text not null, kind text not null,
  action_id integer unique, state text not null, version integer not null default 1,
  plan_json text not null, source_json text not null, occurred text not null default 'unknown', verified text not null default 'pending',
  release_json text, message text, created_at integer not null, updated_at integer not null,
  unique(delivery_id,rev,candidate_id,kind)
)`;
const FINAL = new Set<State>(["confirmed", "void", "notStarted", "failed"]);
const actionName = "delivery_effect";
const eq = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const planOf = (row: EffectRow) => JSON.parse(row.plan_json) as EffectPlan;
const sourceOf = (row: EffectRow) => JSON.parse(row.source_json) as EffectSource;

export class Effects {
  private readonly inFlight = new Set<string>();
  /** 没核清的什么时候再查。版本没变就越查越疏，变了从头来。 */
  private readonly checks = new Map<string, { version: number; at: number; gap: number }>();
  readonly scopes: ReleaseScopes;
  private readonly conditional: ConditionalPush;
  constructor(private readonly core: Core, private readonly transport: EffectsOptions) {
    core.store.run(SCHEMA);
    if (!core.store.get("select 1 from pragma_table_info('delivery_effects') where name='stop_requested'")) {
      core.store.run("alter table delivery_effects add column stop_requested integer not null default 0");
    }
    if (!core.store.get("select 1 from pragma_table_info('delivery_effects') where name='scope_id'")) {
      core.store.run("alter table delivery_effects add column scope_id integer");
    }
    if (!core.store.get("select 1 from pragma_table_info('delivery_effects') where name='conditional_origin'")) {
      core.store.run("alter table delivery_effects add column conditional_origin integer");
    }
    if (!core.store.get("select 1 from pragma_table_info('delivery_effects') where name='notes_json'")) core.store.run("alter table delivery_effects add column notes_json text");
    this.scopes = new ReleaseScopes(core, id => transport.trusted(id));
    this.conditional = new ConditionalPush(core, id => transport.trusted(id));
    // 旧版在明确未执行时只结束了动作，交付和看板可能还一直占着队列。
    if (core.changes) for (const row of core.store.all<EffectRow>(`
      select e.* from delivery_effects e join deliveries d on d.delivery_id=e.delivery_id and d.rev=e.rev
      where d.phase='ready' and d.candidate_id=e.candidate_id and e.occurred='no' and e.state in ('void','notStarted')
    `)) core.changes.effectFinished(planOf(row), false, row.message ?? "这次交付没有开始");
  }

  action(): Action<{ effectId: string; version: number }> {
    return {
      name: actionName, level: "irreversible", confirmEach: true, deviceApproval: true, waits: true,
      offered: () => false,
      description: "核对并执行已经批准范围内的交付",
      params: Type.Object({ effectId: Type.String(), version: Type.Integer({ minimum: 1 }) }),
      preview: ({ effectId }) => {
        const row = this.row(effectId);
        if (!row) return "没有这次对外操作";
        const plan = planOf(row), whether = plan.kind === "deploy" ? "上线" : plan.profile.trigger === "auto" ? "推送后自动上线" : "只推送";
        return [
          `${whether}到 ${plan.target.displayAddress}`, plan.target.ref,
          ...(plan.profile.environment ? [`环境：${plan.profile.environment}`] : []),
          ...noteLines(plan, row.notes_json ? JSON.parse(row.notes_json) as ShipNotes : notesOf(plan, undefined, undefined)),
        ].join("\n");
      },
      run: async ({ effectId, version }, action, signal) => this.dispatch(effectId, version, action, signal),
    };
  }

  riskAction(): Action<{ profile: ReleaseProfile; project: string }> {
    return {
      name: "delivery_risk", level: "change", confirmEach: true, deviceApproval: true, waits: true, offered: () => false,
      description: "知晓这版改动可能连着上线",
      params: Type.Object({}),
      preview: ({ profile, project }) => [
        `${project} · ${profile.remoteName} · ${profile.ref}`,
        profile.trigger === "auto" ? `推上去会自动上线到 ${profile.environment}` : "推送和上线的关系还要另外核清",
        "这次只确认已经知道风险。推送和上线仍要看本次批准。",
      ].join("\n"),
      run: async ({ profile }, act) => {
        const id = parseRef(act)?.id, action = id && this.core.gate.row(id), cause = action && JSON.parse(action.cause) as Cause;
        const device = cause && cause.approvedDevice;
        const ok = !!(action && action.action === "delivery_risk" && action.state === "started" && device && this.transport.trusted(device)
          && this.transport.acknowledgeRisk?.(profile, device));
        return { ok, text: ok ? "已记下这版风险确认" : "配对或上线资料变了，这次没有记下" };
      },
    };
  }

  requestRisk(profile: ReleaseProfile, project: string): void {
    if (profile.trigger === "none" || profile.riskAcknowledged || !this.transport.acknowledgeRisk) return;
    const { core } = this;
    const now = core.clock.now(), turn: Turn = { id: core.journal.newTurn("主人刚登记了项目的上线资料"), from: "owner", name: "主人",
      channel: "网页", hand: "网页", followsUp: false, mails: [], startedAt: now, did: [], tools: 0 };
    core.gate.requestLinked("delivery_risk", { profile, project }, turn, () => undefined);
  }

  async draftScope(deliveryId: string, version: string, kind: EffectKind, limit: ScopeLimit, channel: string, current: () => boolean = () => true) {
    const source = this.transport.source(deliveryId);
    if (!source || source.version !== version) throw new Refused("请从已核对的待交付版本选授权范围");
    if (kind === "deploy" && this.core.watches.releases.bySource(source)) throw new Refused("等复测的正式版须单独确认");
    const profile = this.profile(source, kind);
    const observed = await this.transport.facts(source, profile, "plan");
    if (this.core.dead || !current() || !eq(source, this.transport.source(deliveryId)) || !eq(profile, this.profile(source, kind))
      || observed.target.targetKey !== profile.targetKey || observed.target.ref !== profile.ref) throw new Refused("项目或版本已经变了");
    return this.scopes.draft(source, profile, kind, limit, channel, observed.target.displayAddress);
  }

  async plan(deliveryId: string, version: string, kind: EffectKind, actor: PhoneDevice, scopeRef?: string, conditional?: ConditionalGrant) {
    const { core } = this, { store, clock } = core;
    if (!this.transport.trusted(actor.id)) throw new Refused("需要已配对的手机或桌宠");
    const current = this.transport.source(deliveryId), extensions = core.changes?.extensions;
    const replayed = extensions?.replay(deliveryId, version, kind);
    const extension = !replayed && current?.version !== version ? extensions?.prepare(deliveryId, version, kind) : undefined;
    const source = extension?.source ?? (replayed || current);
    if (!source || !replayed && !extension && source.version !== version) throw new Refused("交付版本变了，或者还没验收");
    const profile = this.profile(source, kind);
    const followup = () => {
      const watch = kind === "deploy" ? core.watches.releases.bySource(source) : undefined;
      if (!watch) return undefined;
      const why = core.watches.releases.reason(watch, source, profile);
      if (why || scopeRef) throw new Refused(why ?? "等复测的正式版须单独确认");
      return watch;
    };
    followup();
    const previous = () => store.get<EffectRow>(
      "select * from delivery_effects where delivery_id=? and rev=? and candidate_id=? and kind=?", source.deliveryId, source.rev, source.candidateId, kind);
    const old = previous();
    if (old) return this.handle(old);
    if (replayed) throw new Refused("这次续交付已经变了，请重新打开");
    const scope = scopeRef === undefined ? undefined : /^G([1-9]\d{0,15})$/.exec(scopeRef)?.[1];
    const scopeId = scope && Number(scope);
    if (scopeRef !== undefined && (!scopeId || extension || source.askBeforeShip)) throw new Refused("这次交付要单独确认");
    const checkScope = () => {
      if (!scopeId) return;
      const why = this.scopes.check(scopeId, source, profile, kind, actor.id, true);
      if (why) throw new Refused(why);
    };
    checkScope();
    if (conditional && (scopeId || extension || kind !== "push" || !this.conditional.valid(source, profile, conditional.originId))) {
      throw new Refused("最初的推送交代或核对范围已经变了");
    }
    if (kind === "deploy" && !extension && source.onlyEffect !== "deploy") {
      const pushed = store.get<EffectRow>("select * from delivery_effects where delivery_id=? and rev=? and candidate_id=? and kind='push' and state='confirmed'",
        deliveryId, source.rev, source.candidateId);
      if (!pushed || !eq(planOf(pushed).profile, profile)) throw new Refused("这版还没有在同一目标上核实过推送");
    }
    const handed = core.changes?.handedOver(deliveryId), before = await this.look(source, kind, profile);
    const observed = await this.transport.facts(source, profile, "plan");
    if (kind === "push") {
      if (await already(source.oid, observed, fields => this.transport.look(source, fields))) {
        if (!core.dead) core.changes?.landed(deliveryId, source.candidateId, observed.remoteBefore === source.oid);
        throw new Refused("远端已经有这个提交了，不用再推");
      }
      const why = pushTrouble(profile.ref, observed, handed?.started);
      if (why) throw new Refused(why);
    }
    const seen = kind === "push" ? await this.transport.look(source, { base: observed.remoteBefore, tip: source.oid, scan: true }) : before, key = keyTrouble(seen);
    if (key) throw new Refused(key);
    if (core.dead || !this.transport.trusted(actor.id) || !extension && !eq(source, this.transport.source(deliveryId)) || !eq(profile, this.profile(source, kind))) {
      throw new Refused("配对、待交付版本或上线方式已经变了");
    }
    this.validatePlan(source, profile, kind, observed);
    const planned = store.tx(() => {
      const watch = followup();
      const existing = previous();
      if (existing) return this.handle(existing);
      checkScope();
      if (extension && !extension.commit()) throw new Refused("本地版本已经变了，请重新打开");
      const effectId = randomUUID(), now = clock.now(), nodeJob = core.jobs.reserve("delivery_effect", "核对并交付", { byOwner: true });
      const plan: EffectPlan = {
        effectId, deliveryId, rev: source.rev, attemptId: source.attemptId, candidateId: source.candidateId,
        nodeId: source.nodeId, nodeJobRef: `J${nodeJob}`, cwd: source.cwd, repository: source.repository,
        author: source.author, kind, oid: source.oid, remoteName: profile.remoteName, profile,
        target: observed.target, remoteBefore: observed.remoteBefore, range: observed.range, authorRange: observed.range, // 那台的老版本还要对这一栏
      };
      const notes = notesOf({ ...plan, authorRange: observed.authorRange }, handed, seen), first = askFirst(plan, notes), agreed = first ? undefined : conditional;
      store.run("insert into delivery_effects (effect_id,delivery_id,rev,candidate_id,kind,state,plan_json,source_json,created_at,updated_at,scope_id,conditional_origin,notes_json) values (?,?,?,?,?,'planned',?,?,?,?,?,?,?)",
        effectId, deliveryId, source.rev, source.candidateId, kind, JSON.stringify(plan), JSON.stringify(source), now, now, !first && scopeId || null, agreed?.originId ?? null, JSON.stringify(notes));
      if (watch) core.watches.releases.attach(watch, effectId);
      const bind = (id: number) => store.run("update delivery_effects set action_id=? where effect_id=?", id, effectId);
      if (agreed) bind(this.conditional.link(agreed, source, profile, effectId));
      else {
        const turn: Turn = { id: core.journal.newTurn(`主人在${actor.name}上要核对交付范围`), from: "owner", name: "主人",
          channel: actor.name, hand: actor.name, deviceId: actor.id, todo: watch?.todo, followsUp: false, mails: [], startedAt: now, did: [], tools: 0 };
        core.gate.requestLinked(actionName, { effectId, version: 1 }, turn, bind);
      }
      return this.handle(this.row(effectId)!);
    });
    if (scopeId && this.row(planned.effectId)?.scope_id === scopeId && this.transport.trusted(actor.id)) {
      core.gate.approve(Number(planned.actionRef.slice(1)), actor.id);
    }
    if (conditional) core.changed();
    return planned;
  }

  /** 对账只查原执行和目标，不能把推送的成功当作自动上线通过。 */
  async checkAction(action: number) {
    const { core } = this;
    const row = core.store.get<EffectRow>("select * from delivery_effects where action_id=?", action);
    if (!row) throw new Refused("查不到这次交付对应的原动作");
    const plan = planOf(row);
    await this.reconcile(row.effect_id);
    if (core.dead) throw new Refused("正在重启，请稍后核对");
    const result = this.get(row.effect_id)!;
    const release = result.release;
    const message = result.message ?? core.gate.describe(core.gate.row(action));
    return [message, `本次提交 ${plan.oid}`,
      release?.runId && `运行 ${release.runId}`, release?.servedVersion && `实际版本 ${release.servedVersion}`,
      `发生情况 ${result.occurred}，验证结果 ${result.verified}，原回执 ${result.effectId}`,
    ].filter(Boolean).join("\n");
  }

  get(id: string) {
    const row = this.row(id);
    return row && { ...this.handle(row), deliveryId: row.delivery_id, version: row.version, state: row.state, occurred: row.occurred, verified: row.verified, message: row.message,
      release: row.release_json ? JSON.parse(row.release_json) as ReleaseObservation : undefined };
  }

  followupTarget(deliveryId: string) {
    const source = this.transport.source(deliveryId);
    if (!source) return undefined;
    try {
      const profile = this.profile(source, "deploy");
      const effects = this.core.store.all<EffectRow>("select * from delivery_effects where delivery_id=? and rev=? and candidate_id=?", deliveryId, source.rev, source.candidateId);
      if (!effects.some(row => row.kind === "deploy") && (source.onlyEffect === "deploy" || effects.some(row => row.kind === "push" && row.state === "confirmed" && eq(planOf(row).profile, profile)))) {
        return { source, profile };
      }
    } catch (error) { if (!(error instanceof Refused)) throw error; }
  }

  available(deliveryId: string, deviceId?: string) {
    const source = this.transport.source(deliveryId);
    if (!source) return undefined;
    const { store } = this.core;
    const existing = store.all<EffectRow>("select * from delivery_effects where delivery_id=? and rev=? and candidate_id=?",
      deliveryId, source.rev, source.candidateId);
    const kinds = (["push", "deploy"] as const).flatMap(kind => {
      if (existing.some(row => row.kind === kind)) return [];
      try {
        const profile = this.profile(source, kind);
        const watch = kind === "deploy" ? this.core.watches.releases.bySource(source) : undefined;
        if (watch && this.core.watches.releases.reason(watch, source, profile)) return [];
        if (kind === "deploy" && source.onlyEffect !== "deploy" && !existing.some(row => row.kind === "push" && row.state === "confirmed" && eq(planOf(row).profile, profile))) return [];
        return [{ kind, profile, scopes: deviceId && !source.askBeforeShip && !watch ? this.scopes.active(source, profile, kind, deviceId) : [] }];
      } catch (error) { if (error instanceof Refused) return []; throw error; }
    });
    return kinds.length ? { source, kinds } : undefined;
  }

  optionalDelivery(deliveryId: string) {
    const options = (["push", "deploy"] as const).flatMap(kind => {
      const offer = this.core.changes?.extensions.offer(deliveryId, kind);
      if (!offer) return [];
      try { this.profile(offer.source, kind); return [{ kind, version: offer.version, oid: offer.source.oid }]; }
      catch (error) { if (error instanceof Refused) return []; throw error; }
    });
    return options.length ? { version: options[0].version, oid: options[0].oid, kinds: options.map(one => one.kind) } : undefined;
  }

  private handle(row: EffectRow) { return { effectId: row.effect_id, actionRef: `A${row.action_id}` }; }
  private row(id: string) { return this.core.store.get<EffectRow>("select * from delivery_effects where effect_id=?", id); }
  private job(id: number) { return this.core.store.get<EffectRow>("select * from delivery_effects where json_extract(plan_json,'$.nodeJobRef')=?", `J${id}`); }
  ownsJob(id: number): boolean { return !!this.job(id); }
  activeFor(deliveryId: string): number[] {
    return this.core.store.all<EffectRow>("select * from delivery_effects where delivery_id=? and state not in ('confirmed','void','notStarted','failed')", deliveryId)
      .map(row => Number(planOf(row).nodeJobRef.slice(1)));
  }
  async stopDelivery(deliveryId: string, job: number) {
    const stopped = await Promise.all(this.activeFor(deliveryId).map(id => this.stopJob(id)));
    return { confirmed: stopped.every(one => one.confirmed), text: [`J${job} 已停`, ...stopped.map(one => one.text)].join("，") };
  }
  stoppable(todo?: number): number[] {
    return this.core.store.all<EffectRow>("select * from delivery_effects where state not in ('confirmed','void','notStarted','failed')")
      .filter(row => todo === undefined || sourceOf(row).todoId === todo || this.core.watches.releases.byEffect(row.effect_id)?.todo === todo)
      .map(row => Number(planOf(row).nodeJobRef.slice(1)));
  }
  stopAction(id: number): Promise<{ confirmed: boolean; text: string }> | undefined {
    const row = this.core.store.get<EffectRow>("select * from delivery_effects where action_id=?", id);
    return row ? this.stopJob(Number(planOf(row).nodeJobRef.slice(1))) : undefined;
  }

  async stopJob(id: number): Promise<{ confirmed: boolean; text: string }> {
    const row = this.job(id);
    if (!row || FINAL.has(row.state)) return { confirmed: true, text: `J${id} 已结束` };
    const plan = planOf(row), effect = row.effect_id;
    if (row.action_id) this.core.gate.cancel(row.action_id, "主人叫停交付");
    if (row.state === "planned" || row.state === "authorized") {
      this.outcome(effect, "void", "no", "fail", "开始前已取消");
      return { confirmed: true, text: `J${id} 开始前已取消` };
    }
    this.outcome(effect, "unclear", row.occurred, row.verified, "已要求停，仍须核对实际影响");
    this.core.store.run("update delivery_effects set stop_requested=1 where effect_id=?", effect);
    const receipt = await this.transport.stop(effect, plan.nodeId).catch(() => undefined);
    if (!this.core.dead) await this.observe(effect, receipt);
    return { confirmed: receipt?.stopped === true, text: receipt?.stopped ? `J${id} 已确认停下，仍须核对实际影响` : `J${id} 尚未确认停下` };
  }

  private profile(source: EffectSource, kind: EffectKind): ReleaseProfile {
    if (source.onlyEffect && source.onlyEffect !== kind) throw new Refused("这轮重新核验只覆盖选定的操作");
    const profile = this.transport.profile(source, kind);
    if (!profile || profile.trigger === "unknown" || profile.ref !== source.repository.branch) throw new Refused("还没核清这个目标的上线方式");
    if (source.profileRevision !== undefined && profile.revision !== source.profileRevision) throw new Refused("开工时的上线资料已经变了");
    if ((kind === "push" && source.limit !== "push" && source.limit !== "deploy") || (kind === "deploy" && source.limit !== "deploy")) {
      throw new Refused("这次主人准许的范围没有这一步");
    }
    if ((profile.trigger === "auto" || kind === "deploy") && (source.limit !== "deploy" || !profile.environment || !profile.riskAcknowledged || !profile.verify)) {
      throw new Refused("上线目标、这次的范围或确认办法还没对清");
    }
    if (kind === "deploy" && (profile.trigger !== "manual" || !profile.build)) throw new Refused("这次没有已核对的单独上线办法");
    return profile;
  }

  private validatePlan(source: EffectSource, profile: ReleaseProfile, kind: EffectKind, facts: EffectObservation & { authorRange: string[] }): void {
    // 推的是点名的那个提交，现在打开的是哪个分支、后来又提交了什么都不管。
    const where = ({ root, gitDir, commonDir, objectFormat }: EffectRepo) => [root, gitDir, commonDir, objectFormat];
    if (!eq(where(source.repository), where(facts.repository)) || facts.target.targetKey !== profile.targetKey
        || facts.target.ref !== profile.ref) throw new Refused("工作目录或实际推送地址已经变了");
    if (!facts.strictAuthor) throw new Refused("不能确认可以接回原作者会话");
    if (kind === "push" && !facts.range.length) throw new Refused("没有核实到要推的提交");
    if (kind === "deploy" && (facts.head !== source.oid || facts.remoteBefore !== source.oid)) throw new Refused("待上线版本还没在指定远端");
  }

  /** 出卡以前先看一眼：提交还在不在；要在目录里打包的，停在哪、干不干净。 */
  private async look(source: EffectSource, kind: EffectKind, profile: ReleaseProfile) {
    const { oid, repository: { branch } } = source, within = kind === "deploy" ? profile.build?.paths : undefined;
    const seen = await this.transport.look(source, { tip: oid, ...(branch ? { branch } : {}), ...(within ? { within } : {}) });
    const why = !seen.ok ? unread(seen.reason) : seen.on === false ? gone(source.repository, oid) : within && packTrouble(oid, seen);
    if (why) throw new Refused(why);
    return seen;
  }

  private allowed(row: EffectRow, gateRef: string, phase: State): boolean {
    const { core } = this;
    if (core.dead) return false;
    const live = this.row(row.effect_id), id = parseRef(gateRef)?.id;
    if (!id || live?.action_id !== id || live.state !== phase) return false;
    const action = core.gate.row(id), cause = action && JSON.parse(action.cause) as Cause;
    if (action?.action !== actionName || action.state !== "started" || !cause?.approved || !cause.approvedDevice
        || !this.transport.trusted(cause.approvedDevice) || action.latest_at !== null && core.clock.now() >= action.latest_at) return false;
    const source = sourceOf(row), plan = planOf(row), current = this.transport.source(source.deliveryId);
    if (!eq(current, source) || !eq(this.transport.profile(source, plan.kind), plan.profile)) return false;
    const watch = plan.kind === "deploy" ? core.watches.releases.bySource(source) : undefined;
    if (watch && core.watches.releases.reason(watch, source, plan.profile, row.effect_id)) return false;
    if (row.conditional_origin && !this.conditional.valid(source, plan.profile, row.conditional_origin, row.effect_id)) return false;
    if (row.scope_id && this.scopes.check(row.scope_id, source, plan.profile, plan.kind, cause.approvedDevice, false)) return false;
    return !core.gate.grants().some(grant => grant.kind === "ban" && grant.state === "on" &&
      ["job_code", "move_issue", actionName].includes(grant.action));
  }

  private async dispatch(effectId: string, version: number, gateRef: string, signal?: AbortSignal) {
    const row = this.row(effectId);
    if (!row || row.version !== version || !this.allowed(row, gateRef, "planned")) return { ok: false, silent: true, text: "这次交付的准许已经失效" };
    const plan = planOf(row);
    if (!this.transition(row, "authorized")) return { ok: false, silent: true, text: "这次交付已经处理过" };
    let prepared;
    try { prepared = await this.transport.prepare(plan); }
    catch (error) {
      const text = error instanceof Refused ? error.message : "未能重新核对执行机的交付范围";
      this.outcome(effectId, "notStarted", "no", "fail", text);
      return { ok: false, silent: true, text };
    }
    if (this.core.dead) throw new Error("玄武关机，先保留原动作");
    const current = this.row(effectId)!;
    if (signal?.aborted || !this.allowed(current, gateRef, "authorized") || (plan.nodeId === "local" ? this.core.clock.now() >= prepared.expiresAt :
      prepared.nodeNow === undefined || prepared.nodeNow >= prepared.expiresAt || prepared.expiresAt - prepared.nodeNow > 30_000) ||
        !this.claim(current, gateRef)) {
      this.outcome(effectId, "notStarted", "no", "fail", "准许收回了、版本变了或准备过期，这次没开始");
      return { ok: false, silent: true, text: "这次没开始" };
    }
    const frozen = this.row(effectId)!;
    const stop = () => {
      if (!this.core.dead) this.core.store.run("update delivery_effects set stop_requested=1 where effect_id=?", effectId);
      void this.transport.stop(effectId, plan.nodeId).catch(() => undefined);
    };
    signal?.addEventListener("abort", stop, { once: true });
    this.inFlight.add(effectId);
    try {
      const expiresAt = plan.nodeId === "local" ? Math.min(prepared.expiresAt, this.core.gate.row(frozen.action_id!)?.latest_at ?? Infinity) : prepared.expiresAt;
      const allow = () => !signal?.aborted && this.allowed(frozen, gateRef, "dispatching");
      let receipt = await this.transport.start({
        effectId, nodeId: plan.nodeId, prepareId: prepared.prepareId, factsDigest: prepared.factsDigest, gateRef, expiresAt,
      }, allow).catch(() => undefined);
      const waitUntil = Date.now() + Math.min(25_000, prepared.expiresAt - (prepared.nodeNow ?? this.core.clock.now()));
      while (allow() && Date.now() < waitUntil && !receipt?.permitted && receipt?.state !== "ended" && receipt?.state !== "notStarted") {
        await Bun.sleep(150);
        receipt = await this.transport.status(effectId, plan.nodeId).catch(() => undefined);
      }
      await this.observe(effectId, receipt);
      const result = !this.core.dead && this.row(effectId);
      if (result && result.occurred !== "unknown") return { ok: result.occurred === "yes", silent: true, text: result.message ?? "" };
      throw new Error("动作的实际结果还没核清");
    } catch {
      if (!this.core.dead) this.outcome(effectId, "unclear", "unknown", "unknown", "已登记对外动作，实际结果还没核清");
      throw new Error("动作的实际结果还没核清");
    } finally {
      signal?.removeEventListener("abort", stop);
      this.inFlight.delete(effectId);
    }
  }

  private claim(row: EffectRow, gateRef: string) {
    try {
      return this.core.store.tx(() => {
        if (!this.transition(row, "dispatching")) return false;
        if (row.scope_id) {
          const cause = JSON.parse(this.core.gate.row(row.action_id!).cause) as Cause;
          if (!cause.approvedDevice || gateRef !== `A${row.action_id}`) throw new Refused("交付批准已经变了");
          this.scopes.claim(row.scope_id, planOf(row), sourceOf(row), cause.approvedDevice);
        }
        return true;
      });
    } catch (error) {
      if (error instanceof Refused) return false;
      throw error;
    }
  }

  async reconcile(id: string): Promise<void> {
    const row = this.row(id);
    if (!row || !["dispatching", "verifying", "unclear"].includes(row.state) || this.inFlight.has(id)) return;
    this.inFlight.add(id);
    try {
      const node = planOf(row).nodeId;
      const receipt = await (row.stop_requested ? this.transport.stop(id, node) : this.transport.status(id, node)).catch(() => undefined);
      await this.observe(id, receipt);
    } finally { this.inFlight.delete(id); }
  }

  tick(): void {
    if (this.core.dead) return;
    const { store } = this.core;
    for (const row of store.all<EffectRow>(`select e.* from delivery_effects e join grants g on e.action_id=g.id
      where e.state in ('planned','authorized') and g.state in ('void','late','failed','unclear') limit 30`)) {
      const gate = row.action_id && this.core.gate.row(row.action_id);
      if (gate && ["void", "late", "failed"].includes(gate.state)) this.outcome(row.effect_id, "void", "no", "fail", "这次批准已经取消");
      if (gate && gate.state === "unclear") this.outcome(row.effect_id, "notStarted", "no", "fail", "重启前还没发出执行请求");
    }
    const now = this.core.clock.now();
    const open = store.all<EffectRow>("select * from delivery_effects where state in ('dispatching','verifying','unclear') order by updated_at");
    for (const id of this.checks.keys()) if (!open.some(row => row.effect_id === id)) this.checks.delete(id);
    for (const row of open.filter(row => !this.inFlight.has(row.effect_id) && this.due(row, now)).slice(0, 20)) {
      void this.reconcile(row.effect_id).catch(() => undefined);
    }
    for (const row of this.core.changes?.subjects() ?? []) {
      if (row.phase !== "ready") continue;
      const { source, kinds } = this.available(row.deliveryId) ?? {};
      const profile = kinds?.find(one => one.kind === "push")?.profile;
      const approval = source && profile && this.conditional.eligible(source, profile);
      if (source && approval && this.conditional.reserve(approval, source)) {
        void this.plan(source.deliveryId, source.version, "push", approval.device, undefined, approval).catch(error => {
          if (this.core.dead || !(error instanceof Refused)) return;
          this.core.inbox.put({ who: "result", name: "交付", channel: "程序", key: `effect-held:${source.candidateId}`, body: `主人说过验过就推，这次没推：${error.message}`, todo: source.todoId, followsUp: true });
          this.core.loop.kick();
        });
      }
    }
  }

  private due(row: EffectRow, now: number): boolean {
    const last = this.checks.get(row.effect_id), same = last?.version === row.version;
    if (same && now < last.at) return false;
    const gap = same ? Math.min(last.gap * 2, 30_000) : 1000;
    this.checks.set(row.effect_id, { version: row.version, at: now + gap, gap });
    return true;
  }

  private async observe(id: string, receipt?: EffectReceipt): Promise<void> {
    if (this.core.dead) return;
    const row = this.row(id);
    if (!row || FINAL.has(row.state)) return;
    const plan = planOf(row), source = sourceOf(row);
    if (receipt && (receipt.effectId !== id || receipt.nodeId !== plan.nodeId)) receipt = undefined;
    if (plan.kind === "push" && row.occurred !== "yes") {
      const facts = await this.transport.facts(source, plan.profile, "verify").catch(() => undefined);
      if (this.core.dead) return;
      if (!facts || facts.target.targetKey !== plan.target.targetKey || facts.target.ref !== plan.target.ref || facts.remoteBefore !== plan.oid) {
        if ((receipt?.state === "notStarted" || receipt?.state === "ended" && receipt.permitted === false) &&
          facts?.target.targetKey === plan.target.targetKey && facts.remoteBefore === plan.remoteBefore) {
          this.outcome(id, "notStarted", "no", "fail", receipt.reason ?? "确认没有开始推送");
        } else this.outcome(id, "verifying", "unknown", "pending", "还没核实到这次推送");
        return;
      }
      if (plan.profile.trigger !== "auto") {
        this.outcome(id, "confirmed", "yes", "pass", `已推送 ${plan.oid.slice(0, 12)}，远端分支已核对`);
        return;
      }
      this.outcome(id, "verifying", "yes", "pending", "已经推送，正在核对这次自动上线");
    }
    await this.observeRelease(id, plan, receipt);
  }

  private async observeRelease(id: string, plan: EffectPlan, receipt?: EffectReceipt): Promise<void> {
    const release = await this.transport.release?.(plan).catch(() => undefined);
    if (this.core.dead) return;
    const found = release?.sourceOid === plan.oid && !!release.runId ? release : undefined;
    const pushed = plan.kind === "push";
    const previous = this.row(id)?.release_json;
    if (found && previous && (JSON.parse(previous) as ReleaseObservation).runId !== found.runId) {
      this.outcome(id, "verifying", pushed ? "yes" : "unknown", "unknown", "查到了不同的运行，原来的上线结果还没核清", JSON.parse(previous) as ReleaseObservation);
      return;
    }
    if (!found && (receipt?.state === "notStarted" || receipt?.state === "ended" && receipt.permitted === false) && !pushed) {
      this.outcome(id, "notStarted", "no", "fail", receipt.reason ?? "确认没有开始上线");
      return;
    }
    if (found?.state === "failed" || found?.state === "succeeded") {
      const ok = found.state === "succeeded" && found.servedVersion === plan.oid &&
        !!plan.profile.verify?.checks.length && plan.profile.verify.checks.every(name => found.checks[name] === true);
      this.outcome(id, ok ? "confirmed" : "failed", "yes", ok ? "pass" : "fail",
        ok ? `已核实 ${plan.profile.environment} 正在使用 ${plan.oid.slice(0, 12)}`
          : pushed ? "推送已核实，这次自动上线未通过" : "这次另行上线未通过核验", found);
    } else this.outcome(id, "verifying", pushed || found ? "yes" : "unknown", "pending",
      pushed ? "已经推送，正在核对这次自动上线" : "正在核对另行上线的结果", found);
  }

  private transition(row: EffectRow, state: State): boolean {
    return this.core.store.run("update delivery_effects set state=?,version=version+1,updated_at=? where effect_id=? and state=? and version=?",
      state, this.core.clock.now(), row.effect_id, row.state, row.version) === 1;
  }

  private outcome(id: string, state: State, occurred: Occurred, verified: Verified, message: string, release?: ReleaseObservation): void {
    const { core } = this, { store, clock } = core;
    if (core.dead) return;
    store.tx(() => {
      const row = this.row(id);
      if (!row || FINAL.has(row.state) || row.occurred === "yes" && occurred !== "yes") return;
      // 网络超时和停止请求都不能抹掉已认领的流水线，否则下一次可能认错同一提交的重跑。
      const releaseJSON = release ? JSON.stringify(release) : row.release_json;
      if (row.state === state && row.occurred === occurred && row.verified === verified && row.message === message && row.release_json === releaseJSON) return;
      if (!this.transition(row, state)) return;
      store.run("update delivery_effects set occurred=?,verified=?,message=?,release_json=? where effect_id=?", occurred, verified, message, releaseJSON, id);
      const job = Number(planOf(row).nodeJobRef.slice(1));
      if (FINAL.has(state)) {
        core.watches.releases.outcome(id, verified === "pass", message);
        store.run("update jobs set state=?,result=?,ended_at=? where id=? and state='running'",
          verified === "pass" ? "done" : "failed", message, clock.now(), job);
        const plan = planOf(row);
        let body = message;
        if (occurred === "yes") body = core.changes?.effectFinished(plan, verified === "pass", message) ?? message;
        else if (occurred === "no") {
          this.scopes.returnUnused(id);
          if (!core.changes?.extensions.cancel(plan)) core.changes?.effectFinished(plan, false, message);
        }
        core.inbox.put({ who: "result", name: "交付", channel: "程序", key: `effect:${id}:final`, body, followsUp: true });
      }
      if (row.action_id && occurred !== "unknown" && store.run("update grants set state=?, updated_at=? where id=? and action=? and state='unclear'",
        occurred === "yes" ? "done" : "failed", clock.now(), row.action_id, actionName)) {
        core.journal.receipt(row.action_id, undefined, { ok: occurred === "yes", text: message });
      }
    });
    core.changed();
    core.loop.kick();
  }
}
