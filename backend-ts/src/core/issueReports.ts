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
      return changes?.forJob(Number(job.slice(1)))?.issue?.id ?? this.find(job)?.id;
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

  private pending() {
    return this.core.store.all<Mail>("select * from inbox where state in ('scheduled','new','taken') and who='self' and channel='看板' and key like 'issue-report:%' order by said_at,id");
  }
  private available(turn: Turn) {
    const ids = new Set<number>();
    const current = this.current(turn);
    if (current) ids.add(current);
    if (current || turn.mails.some(issueReview)) {
      for (const mail of this.pending()) {
        if (!requestReview(mail) || turn.mails.some(one => one.id === mail.id)) ids.add(scheduledId(mail)!);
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
    const rows = this.pending().filter(mail => !requestReview(mail) || turn.mails.some(one => one.id === mail.id)).map(mail => {
      const id = scheduledId(mail)!, one = this.find(id);
      const info = one ? `${one.project}｜${one.title}｜${STATUS[one.status]}` : "看板暂时不可用";
      return `Issue #${id} ${info}（${stamp(mail.said_at)} 再看）`;
    });
    return [
      "【看板汇报】先处理验收。结合时间、主人习惯、最近说过什么、是否正在等和其他任务进度，自行判断何时说、哪几件合在一起、哪些不用说。夜里普通进展可以等白天。复查时间不是发送时间。",
      ...(current ? [`本次回信：Issue #${current}${this.decided(turn, current) ? "（已安排过，不要重复）" : ""}`] : []),
      ...rows,
      "要说时先 check_issue_reports 查选中的单，读完结果再单独调用 tell_owner，用同一组 issues 写一句自然的结果。要再等就 when=later 加 at；不说就 skip。别人委托的事也要判断是否回话，拟稿时只带对应的一单。到点未再安排的就此结束。真正要主人点头或选择的仍用原来的操作。",
    ];
  }

  private select(turn: Turn, given?: number[]) {
    const current = this.current(turn);
    const due = this.due(turn);
    const ids = [...new Set(given ?? (current ? [current] : due))];
    const available = this.available(turn);
    if (!ids.length || ids.some(id => !available.has(id) || this.decided(turn, id))) throw new Refused("只能选这次的看板任务或还没汇报的单，已处理的不再重复");
    return ids;
  }

  private version(one: Issue) {
    const { changes, effects, store } = this.core;
    const change = changes && one.job ? changes.forJob(Number(one.job.slice(1))) : undefined;
    const shipped = change && effects && store.all("select effect_id,version from delivery_effects where delivery_id=? order by effect_id", change.deliveryId);
    return JSON.stringify([one.rev, one.updated, one.status, one.job, one.deliveryId, change?.version, change?.attemptId, shipped]);
  }

  async check(turn: Turn, given?: number[], signal?: AbortSignal) {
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
      checked.set(id, { version, result: subjectVersion([version, facts]) });
      lines.push(`Issue #${id} ${one.title}｜${one.project}｜看板：${STATUS[one.status]}｜${stamp(one.updated)}`,
        ...(one.note && !old ? ["看板当时的备注（仅供参考）：" + one.note.slice(0, 500)] : []),
        facts || "本次没有核实到远端、发布或实测记录。");
    }
    this.validate(ids, checked);
    this.checked.set(turn, checked);
    this.awaiting.add(turn);
    return [...lines, "只按本次核实的事实说，不能根据旧备注推断现在已推、未推、已上线、未上线或实测通过。没有必要也可以不说。"].join("\n");
  }

  private validate(ids: number[], checked?: Checked) {
    for (const id of ids) {
      if (!checked?.has(id)) throw new Refused("汇报前先用 check_issue_reports 核对所选任务的最新状态");
      const one = this.find(id);
      if (!one || this.version(one) !== checked.get(id)!.version) throw new Refused(checkAgain);
    }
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
  decide(turn: Turn, given: number[] | undefined, decision: "now" | "skip" | number, text: string) {
    const checked = this.checked.get(turn);
    const ids = this.select(turn, given ?? (checked ? [...checked.keys()] : undefined));
    if (decision === "now") {
      if (this.awaiting.has(turn)) throw new Refused("先看完刚才核对的结果，再按最新情况决定怎么说");
      this.validate(ids, checked);
      for (const id of ids) {
        const last = this.core.store.get("select status from journal where kind='mark' and text=? order by id desc limit 1", "issue-sent:" + id);
        if (last?.status === checked!.get(id)!.result) throw new Refused(`Issue #${id} 的结果已说过，略过它，只说有变化的`);
      }
      this.core.record("proactive", text, "看板", turn);
      for (const id of ids) this.core.journal.add("mark", { turn: turn.id, text: "issue-sent:" + id, status: checked!.get(id)!.result });
    }
    const old = this.pending().filter(mail => ids.includes(scheduledId(mail)!));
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
