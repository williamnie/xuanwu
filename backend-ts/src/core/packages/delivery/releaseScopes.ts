import { Type } from "typebox";
import { dayAt, addDate, validDay } from "../../followup/time.ts";
import type { Core } from "../../core.ts";
import type { Cause, GrantSpec, Pending } from "../../gateRows.ts";
import type { Action } from "../../package.ts";
import { subjectVersion } from "../../subjects.ts";
import { Refused } from "../../turn.ts";
import type { EffectKind, EffectPlan, EffectSource, ReleaseProfile } from "./effectTypes.ts";

export type ScopeLimit = Pick<GrantSpec, "times" | "period" | "until">;
export const SCOPE_ACTION = "delivery_scope";
interface Scope {
  scopeKey: string; title: string; kind: EffectKind; zone: string;
}
const keyFor = (source: EffectSource, profile: ReleaseProfile, kind: EffectKind) => subjectVersion([
  profile.projectId, profile.revision, source.nodeId, source.repository, profile.remoteName, profile.targetKey,
  profile.ref, profile.trigger, profile.environment ?? null, kind,
]);
const nowPeriod = (zone: string, period: ScopeLimit["period"], at: number) => {
  const today = dayAt(at, zone);
  if (period === "month") return today.slice(0, 7);
  if (period === "day") return today;
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  return addDate(today, -((weekday + 6) % 7));
};

/** 授权来源沿用 Gate 的长期记录，每个已领取的交付效果只扣一次。 */
export class ReleaseScopes {
  constructor(private readonly core: Core, private readonly trusted: (id: string) => boolean) {
    core.store.run(`create table if not exists release_scope_claims (
      effect_id text primary key, grant_id integer not null, period text not null, claimed_at integer not null, returned_at integer
    )`);
    if (!core.store.get("select 1 from pragma_table_info('release_scope_claims') where name='returned_at'")) {
      core.store.run("alter table release_scope_claims add column returned_at integer");
    }
    core.store.run("create index if not exists release_scope_claims_window on release_scope_claims(grant_id,period)");
  }
  action(): Action {
    return {
      name: SCOPE_ACTION, params: Type.Object({}), level: "irreversible", deviceApproval: true, offered: () => false,
      description: "有限次数的交付授权",
      preview: ({ title }) => title || "有限次数的交付授权",
      run: async () => ({ ok: false, silent: true, text: "这张卡只记录许可范围" }),
    };
  }

  draft(source: EffectSource, profile: ReleaseProfile, kind: EffectKind, limit: ScopeLimit, name: string, target: string) {
    const { core } = this, { store, journal, clock } = core, now = clock.now(), zone = core.todos.zone;
    if (!Number.isSafeInteger(limit.times) || limit.times < 1 || !["day", "week", "month"].includes(limit.period)
      || !validDay(limit.until) || limit.until < dayAt(now, zone)) throw new Refused("请写清次数、周期和到期日");
    const details: Scope = { scopeKey: keyFor(source, profile, kind), kind, zone,
      title: `${kind === "deploy" ? "上线" : profile.trigger === "auto" ? "推送并自动上线" : "推送"} ${target} · ${profile.ref}${profile.environment ? ` · ${profile.environment}` : ""}` };
    const span = { day: "每天", week: "每周", month: "每月" }[limit.period];
    const spec: GrantSpec = { times: limit.times, period: limit.period, until: limit.until, who: ["批准的配对设备"], action: SCOPE_ACTION, args: { 范围: details.title },
      why: `${span}最多 ${limit.times} 次，到 ${limit.until}，只管这个项目、分支和环境` };
    return store.tx(() => {
      const old = store.get<Pending>(`select * from grants where kind='standing' and action=? and state in ('on','paused')
        and json_extract(args,'$.scopeKey')=? order by id desc limit 1`, SCOPE_ACTION, details.scopeKey);
      const previous = old && JSON.parse(old.spec) as GrantSpec | undefined;
      if (old?.state === "on" && previous?.times === limit.times && previous?.period === limit.period && previous?.until === limit.until
        && this.trusted((JSON.parse(old.cause) as Cause).approvedDevice ?? "")) return { actionRef: `G${old.id}` };
      const specJson = JSON.stringify({ ...spec, replaces: old?.id });
      const before = store.get<Pending>(`select * from grants where kind='standing' and action=? and state='card' and latest_at>?
        and json_extract(args,'$.scopeKey')=? and spec=? order by id desc limit 1`, SCOPE_ACTION, now, details.scopeKey, specJson);
      if (before) return { actionRef: `G${before.id}` };
      const turn = journal.newTurn("主人要登记交付范围");
      const cause: Cause = { turn, from: "owner", name, byOwner: true, mails: [], words: "" };
      const id = store.insert("grants", { kind: "standing", action: SCOPE_ACTION, args: JSON.stringify(details), spec: specJson,
        state: "card", note: spec.why, latest_at: now + 24 * 3_600_000, created_at: now, updated_at: now, cause: JSON.stringify(cause) });
      store.run("update grants set root=? where id=?", old?.root ?? id, id);
      core.changed();
      return { actionRef: `G${id}` };
    });
  }

