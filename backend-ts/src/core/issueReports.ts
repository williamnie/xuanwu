import { announced, announcedKey, deferredDiagnosis, inspectDiagnosis, resumeDiagnosis, scheduleDiagnosis } from "./packages/issues/diagnosis.ts";
import { skippedReport } from "./toolLog.ts";
import { businessStatus } from "./collaboration/commands.ts";
import type { Cause } from "./gateRows.ts";
import { requestOf, type ChangeRow } from "./packages/delivery/changeRow.ts";
import type { Reviewed } from "./packages/delivery/reviewLoop.ts";
import type { Core } from "./core.ts";
import { stamp } from "./clock.ts";
import { issueReview, requestReview, type Mail } from "./inbox.ts";
import { Refused, type Turn } from "./turn.ts";
import { subjectVersion } from "./subjects.ts";
import { STATUS, type Issue } from "./packages/issues/book.ts";
import { reportFacts } from "./packages/delivery/reportFacts.ts";

const checkAgain = "看板或交付记录变了，请用 check_issue_reports 重新核对后再说";
const scheduledId = (mail: Mail) => issueReview(mail) ? Number(mail.key!.split(":")[1]) : undefined;
const decisionKey = (turn: Turn, id: number) => `issue-told:${turn.mails[0].id}:${id}`;
type Checked = Map<number, { version: string; result: string }>;

/** 只留要回看的单号和时间。复查信与普通信共用重启恢复、主人打断和重试逻辑。 */
export class IssueReports {
  constructor(private readonly core: Core) {}
  private readonly conflicts = new WeakMap<Turn, number>();
  private readonly checked = new WeakMap<Turn, Checked>();
  private readonly awaiting = new WeakSet<Turn>();
  private readonly origin = new WeakMap<Turn, number>();

  private find(ref: string | number) {
    return this.core.packages.find(p => p.reportIssue)?.reportIssue?.(ref);
  }

  // 只从程序留的编号认任务，不从代码助手写的正文里猜。
  private source(mail: Mail) {
    if (mail.who !== "result") return;
    const { store, changes } = this.core;
    // 关联待办的单张结单信兼作原请求复查。多张合并的信不能任选一张作回复依据。
    if (mail.channel === "看板" && mail.todo) {
      const closed = /^issue-concluded:(\d+):(\d+)\.(\d+)\.(\d+)$/.exec(mail.key ?? "");
      if (!closed || Number(closed[1]) !== mail.todo) return;
      const one = this.find(Number(closed[2]));
      if (!one?.job || one.status !== "done" || one.rev !== Number(closed[3]) ||
          one.deliveryId && one.deliveryVersion !== Number(closed[4])) return;
      const id = Number(one.job.slice(1));
      if (this.core.jobs.row(id)?.todo === mail.todo && this.core.requester.hasJob(id)) return one.id;
    }
    const job = /^活 (J\d+)$/.exec(mail.name)?.[1];
    if (job && mail.channel === "code") {
      const known = changes?.forJob(Number(job.slice(1)))?.issue?.id;
      if (known) return known;
      const attempt = /^change(?:-review|-result)?:([^:]+)/.exec(mail.key ?? "")?.[1];
      if (attempt && changes) {
        const old = store.get<{ issue: number }>(`select json_extract(d.request_json,'$.issue.id') issue
          from deliveries d join delivery_attempts a on d.delivery_id=a.delivery_id and d.rev=a.rev
          where d.kind='change' and a.attempt_id=? and a.job_ref=? and d.source_key glob 'change:issue:*'`, attempt, job);
        if (old?.issue) return old.issue;
      }
      return this.find(job)?.id;
    }
    if (job && mail.channel === "code_look") {
      const saved = store.get("select status from journal where kind='mark' and text=?", "issue-review:" + job);
      if (saved) return Number(saved.status);
    }
    const id = this.effectJob(mail);
    return id && (changes?.forJob(id)?.issue?.id ?? this.find("J" + id)?.id);
  }

  checkedJob(attempt: string) {
    const row = this.core.store.get("select job_id from deliveries where kind='change' and attempt_id=?", attempt);
    if (!row) return;
    const job = "J" + row.job_id;
    return { job, issue: this.find(job)?.id };
  }

