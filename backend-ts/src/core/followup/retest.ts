import { Type } from "typebox";
import type { Core } from "../core.ts";
import type { Action } from "../package.ts";
import type { Cause } from "../gateRows.ts";
import type { EffectSource } from "../packages/delivery/effectTypes.ts";
import { subjectVersion } from "../subjects.ts";
import { parseRef, Refused, type Turn } from "../turn.ts";
import type { FollowupRule } from "./watchTypes.ts";

type Repair = { todo: number; rev: number; action_id: number; source: string; instruction: string; delivery: string | null };

export class RetestRepairs {
  constructor(private readonly core: Core) {
    core.store.run(`create table if not exists retest_repairs(
      todo integer, rev integer, action_id integer unique, source text not null, instruction text not null, delivery text unique,
      primary key(todo,rev))`);
  }

  propose(todo: number, rev: number, rule: FollowupRule) {
    const { core } = this, instruction = rule.releaseAfter?.repair;
    if (!instruction || !core.changes || !core.jobs.workers.has("code")) return false;
    const source = this.target(todo, rev);
    if (!source) return false;
    const turn: Turn = { id: core.journal.newTurn("复测未通过，等主人批准本地补做"), from: "result", name: "复测",
      startedAt: core.clock.now(), hand: "跟进", channel: "跟进", todo, mails: [], did: [], tools: 0, followsUp: false };
    core.gate.requestLinked("watch_repair", { todo, rev }, turn, action => {
      core.store.run("insert into retest_repairs values (?,?,?,?,?,null)", todo, rev, action, subjectVersion(source), instruction);
    });
    return true;
  }

  private target(todo: number, rev: number) {
    const { core } = this, link = core.watches.releases.byTodo(todo);
    if (!link || link.state !== "open" || link.stage !== "failed" || link.rev !== rev || link.todo_rev !== rev || link.effect_id) return;
    if (core.gate.grants().some(one => one.state === "on" && one.kind === "ban" && ["job_code", "move_issue", "watch_repair"].includes(one.action))) return;
    const target = core.effects?.followupTarget(link.delivery_id);
    if (target?.source.oid === link.oid && target.source.candidateId === link.candidate_id && subjectVersion(target.profile) === link.profile) return target.source;
  }

  private row(todo: number, rev: number) {
    return this.core.store.get<Repair>("select * from retest_repairs where todo=? and rev=?", todo, rev);
  }

  active(todo: number, rev: number, id: number, source: EffectSource) {
    const { core } = this, action = core.gate.row(id), row = this.row(todo, rev);
    if (!row || action?.action !== "watch_repair" || action.todo !== todo || row.action_id !== id || !["started", "done"].includes(action.state)) return false;
    const cause = JSON.parse(action.cause) as Cause, device = cause.approvedDevice;
    const target = this.target(todo, rev);
    return !!device && !!cause.approved && !!core.options.effects?.trusted(device) && !!target &&
      row.source === subjectVersion(source) && row.source === subjectVersion(target);
  }

  action(): Action {
    return {
      name: "watch_repair", level: "change", description: "复测未通过，申请本地补做", params: Type.Object({ todo: Type.Integer(), rev: Type.Integer() }),
      offered: () => false, deviceApproval: true, confirmEach: true, about: ({ todo }) => String(todo),
      preview: ({ todo, rev }) => {
        const source = this.target(todo, rev), row = this.row(todo, rev);
        return source && row ? `T${todo} 复测未通过，只让原作者在本地补做。\n${source.repository.root} · ${source.repository.branch} · ${source.oid}\n${row.instruction}\n不提交、不推送、不上线。` : "原复测范围已变";
      },
      run: async ({ todo, rev }, act) => {
        const { core } = this, id = parseRef(act)?.id, source = this.target(todo, rev), row = this.row(todo, rev);
        if (!source || !id || !row || row.delivery || !core.changes || !this.active(todo, rev, id, source)) {
          return { ok: false, text: "复测版本或批准已变，未开始补做" };
        }
        return core.store.tx(() => {
          const delivery = core.changes!.openRetest(todo, rev, id, row.instruction, source);
          core.store.run("update retest_repairs set delivery=? where action_id=?", delivery, id);
          core.todos.updateFollowup(todo, rev, { known: "原作者正在本地补做", next_kind: "do_now", next_text: "按新改动重新验收" });
          return { ok: true, text: "已登记本地补做，修完重新核对" };
        });
      },
    };
  }

  finish(delivery: string, passed: boolean, reason: string) {
    const row = this.core.store.get<Repair>("select * from retest_repairs where delivery=?", delivery);
    if (!row) return;
    this.core.todos.updateFollowup(row.todo, row.rev, { next_kind: "wait_for", next_text: "等你确认下一版的复测安排",
      known: passed ? "本地补做已验收，等新版复测。旧版不会上线。" : "本地补做没能验收：" + reason });
  }
}

export function checkRepairWords(rule: FollowupRule, words: string) {
  const repair = rule.releaseAfter?.repair;
  if (repair !== undefined && (!repair.trim() || !words.includes(repair) || !/修|改/.test(repair) ||
    /不要修|别修|不许改|只看|不要改|别改/.test(words) || /提交|推送|上线|部署|发布|发版|\bgit\b/i.test(repair))) {
    throw new Refused("请用主人这次的原话指定只在本地补做的内容");
  }
}

// 只认完整单句和唯一的版本。引用、疑问、推测和附加指令都不能变成复测结论。
const fullId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;
export function retestReply(body: string, version?: string) {
  const given = body.match(/[a-f0-9]{40,}/gi) ?? [];
  if (given.length > 1 || given.some(id => !fullId.test(id) || version && version !== id.toLowerCase())) return;
  const oid = given[0]?.toLowerCase() ?? version;
  if (!oid || !fullId.test(oid)) return;
  const message = (given.length ? body.replace(given[0], "◇") : body).replace(/\s+/g, "").replace(/[。！!]+$/, "");
  const tried = /^(?:我|我们)?(?:已经|刚刚|刚)?(?:试过|测过|试了|测了|验证过|复测过|复测了)(?:了)?(?:版本)?◇?[，,、。]?(?:没有问题|没问题|通过了?|正常|好了|不行|没通过|还是不行|还有问题|仍有问题)(?:了)?$/;
  const verdict = /^(?:(?:版本|复测版本|提交)[:：]?)?◇?[，,：:]?(?:我|我们)?(?:已经|刚)?(?:测试|复测|验证)(?:已)?(?:通过|没通过|不通过|未通过|失败)(?:了)?$/;
  const after = /^◇(?:这个版本|这版)?[，,]?(?:我|我们)?(?:已|已经)?(?:试过|测过|复测过)(?:了)?[，,。]?(?:没问题|通过|正常|还是不行|还有问题)(?:了)?$/;
  if (!tried.test(message) && !verdict.test(message) && !after.test(message)) return;
  return { oid, failed: /没通过|未通过|不通过|不行|有问题|失败/.test(message.replace("没有问题", "")) };
}