  active(source: EffectSource, profile: ReleaseProfile, kind: EffectKind, device: string) {
    return this.core.store.all<Pending>("select * from grants where kind='standing' and action=? and state='on' order by id desc", SCOPE_ACTION)
      .filter(row => {
        const actor = (JSON.parse(row.cause) as Cause).approvedDevice;
        return actor === device && this.check(row.id, source, profile, kind, device, true) === undefined;
      }).slice(0, 3).map(row => `G${row.id}`);
  }

  check(id: number, source: EffectSource, profile: ReleaseProfile, kind: EffectKind, actor: string, quota: boolean) {
    const row = this.core.gate.row(id);
    if (!row || row.action !== SCOPE_ACTION || row.state !== "on" || (JSON.parse(row.cause) as Cause).approvedDevice !== actor || !this.trusted(actor)) {
      return "这个设备的交付授权未生效或已经停了";
    }
    const scope = JSON.parse(row.args) as Scope, limit = JSON.parse(row.spec) as ScopeLimit, now = this.core.clock.now();
    if (scope.scopeKey !== keyFor(source, profile, kind)) return "这次的仓库、分支或上线环境不在授权范围";
    if (dayAt(now, scope.zone) > limit.until) return "交付授权已经过期";
    if (!quota) return undefined;
    const used = this.core.store.get<{ n: number }>(`select count(*) n from release_scope_claims c join grants g on g.id=c.grant_id
      where g.root=? and c.period=? and c.returned_at is null`, row.root ?? id, nowPeriod(scope.zone, limit.period, now))!.n;
    return used >= limit.times ? "本期交付授权的次数用完了" : undefined;
  }

  claim(id: number, plan: EffectPlan, source: EffectSource, device: string) {
    const { store, clock } = this.core;
    const existing = store.get<{ grant_id: number }>("select grant_id from release_scope_claims where effect_id=?", plan.effectId);
    const refusal = this.check(id, source, plan.profile, plan.kind, device, !existing);
    if (refusal) throw new Refused(refusal);
    if (existing) {
      if (existing.grant_id !== id) throw new Refused("这次交付的授权编号对不上");
      return;
    }
    const row = this.core.gate.row(id), scope = JSON.parse(row.args) as Scope, limit = JSON.parse(row.spec) as ScopeLimit;
    const now = clock.now();
    store.insert("release_scope_claims", { effect_id: plan.effectId, grant_id: id, period: nowPeriod(scope.zone, limit.period, now), claimed_at: now });
  }

  returnUnused(effectId: string) {
    this.core.store.run("update release_scope_claims set returned_at=? where effect_id=? and returned_at is null", this.core.clock.now(), effectId);
  }
}