  effectJob(mail: Mail): number | undefined {
    const { store, changes, effects } = this.core;
    if (!changes || mail.channel !== "程序") return;
    const effect = /^effect:([^:]+):final$/.exec(mail.key ?? "")?.[1];
    const held = /^effect-held:(.+)$/.exec(mail.key ?? "")?.[1];
    const row = effect && effects ? store.get("select delivery_id from delivery_effects where effect_id=?", effect)
      : held ? store.get("select delivery_id from delivery_candidates where candidate_id=?", held) : undefined;
    return row && changes.currentJob(row.delivery_id);
  }

  due(turn: Turn) { return [...new Set(turn.mails.map(scheduledId).filter((id): id is number => !!id))]; }

  jobOf(id: number) {
    const issue = this.find(id);
    if (issue?.job && !["triage", "queued", "cancelled"].includes(issue.status)) return Number(issue.job.slice(1));
  }

  current(turn: Turn): number | undefined {
    if (turn.from !== "result" || turn.mails.length !== 1) return;
    const id = this.origin.get(turn) ?? this.source(turn.mails[0]);
    if (id) this.origin.set(turn, id);
    return id;
  }

  applies(turn: Turn) { return !!this.current(turn) || turn.mails.some(issueReview); }

  /** 一张已核实的原卡才能成为选择依据。题目的具体差异由负责出题的入口继续绑定。 */
  question(turn: Turn, given?: number[]) {
    const current = this.current(turn), due = this.due(turn);
    if (!current && !due.length && !given) return;
    const id = current ?? (given?.length === 1 && due.includes(given[0]) ? given[0] : due.length === 1 ? due[0] : undefined);
    if (turn.void || turn.job || !id || given && (given.length !== 1 || given[0] !== id))
      throw new Refused("只能就当前这张看板任务请主人决定，不能混入其他任务");
    const one = this.find(id);
    const ref = current && /^活 (J\d+)$/.exec(turn.mails[0].name)?.[1];
    const old = this.checked.get(turn)?.get(id);
    if (!one || !one.job || ["triage", "queued", "cancelled"].includes(one.status) ||
      one.nodded !== null && one.rev !== one.nodded || ref && turn.mails[0].channel === "code" && ref !== one.job ||
      old && old.version !== this.version(one))
      throw new Refused("原任务或范围已变，不能沿用旧问题");
    const change = this.core.changes?.forJob(Number(one.job.slice(1)));
    if (change && (change.deliveryId !== one.deliveryId || change.issue &&
      (change.issue.rev !== one.rev || change.issue.id !== id || change.issue.act !== one.act)))
      throw new Refused("交付和原任务对不上");
    const stop = (change?.verdict as Reviewed | undefined)?.diagnosis;
    if (change && (["preparing", "editing", "capturing", "verifying", "reviewing"].includes(change.phase) ||
      change.verdict?.awaitingReview || stop && deferredDiagnosis(this.core, id, stop)))
      throw new Refused("还在自动处理，先核实缺项，不需要主人重复选择");
    return { id, rev: one.rev, stopped: stop?.next && stop.attemptId, scope: subjectVersion(["issue", id, one.rev, one.machine, one.project, one.then, one.todo]) };
  }

  private grant(one: Issue) {
    if (!one.act || !/^A[1-9]\d*$/.test(one.act)) return;
    const row = this.core.gate.row(Number(one.act.slice(1)));
    if (!row || row.state !== "done" || !["move_issue", "job_code"].includes(row.action)) return;
    const cause = JSON.parse(row.cause) as Cause;
    const args = JSON.parse(row.args);
    if (row.action === "move_issue" && (args.to !== "queued" || !args.issues?.includes(one.id))) return;
    return { cause, ids: row.action === "move_issue" ? args.issues as number[] : [one.id], note: cause.hand ? args.note : undefined };
  }

