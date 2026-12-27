import type { FollowupRule } from "./watchTypes.ts";
import type { Core } from "../core.ts";
import type { EffectSource, ReleaseProfile } from "../packages/delivery/effectTypes.ts";
import { subjectVersion } from "../subjects.ts";
import { Refused } from "../turn.ts";

type Stage = "waiting" | "asking" | "ready" | "declined" | "finished" | "failed";
type Link = { todo: number; rev: number; stage: Stage; delivery_id: string; oid: string; candidate_id: string; profile: string;
  effect_id: string | null; state: string; todo_rev: number; question_rev: number; report_by: number | null; reported_at: number | null; known: string };
const proceed = "去核对正式上线范围", decline = "这次不上线";

/** 测试回执只打开普通问题。真正的上线还要从同一版交付走配对设备批准。 */
export class WatchReleases {
  constructor(private readonly core: Core) {
    core.store.run(`create table if not exists watch_releases (
      todo integer primary key, rev integer not null, delivery_id text not null, oid text not null,
      candidate_id text not null, profile text not null, stage text not null, effect_id text unique,
      unique(delivery_id,oid)
    )`);
  }
  bind(todo: number, delivery: string, oid: string | undefined) {
    const target = this.core.effects?.followupTarget(delivery);
    if (!target || target.source.oid !== oid) throw new Refused("请选已经核实推送且能单独上线的同一版");
    if (!this.core.store.run("insert or ignore into watch_releases values (?,1,?,?,?,?,'waiting',null)",
      todo, delivery, target.source.oid, target.source.candidateId, subjectVersion(target.profile))) {
      throw new Refused("这版已有一件等复测的事，请打开原待办");
    }
  }
  private read(where: string, ...values: Array<string | number>) {
    return this.core.store.get<Link>(`select r.*,t.state,t.rev as todo_rev,t.question_rev,t.report_by,t.reported_at,t.known
      from watch_releases r join todos t on t.id=r.todo where ${where}`, ...values);
  }
  byTodo(id: number) { return this.read("r.todo=?", id); }
  bySource(source: EffectSource) { return this.read("r.delivery_id=? and r.oid=?", source.deliveryId, source.oid); }
  byEffect(id: string) { return this.read("r.effect_id=?", id); }
  private active(link: Link) { return link.state === "open" && link.rev === link.todo_rev; }

  evidence(id: number, known: string, pending: boolean, originalReport?: number): boolean {
    const link = this.byTodo(id);
    if (!link) return false;
    if (!this.active(link)) return true;
    const { core } = this, now = core.clock.now();
    if (pending && link.stage === "waiting") {
      if (known !== link.known) core.todos.updateFollowup(id, link.rev, { known });
      return true;
    }
    if (pending) {
      core.store.run("update watch_releases set stage='waiting' where todo=? and rev=?", id, link.rev);
      core.todos.updateFollowup(id, link.rev, { known, next_kind: "wait_for", next_text: "复测确认有变化，先核实",
        question_choices: "[]", question_rev: link.question_rev + 1,
        ...(link.reported_at === null && originalReport !== undefined && originalReport > now ? { report_by: originalReport } : {}) });
      const work = link.effect_id && core.effects?.get(link.effect_id);
      if (work) queueMicrotask(() => { if (!core.dead) void core.pressStop(work.actionRef).catch(() => undefined); });
      core.record("reminder", `T${id} 复测确认有变化，这次先停在核实。`, "跟进");
      return true;
    }
    if (link.stage !== "waiting" || link.effect_id) return true;
    core.store.run("update watch_releases set stage='asking' where todo=? and rev=?", id, link.rev);
    core.todos.updateFollowup(id, link.rev, { known, next_kind: "ask_owner", next_text: `复测已确认，${link.oid.slice(0, 12)} 要不要准备正式上线？`,
      question_choices: JSON.stringify([proceed, decline]), question_rev: link.question_rev + 1,
      ...(link.reported_at === null && link.report_by !== null && now < link.report_by ? { report_by: null } : {}) });
    core.record("system", `T${id} 复测已确认，等你决定这版要不要准备正式上线。`, "跟进");
    return true;
  }

  failed(id: number, rule: FollowupRule) {
    const link = this.byTodo(id);
    if (!link || !this.active(link) || link.stage === "failed") return;
    const { core } = this;
    core.store.run("update watch_releases set stage='failed' where todo=? and rev=?", id, link.rev);
    const work = link.effect_id && core.effects?.get(link.effect_id);
    if (work) queueMicrotask(() => { if (!core.dead) void core.pressStop(work.actionRef).catch(() => undefined); });
    const proposed = !work && core.watches.repairs.propose(id, link.rev, rule);
    const known = proposed ? "复测未通过，等你核对本地补做范围" : "复测未通过，先停下核实";
    core.todos.updateFollowup(id, link.rev, { known, next_kind: "wait_for", next_text: known, next_at: null,
      question_choices: "[]", question_rev: link.question_rev + 1 });
    core.record("reminder", 'T' + id + ' ' + known, "跟进");
  }

  answer(id: number, text: string): boolean {
    const link = this.byTodo(id);
    if (!link) return false;
    if (!this.active(link) || link.stage !== "asking" || text !== proceed && text !== decline) throw new Refused("请在这张卡上选择正式版的下一步");
    const selected = text === proceed, { core } = this;
    core.store.run("update watch_releases set stage=? where todo=? and rev=?", selected ? "ready" : "declined", id, link.rev);
    core.todos.updateFollowup(id, link.rev, { next_kind: selected ? "wait_for" : null,
      next_text: selected ? "在手机或桌宠上打开这版交付，核对并批准正式上线" : null,
      known: selected ? "复测已确认，等配对设备核对并批准正式上线" : "主人决定这次不上线",
      ...(selected ? {} : { state: "done", next_at: null, report_by: null }), question_choices: "[]", question_rev: link.question_rev + 1 });
    return true;
  }

  reset(id: number, rev: number) {
    const link = this.byTodo(id);
    if (!link) return;
    if (link.effect_id) throw new Refused("这版已有正式交付记录，请先核对那次结果");
    this.core.store.run("update watch_releases set rev=?,stage='waiting' where todo=? and rev=?", rev, id, link.rev);
  }

  reason(link: Link, source: EffectSource, profile: ReleaseProfile, effect?: string): string | undefined {
    if (!this.active(link) || link.candidate_id !== source.candidateId || link.profile !== subjectVersion(profile)) return "复测事项、待上线版本或环境已经变了";
    if (link.stage === "waiting") return "这版还在等复测确认";
    if (link.stage !== "ready") return "这版还要主人先决定是否准备正式上线";
    if (effect && link.effect_id !== effect) return "这次批准没有关联原复测事项";
  }
  attach(link: Link, effect: string) {
    if (!this.core.store.run("update watch_releases set effect_id=? where todo=? and rev=? and stage='ready' and effect_id is null",
      effect, link.todo, link.rev)) throw new Refused("这版的复测或上线安排已变");
  }
  outcome(effect: string, verified: boolean, message: string) {
    const link = this.byEffect(effect);
    if (!link || !this.active(link) || link.stage !== "ready") return;
    if (verified) this.core.store.run("update watch_releases set stage='finished' where effect_id=?", effect);
    this.core.todos.updateFollowup(link.todo, link.rev, { known: message,
      ...(verified ? { state: "done", next_kind: null, next_at: null, report_by: null, next_text: null }
        : { next_kind: "wait_for", next_text: "这次正式上线没有核实完成，请查看交付回执" }) });
  }
}