  /** 只认本人发来的独立指令及本人在看板的操作。正文、外来来信、执行器回执都不算订阅。 */
  private subscribed(one: Issue) {
    const id = String(one.id);
    const target = "(?:issue\\s*#?\\s*|#)" + id + "(?!\\d)";
    const rule = "(?:每轮|每次)(?:都)?(?:通知我|汇报|告诉我)(?:进度)?";
    const on = new RegExp("^(?:" + target + "[，,\\s]*" + rule + "|" + rule + "[，,\\s]*" + target + ")[。！!]?$", "i");
    const off = new RegExp("^(?:" + target + "[，,\\s]*(?:不用|不再|取消|别)(?:每轮)?汇报|(?:不用|不再|取消|别)(?:每轮)?汇报\\s*" + target + ")\\s*(?:进度)?[。！!]?$", "i");
    const grant = this.grant(one);
    const owner = this.core.store.all<{ body: string }>(`select body from inbox where who='owner' and received_at>=?
      and (note is null or note not like '主人回答待办%') and files='[]' and length(body)<=100
      and instr(body,?)>0 and (body like '%汇报%' or body like '%通知我%' or body like '%告诉我%') order by id desc`, one.created, id);
    for (const { body } of owner) {
      if (off.test(body.trim())) return false;
      if (on.test(body.trim())) return true;
    }
    const words = grant?.cause.from === "owner" ? grant.note ?? grant.cause.words : "";
    return /(?:^|[，。,；;\s])每(?:轮|次)(?:都)?(?:汇报|通知我|告诉我)(?:进度)?(?:$|[，。,；;\s])/.test(words);
  }

  /** 只在一次已批准派单内合并。不接收看板正文里的批次声明，也不合并各自需要回复的请求。 */
  private batch(one: Issue) {
    const grant = this.grant(one);
    if (!grant || grant.ids.length < 2 || !grant.cause.byOwner || this.subscribed(one)) return [];
    const siblings = grant.ids.map(id => this.find(id)).filter((s): s is Issue => !!s &&
      s.act === one.act && s.rev === s.nodded && s.todo === one.todo && (!s.job || !this.core.requester.hasJob(Number(s.job.slice(1)))));
    return siblings.some(s => s.id === one.id) && siblings.length > 1 ? siblings : [];
  }

  private group(id: number) {
    const one = this.find(id);
    if (!one || one.status !== "done") return [id];
    const all = this.batch(one);
    return all.length && all.every(row => row.status === "done") ? all.map(row => row.id) : [id];
  }

  private pending() {
    return this.core.store.all<Mail>("select * from inbox where state in ('scheduled','new','taken') and who='self' and channel='看板' and key like 'issue-report:%' order by said_at,id");
  }
  private available(turn: Turn) {
    const ids = new Set<number>();
    const current = this.current(turn);
    if (current) for (const id of this.group(current)) ids.add(id);
    if (current || turn.mails.some(issueReview)) {
      for (const mail of this.pending()) {
        if (!requestReview(mail) && !mail.key?.includes(":diagnose-") || turn.mails.some(one => one.id === mail.id)) ids.add(scheduledId(mail)!);
      }
    }
    return ids;
  }
  private decided(turn: Turn, id: number) {
    return !!this.core.store.get("select 1 from journal where kind='mark' and text=?", decisionKey(turn, id));
  }

  context(turn: Turn): string[] {
    if (!this.applies(turn)) return [];
    // 只有下一次请求模型时，核对结果才进入它的上下文。同批工具调用里写好的话还没看过结果。
    this.awaiting.delete(turn);
    const current = this.current(turn);
    const rows = this.pending().filter(mail => !requestReview(mail) && !mail.key?.includes(":diagnose-") || turn.mails.some(one => one.id === mail.id)).map(mail => {
      const id = scheduledId(mail)!, one = this.find(id);
      const info = one ? `${one.project}｜${one.title}｜${STATUS[one.status]}` : "看板暂时不可用";
      return `Issue #${id} ${info}（${stamp(mail.said_at)} 再看）`;
    });
    return [
      "【看板汇报】先验收。返工、补验和普通等待只更新原卡，不用主动汇报或询问；同批任务做完再汇总。主人明确订阅、确有紧急风险或必须本人决定时单独处理。",
      ...(current ? [`本次回信：Issue #${current}${this.decided(turn, current) ? "（已安排过，不要重复）" : ""}`] : []),
      ...rows,
      "要说时先 check_issue_reports 查选中的单，读完结果再单独调用 tell_owner，用同一组 issues 写一句自然的结果。要再等就 when=later 加 at；不说就 skip。别人委托的事也要判断是否回话，拟稿时只带对应的一单。到点未再安排的就此结束。真正要主人点头或选择的仍用原来的操作。",
    ];
  }

  private select(turn: Turn, given?: number[]) {
    const current = this.current(turn);
    const due = this.due(turn);
    const ids = [...new Set(given ?? (current ? this.group(current) : due))];
    const available = this.available(turn);
    if (!ids.length || ids.some(id => !available.has(id) || this.decided(turn, id))) throw new Refused("只能选这次的看板任务或还没汇报的单，已处理的不再重复");
    return ids;
  }

  private version(one: Issue) {
    const { changes, effects, store } = this.core;
    const change = changes && one.job ? changes.forJob(Number(one.job.slice(1))) : undefined;
    const shipped = change && effects && store.all("select effect_id,version from delivery_effects where delivery_id=? order by effect_id", change.deliveryId);
    return JSON.stringify([one.rev, one.updated, one.status, one.job, one.deliveryId, change?.version, change?.attemptId, shipped, this.risk(one), this.subscribed(one)]);
  }

  async check(turn: Turn, given?: number[], signal?: AbortSignal) {
    return this.inspect(turn, given, signal, false);
  }

  private async inspect(turn: Turn, given: number[] | undefined, signal: AbortSignal | undefined, retried: boolean): Promise<string> {
    this.checked.delete(turn);
    const ids = this.select(turn, given);
    const checked: Checked = new Map(), lines: string[] = [];
    for (const id of ids) {
      const one = this.find(id);
      if (!one) throw new Refused("暂时读不到看板，不能确认，稍后再看");
      const version = this.version(one);
      const change = one.job ? this.core.changes?.forJob(Number(one.job.slice(1))) : undefined;
      // 改写、撤回或重排时看板可能仍留着上次派活的编号。
      const old = !!one.job && (["triage", "queued", "cancelled"].includes(one.status) ||
        one.nodded !== null && one.nodded !== one.rev || change && (change.deliveryId !== one.deliveryId ||
        change.issue && (change.issue.id !== id || change.issue.rev !== one.rev || change.issue.act !== one.act)));
      const facts = old ? "前一版的验收和交付不能证明本版已完成。" : one.job && await reportFacts(this.core, one.job, signal);
      if (turn.void || this.core.dead || signal?.aborted) throw new Refused("本次核对已取消");
      const diagnosis = !old && inspectDiagnosis(this.core, turn, one);
      if (diagnosis) lines.push(diagnosis);
      const risk = this.risk(one);
      const progress = one.status === "doing" && this.subscribed(one);
      const result = subjectVersion([id, one.rev, one.status, one.then, one.project, one.machine, change?.phase, change?.candidate?.head,
        change?.verdict?.reviewDecision?.action, facts, risk, progress ? change?.attemptId ?? one.job : null]);
      checked.set(id, { version, result });
      if (risk) lines.push("需要立即核实的风险：" + risk);
      lines.push(`Issue #${id} ${one.title}｜${one.project}｜看板：${STATUS[one.status]}｜${stamp(one.updated)}`,
        ...(one.note && !old ? ["看板当时的备注（仅供参考）：" + one.note.slice(0, 500)] : []),
        facts || "本次没有核实到远端、发布或实测记录。");
    }
    if (this.changed(ids, checked)) {
      if (retried) return this.backoff(turn, ids);
      return this.inspect(turn, given, signal, true);
    }
    if (retried) lines.unshift("状态已更新，已重核。");
    this.checked.set(turn, checked);
    this.awaiting.add(turn);
    return [...lines, "只按本次核实的事实说，不能根据旧备注推断现在已推、未推、已上线、未上线或实测通过。没有必要也可以不说。"].join("\n");
  }

  private changed(ids: number[], checked?: Checked) {
    for (const id of ids) {
      if (!checked?.has(id)) throw new Refused("汇报前先用 check_issue_reports 核对所选任务的最新状态");
      const one = this.find(id);
      if (!one) throw new Refused("暂时读不到原任务，不能确认，请稍后再查");
      if (this.version(one) !== checked.get(id)!.version) return true;
    }
    return false;
  }

  private risk(one: Issue) {
    if (!one.job || !this.core.changes) return;
    const job = Number(one.job.slice(1));
    const status = businessStatus(this.core, job);
    const view = this.core.changes.forJob(job);
    if (status && view && ["push", "deploy"].includes(view.limit) && ["editing", "unknown"].includes(view.phase)) return status;
    if (view?.candidate?.outbound === "changed" && !["push", "deploy"].includes(view.limit)) return "未获授权的推送，需核对远端影响";
  }

  private backoff(turn: Turn, ids: number[]): never {
    const later = () => {
      if (this.core.dead || turn.void) return;
      for (const id of ids) if (!this.deferred(id)) this.schedule(id, this.core.clock.now() + 60_000);
    };
    // 调用方可能还在待回滚的写入事务中，另排的唤醒不能跟着旧草稿回滚。
    if (this.core.store.sqlite.inTransaction) queueMicrotask(later);
    else later();
    this.checked.delete(turn);
    throw new Refused("连续核对时状态仍在变化，已安排稍后重查，原稿未发");
  }

  /** 还在自动处理的，没有要主人管的。 */
  private busy(one: Issue) {
    const current = one.job && this.core.changes?.forJob(Number(one.job.slice(1)));
    const active = current && ["preparing", "editing", "capturing", "checking", "verifying", "reviewing"].includes(current.phase);
    const stop = current ? (current.verdict as Reviewed | undefined)?.diagnosis : undefined;
    if (stop?.next && (deferredDiagnosis(this.core, one.id, stop) || announced(this.core, stop.attemptId))) return "已保留反例，等待新的证据或范围变化，未打扰主人";
    if (active || one.status === "doing" && !current || one.status === "queued") return "正在自动跟进，只更新原卡，不打扰主人";
  }

  /** 干活的停下来带回了问题：卡住时来的信，或者这一轮什么都没改、没有东西可验。有改动的先验收。 */
  private handedBack(turn: Turn, one: Issue) {
    if (turn.mails.some(mail => mail.key?.startsWith("job-note:"))) return true;
    const job = Number(one.job?.slice(1)), change = this.core.changes?.forJob(job), made = change?.candidate;
    if (!change) return !!one.job && this.core.jobs.row(job)?.state !== "running";
    return change.phase === "checking" && !change.verdict?.awaitingReview && !!made && made.outbound !== "changed" &&
      !made.commits?.length && !made.leftovers?.length && !made.missing?.length;
  }

  /** 请主人回答或点头，也先看这张单停下来没有。换个说法不能绕开。说过结果不挡真正的问题，紧急风险照说。 */
  asking(turn: Turn, given?: number[], choosing = false) {
    const current = this.current(turn), known = this.available(turn);
    const ids = [...new Set(given ?? (current ? [current] : this.due(turn)))];
    if (!ids.length || ids.some(id => !known.has(id))) throw new Refused("只能就这次的看板任务请主人决定");
    for (const id of ids) {
      const one = this.find(id);
      if (!one) throw new Refused("暂时读不到原任务，不能确认，请稍后再查");
      const busy = !this.risk(one) && (choosing || !this.subscribed(one)) && !(current === id && this.handedBack(turn, one)) && this.busy(one);
      if (busy) { skippedReport(turn); return busy; }
    }
  }

  /** 写入前复核一次。旧草稿和附带动作一起作废，真实拒绝仍交给原工具记录。 */
  guard(turn: Turn, given?: number[], draft = false) {
    const checked = this.checked.get(turn);
    const ids = this.select(turn, given ?? (checked ? [...checked.keys()] : undefined));
    if (this.awaiting.has(turn)) throw new Refused("先看完刚才核对的结果，再按最新情况决定怎么说");
    const skip = (text: string) => {
      this.checked.delete(turn);
      skippedReport(turn);
      return text;
    };
    if (this.changed(ids, checked)) {
      const count = (this.conflicts.get(turn) ?? 0) + 1;
      this.conflicts.set(turn, count);
      if (count > 2) return this.backoff(turn, ids);
      return skip("状态已更新，已重核。原稿未发。" + checkAgain);
    }
    for (const id of ids) {
      const one = this.find(id)!;
      if (!draft && !this.risk(one) && !this.subscribed(one)) {
        const busy = this.busy(one);
        if (busy) return skip(busy);
        if (one.status === "done" && this.batch(one).some(other => ["queued", "doing"].includes(other.status)))
          return skip("同批任务还在做，做完再汇总");
      }
      const last = this.core.store.get("select status from journal where kind='mark' and text=? order by id desc limit 1", "issue-sent:" + id);
      if (last?.status === checked!.get(id)!.result) return skip(`Issue #${id} 的结果已说过，略过它，只说有变化的`);
    }
  }

  /** 与本轮停止结论一起提交。到点只核实是否有新证据，不能直接重派上次的补做。 */
  diagnosis(row: ChangeRow, verdict: Reviewed) {
    const issue = requestOf(row).issue, next = verdict.diagnosis;
    if (issue && next?.next) scheduleDiagnosis(this.core, issue.id, issue.rev, next);
  }

  contractUpdated(id: number) {
    const card = this.find(id);
    if (!card?.job || card.status !== "needs_user") return;
    const view = this.core.changes?.forJob(Number(card.job.slice(1)));
    const stop = (view?.verdict as Reviewed | undefined)?.diagnosis;
    if (stop?.next === "integrate" && view?.issue?.id === id && view.issue.rev === card.rev && view.deliveryId === card.deliveryId)
      scheduleDiagnosis(this.core, id, card.rev, stop, -1);
  }

  resume(turn: Turn, input: unknown) {
    const checked = this.checked.get(turn);
    if (!checked || this.awaiting.has(turn) || checked.size !== 1 || this.changed([...checked.keys()], checked))
      throw new Refused("请先逐单核对诊断证据和最新原卡");
    const card = this.find([...checked.keys()][0]);
    if (!card) throw new Refused("没有可复核的原卡");
    const answer = resumeDiagnosis(this.core, turn, input, card);
    this.checked.delete(turn);
    return answer;
  }

  deferred(id: number) {
    return !!this.core.store.get("select 1 from inbox where state='scheduled' and key like ?", `issue-report:${id}:%`);
  }
  private schedule(id: number, at: number) {
    const job = this.jobOf(id);
    const separate = job && this.core.requester.hasJob(job);
    const mail = this.core.inbox.put({ who: "self", name: "复查看板", channel: "看板", saidAt: at,
      key: `issue-report:${id}:${separate ? "request-" : ""}${crypto.randomUUID()}`, body: `再看 Issue #${id}。按现在的情况决定，不必一定发消息。` })!;
    this.core.store.run("update inbox set state='scheduled' where id=?", mail);
  }

  /** 和写入对话、写操作记录在同一事务内。到点只是叫醒主脑，不直接放出一句旧话。 */
  decide(turn: Turn, given: number[] | undefined, decision: "now" | "skip" | number, text: string, draft = false) {
    const checked = this.checked.get(turn);
    const ids = this.select(turn, given ?? (checked ? [...checked.keys()] : undefined));
    if (decision === "now") {
      const held = this.guard(turn, ids, draft);
      if (held) return held;
      this.core.record("proactive", text, "看板", turn);
      for (const id of ids) {
        const job = this.jobOf(id);
        const stop = job ? (this.core.changes?.forJob(job)?.verdict as Reviewed | undefined)?.diagnosis : undefined;
        if (stop?.next) this.core.journal.add("mark", { turn: turn.id, text: announcedKey(stop.attemptId), status: "report" });
        this.core.journal.add("mark", { turn: turn.id, text: "issue-sent:" + id, status: checked!.get(id)!.result });
      }
    }
    const old = this.pending().filter(mail => ids.includes(scheduledId(mail)!) && (!mail.key?.includes(":diagnose-") || turn.mails.some(m => m.id === mail.id)));
    this.core.inbox.done(old.map(mail => mail.id));
    for (const id of ids) {
      if (typeof decision === "number") this.schedule(id, decision);
      this.core.journal.add("mark", { turn: turn.id, text: decisionKey(turn, id) });
    }
    this.checked.delete(turn);
    return typeof decision === "number" ? `已安排 ${stamp(decision)} 再看，届时重新决定` : decision === "skip" ? "这次不打扰主人" : "告诉主人：" + text;
  }

  nextAt(): number | undefined {
    if (!this.core.changes && !this.core.packages.some(p => p.reportIssue)) return;
    return this.core.store.get("select min(said_at) at from inbox where state='scheduled'")?.at ?? undefined;
  }
  tick(now: number) {
    if ((this.nextAt() ?? Infinity) <= now) this.core.store.run("update inbox set state='new' where state='scheduled' and said_at<=?", now);
  }

  /** 升级前还没发出的旧稿：只认能通过原始来信对上看板的，其他汇报照旧。 */
  revisitLegacy(now: number) {
    const { store } = this.core;
    for (const row of store.all(`select c.id,j.text cause from conversation c join journal j on j.turn=c.turn and j.kind='turn'
      where c.held=1 and c.how='proactive'`)) {
      const mid = /^#(\d+) [^#]/.exec(row.cause)?.[1];
      const mail = mid && store.get<Mail>("select * from inbox where id=?", Number(mid));
      const id = mail && this.source(mail);
      if (!id) continue;
      store.run("update conversation set held=2 where id=?", row.id);
      if (!this.pending().some(item => scheduledId(item) === id)) this.schedule(id, now);
    }
  }
}
