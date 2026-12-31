import { nextCommitmentAt } from "../perception/commitments/index.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { AppWatchSummary } from "../../app/appSubjectsContract.ts";
import { MINUTE } from "../clock.ts";
import type { Core } from "../core.ts";
import { subjectVersion } from "../subjects.ts";
import { Refused, type Turn } from "../turn.ts";
import { dayAt, validDay } from "./time.ts";
import { firstSlot, nextSlot } from "./watchPeriods.ts";
import { todoVersion } from "./todos.ts";
import { todoIntent } from "./todoStore.ts";
import { RetestRepairs, checkRepairWords, retestReply } from "./retest.ts";
import { WatchReleases } from "./watchReleases.ts";
import type { FollowupRule, ReadWatchPage, WatchRecord, WatchSource } from "./watchTypes.ts";

type WatchRule = FollowupRule & { v: 1; since: number; words: string; healthSources?: string[] };
type Row = { id: number; rev: number; version: number; title: string; state: string; who: string; watch_mode: AppWatchSummary["mode"]; watch_rule: string;
  period_key: string | null; next_at: number | null; report_by: number | null; reported_at: number | null; known: string };
type SourceRow = { todo: number; rev: number; source_key: string; label: string; cursor: string | null;
  last_try_at: number | null; last_ok_at: number | null; error: string | null; scan_no: number; failure_count: number };
type Evidence = { criterion?: string; value?: string; ref: string; observedAt: number; source: string };
type Health = { status: "healthy" | "fault"; last_at: number; cycle: number };
type EventRow = { event_key: string; evidence: string; fact_key: string | null; applied_at: number | null };
const intervalOf = (rule: FollowupRule) => (rule.intervalMinutes ?? 10) * MINUTE;
function validInterval(minutes: number) {
  if (!Number.isSafeInteger(minutes) || minutes < 10 || minutes > 525600) throw new Refused("补查间隔请填 10 到 525600 分钟");
}
const versionOf = (row: Row) => todoVersion(row.id, row.rev, row.version);
const ruleOf = (row: Row) => JSON.parse(row.watch_rule) as WatchRule;
const compact = (text: string, limit: number) => redactSensitiveText(text).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
const statement = (text: string) => text.trim().normalize("NFC");
const versionLine = /^(?:复测版本|版本|提交|version|commit)[ \t]*[:：][ \t]*([a-f0-9]{40}|[a-f0-9]{64})[ \t]*\r?\n/i;
const idOf = (key: string) => Number(/^todo:([1-9]\d{0,15})$/.exec(key)?.[1]) || undefined;

/** 业务事实单独关联事项。当下收到的和后来补查的原信按同一编号认领。 */
export class WatchEvents {
  readonly repairs: RetestRepairs;
  readonly releases: WatchReleases;
  private readonly reading = new Map<string, { todo: number; abort: AbortController }>();
  private readonly checking = new Set<string>();
  constructor(private readonly core: Core) {
    this.repairs = new RetestRepairs(core);
    this.releases = new WatchReleases(core);
    core.store.sqlite.run(`
      create table if not exists todo_sources (
        todo integer not null, rev integer not null, source_key text not null, cursor text, last_try_at integer,
        last_ok_at integer, error text, scan_no integer not null default 0, primary key(todo,rev,source_key)
      );
      create index if not exists todo_sources_key on todo_sources(source_key,todo,rev);
      create table if not exists todo_events (
        todo integer not null, rev integer not null, event_key text not null, fact_key text, source_key text not null,
        evidence text not null, seen_at integer not null, applied_at integer, primary key(todo,rev,event_key)
      );
      create unique index if not exists todo_events_fact on todo_events(todo,rev,fact_key) where applied_at is not null and fact_key is not null;
      create table if not exists watch_health (
        todo integer not null, rev integer not null, status text not null, last_at integer not null, cycle integer not null, primary key(todo,rev)
      );
      create table if not exists watch_periods (
        todo integer not null, rev integer not null, period text not null, opened_at integer not null, completed_at integer, primary key(todo,rev,period)
      );
      create table if not exists watch_checks (
        todo integer not null, rev integer not null, requested_at integer not null, period text not null default '',
        generation integer not null default 1, primary key(todo,rev)
      );
    `);
    if (!core.store.get("select 1 from pragma_table_info('todo_sources') where name='failure_count'")) {
      core.store.run("alter table todo_sources add column failure_count integer not null default 0");
    }
    if (!core.store.get("select 1 from pragma_table_info('todo_sources') where name='label'")) {
      core.store.run("alter table todo_sources add column label text not null default '原来源'");
    }
    core.store.tx(() => {
      if (!core.store.get("select 1 from pragma_table_info('watch_checks') where name='period'")) {
        core.store.run("alter table watch_checks add column period text not null default ''");
        core.store.run("alter table watch_checks add column generation integer not null default 1");
        core.store.run("update watch_checks set period=coalesce((select period_key from todos where id=watch_checks.todo and rev=watch_checks.rev),'')");
      }
    });
  }

  sources(key?: string) {
    return this.core.each(pack => pack.watchSources?.(key)).flat().filter(one => !key || one.key === key);
  }
  private source(key: string) {
    const candidates = this.sources(key);
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  open(input: FollowupRule, turn: Turn) {
    const { core } = this, { store, clock } = core, now = clock.now();
    if (turn.from !== "owner" || turn.void || !turn.mails.some(mail => mail.who === "owner")) throw new Refused("要照主人这次交代登记来源和要等的事");
    const intent = todoIntent(store, turn, "watch_followup", { ...input });
    if (intent.prior) return intent.prior;
    const mode = input.mode ?? "once";
    if ((mode === "once" || mode === "reminder") && input.reportBy === undefined || input.reportBy !== undefined && input.reportBy <= now ||
      input.ownerStep && (mode !== "once" || !validDay(input.ownerStep.day))) throw new Refused("请定未来的报告时刻和有效的交付日期");
    if (mode === "reminder" ? input.sourceKeys.length > 0 || input.criteria.length > 0 : !input.sourceKeys.length || mode !== "ongoing" && !input.criteria.length) {
      throw new Refused("请选要跟进的来源与条件，或者只定提醒");
    }
    if ((mode === "periodic") !== !!input.period || (mode === "ongoing") !== !!input.health) throw new Refused("请说清按期查什么，或哪个来源能确认状态");
    const first = input.period && firstSlot(input.period);
    if (first && first.at <= now) throw new Refused("第一期检查已经过了，请定下次时间");
    const sources = input.sourceKeys.map(key => this.source(key));
    if (sources.some(one => !one || one.objectKey && one.objectKey !== input.objectKey)) throw new Refused("现在看不到指定来源，只能另定提醒");
    if (input.intervalMinutes !== undefined) {
      validInterval(input.intervalMinutes);
      if (mode === "periodic" || !sources.some(source => source?.read)) throw new Refused("只有能主动读取的非周期跟进才能调整补查间隔");
    }
    const healthSources = input.health && sources.flatMap(one => one?.read && one.actors.some(actor => actor.key === input.health?.actorKey) ? [one.key] : []);
    if (healthSources && !healthSources.length) {
      throw new Refused("没有能核实故障和恢复的只读来源");
    }
    if (new Set(input.criteria.map(one => one.id)).size !== input.criteria.length || input.criteria.some(one =>
      !sources.some(source => source?.actors.some(actor => actor.key === one.actorKey)) || one.accepted.some(text => !statement(text)))) {
      throw new Refused("确认人或确认条件还没有核实");
    }
    if (input.draftTemplate && [...input.draftTemplate.matchAll(/\{\{([^{}]+)\}\}/g)].some(match => !input.criteria.some(one => one.id === match[1]))) {
      throw new Refused("草稿里有没登记的待确认字段");
    }
    if (input.releaseAfter && (mode !== "once" || input.ownerStep || input.draftTemplate)) throw new Refused("请把等复测后准备正式版单独登记");
    const words = turn.mails.filter(mail => mail.who === "owner").map(mail => mail.body).join("\n");
    checkRepairWords(input, words);
    const want = mode === "reminder" ? input.waitingFor : `在${sources.map(one => one!.label).join("、")}等${input.waitingFor}`;
    const rule: WatchRule = { ...input, since: now, words: compact(words, 2000), v: 1, healthSources };
    return store.tx(() => {
      const id = core.todos.addFollowup(input.title, want, input.finishWhen, rule,
        first?.at ?? (sources.some(one => one?.read) ? now + intervalOf(rule) : null), input.reportBy ?? null, mode);
      if (rule.releaseAfter) this.releases.bind(id, rule.releaseAfter.deliveryId, rule.targetVersion);
      intent.remember(id);
      for (const source of sources) store.insert("todo_sources", { todo: id, rev: 1, source_key: source!.key, label: source!.label });
      if (mode === "reminder") core.todos.updateFollowup(id, 1, { known: "看不到原来源，只能提醒" });
      else this.updateSummary(this.row(id)!, rule);
      return id;
    });
  }

  setInterval(id: number, minutes: number, turn: Turn) {
    if (turn.from !== "owner" || turn.void || !turn.mails.some(mail => mail.who === "owner")) throw new Refused("只有主人能调整补查间隔");
    validInterval(minutes);
    const { core } = this;
    return core.store.tx(() => {
      const row = this.row(id);
      if (!row || row.state !== "open" || row.who !== "agent" || row.next_at === null ||
        !["once", "ongoing"].includes(row.watch_mode)) throw new Refused("这件事没有可调整的自动补查");
      const rule = ruleOf(row);
      if (rule.intervalMinutes === minutes) return;
      rule.intervalMinutes = minutes;
      if (!core.todos.updateFollowup(id, row.rev, { watch_rule: JSON.stringify(rule), next_at: core.clock.now() + intervalOf(rule) })) {
        throw new Refused("跟进事项已经变了，请重新核对");
      }
      this.warnUnavailable(this.live(id, row.rev));
      core.changed();
    });
  }

  resume(id: number, turn: Turn, reportBy?: number) {
    const { core } = this, row = this.row(id), now = core.clock.now();
    if (!row || row.state !== "stopped") throw new Refused("没有这个已停的跟进事项");
    if (turn.from !== "owner" || !turn.mails.some(mail => mail.who === "owner")) throw new Refused("只有主人说继续才能恢复");
    const last = ruleOf(row), rule: WatchRule = { ...last, since: now, words: compact(core.inbox.words(turn.mails.map(mail => mail.id)), 2000) };
    const sources = rule.sourceKeys.map(key => this.source(key));
    if (sources.some(one => !one)) throw new Refused("现在看不到原来源，等连回后再继续，或者定一个提醒");
    const deadline = reportBy ?? (row.reported_at === null && row.report_by !== null && row.report_by > now ? row.report_by : undefined);
    if (deadline !== undefined && deadline <= now || (row.watch_mode === "once" || row.watch_mode === "reminder") && deadline === undefined) {
      throw new Refused("请给这次继续约一个新的报告时刻");
    }
    const first = rule.period && firstSlot(rule.period);
    const next = rule.period && first ? (first.at > now ? first.at : nextSlot(rule.period, first.day, now).at)
      : sources.some(one => one?.read) ? now + intervalOf(rule) : null;
    return core.store.tx(() => {
      const nextRev = core.todos.resumeFollowup(id, row.rev, { watch_rule: JSON.stringify({ ...rule, reportBy: deadline }), report_by: deadline ?? null,
        next_at: next, next_text: rule.waitingFor, known: row.watch_mode === "reminder" ? "只能提醒" : "已继续，重新等这次开始后的消息" });
      this.releases.reset(id, nextRev);
      for (const source of sources) core.store.insert("todo_sources", { todo: id, rev: nextRev, source_key: source!.key, label: source!.label });
      return id;
    });
  }

  private row(id: number) { return this.core.store.get<Row>("select * from todos where id=? and watch_mode is not null", id); }
  private live(id: number, rev: number) {
    if (this.core.dead) return undefined;
    const row = this.row(id);
    return row?.state === "open" && row.rev === rev ? row : undefined;
  }
  private sourceRow(id: number, rev: number, key: string) {
    return this.core.store.get<SourceRow>("select * from todo_sources where todo=? and rev=? and source_key=?", id, rev, key);
  }
  private sourcesOf(row: Row) {
    return this.core.store.all<SourceRow>("select * from todo_sources where todo=? and rev=? order by source_key", row.id, row.rev);
  }
  private evidence(row: Row) {
    const rows = this.core.store.all<EventRow>(`select event_key,evidence,fact_key,applied_at from todo_events
      where todo=? and rev=? and applied_at is not null
      ${row.watch_mode === "periodic" ? "and json_extract(evidence,'$.period') is ?" : ""} order by seen_at,event_key`,
      row.id, row.rev, ...(row.watch_mode === "periodic" ? [row.period_key] : []));
    return rows.map(one => JSON.parse(one.evidence) as Evidence);
  }
  private progress(row: Row, rule: WatchRule) {
    const evidence = this.evidence(row);
    return rule.criteria.map(criterion => {
      const references = evidence.filter(one => one.criterion === criterion.id);
      const values = new Set(references.map(one => one.value));
      return { criterion, references, conflict: values.size > 1, confirmed: values.size === 1 };
    });
  }
  private draft(rule: WatchRule, progress: ReturnType<WatchEvents["progress"]>) {
    if (!rule.draftTemplate) return undefined;
    const parts = new Map(progress.map(one => {
      const best = one.confirmed ? one.references[0] : undefined;
      return [one.criterion.id, best ? `${best.value}（${best.ref}）` : one.conflict ? "有冲突，待核实" : "待确认"];
    }));
    const waiting = progress.filter(one => !one.confirmed).map(one => one.criterion.label);
    const text = redactSensitiveText(rule.draftTemplate).replace(/\{\{([^{}]+)\}\}/g, (_token, id) => parts.get(id) ?? "待确认");
    return { text: text.slice(0, 8000), waiting };
  }

  /** 调用者可以和原始信箱投递放在同一个短事务内。 */
  receive(records: WatchRecord[]) {
    const store = this.core.store;
    for (const record of records) {
      if (!this.source(record.sourceKey)) continue;
      const rows = store.all<Row>(`
        select t.* from todo_sources s join todos t on t.id=s.todo and t.rev=s.rev
        where s.source_key=? and t.state='open' order by t.id`, record.sourceKey);
      for (const row of rows) {
        const rule = ruleOf(row);
        if (row.watch_mode === "ongoing") {
          if (this.inScope(rule, record) && rule.health?.actorKey === record.actorKey) {
            queueMicrotask(() => { const live = this.live(row.id, row.rev); if (live) this.check(live); });
          }
          continue;
        }
        if (this.record(row, rule, record)) this.updateSummary(row, rule);
      }
    }
  }

  private inScope(rule: WatchRule, record: WatchRecord, version = record.targetVersion) {
    return !record.mine && record.objectKey === rule.objectKey && (rule.targetVersion === undefined || rule.targetVersion === version);
  }

  private record(row: Row, rule: WatchRule, record: WatchRecord) {
    if (!Number.isSafeInteger(record.occurredAt) || record.occurredAt < rule.since || !record.sourceId || record.sourceId.length > 512 || record.revision && record.revision.length > 200) return false;
    if (row.watch_mode === "periodic") {
      const current = this.core.store.get<{ opened_at: number }>("select opened_at from watch_periods where todo=? and rev=? and period=?", row.id, row.rev, row.period_key);
      if (!current || record.occurredAt < current.opened_at || row.next_at !== null && record.occurredAt >= row.next_at) return false;
    }
    const { store, clock } = this.core, at = clock.now();
    const key = subjectVersion([record.sourceKey, record.sourceId, record.revision]);
    if (store.get("select 1 from todo_events where todo=? and rev=? and event_key=?", row.id, row.rev, key)) return false;
    const basis = { source: record.sourceKey, observedAt: record.occurredAt, ref: compact(record.evidenceRef, 400), period: row.period_key };
    const body = record.text.length <= 900 ? statement(record.text) : "";
    const header = rule.targetVersion !== undefined && record.targetVersion === undefined ? versionLine.exec(body) : null;
    const text = header ? statement(body.slice(header[0].length)) : body;
    const version = header?.[1].toLowerCase() ?? record.targetVersion;
    const reply = rule.releaseAfter && text.length <= 800 ? retestReply(text, version) : undefined;
    const valid = text.length <= 800 && this.inScope(rule, record, reply?.oid ?? version);
    const failed = reply?.failed === true;
    const criterion = valid && basis.ref && rule.criteria.find(one => one.actorKey === record.actorKey &&
      (failed || one.accepted.some(value => statement(value) === text || reply && /^(复测|测试|验证)通过$/.test(value))));
    const evidence: Evidence = criterion ? { ...basis, criterion: failed ? "!failed" : criterion.id, value: compact(text, 800) } : basis;
    const fact = criterion ? subjectVersion([row.period_key, record.objectKey, rule.targetVersion, criterion.id, reply ? failed ? "failed" : "passed" : text]) : `ignored/${key}`;
    const duplicate = !!store.get("select 1 from todo_events where todo=? and rev=? and fact_key=? and applied_at is not null", row.id, row.rev, fact);
    store.insert("todo_events", { todo: row.id, rev: row.rev, event_key: key, fact_key: fact, source_key: record.sourceKey, evidence: JSON.stringify(evidence),
      seen_at: at, applied_at: criterion && !duplicate ? at : null });
    return !!criterion && !duplicate;
  }

  private updateSummary(row: Row, rule: WatchRule, healthConflict = false, scanFinished = false) {
    if (row.watch_mode === "ongoing") {
      const health = this.healthOf(row), unavailable = this.sourcesOf(row).some(one => one.error !== null);
      const known = [health ? health.status === "fault" ? "最后核实有故障" : "最后核实正常" : "还没核实状态",
        unavailable ? "有来源暂时查不全" : "", healthConflict ? "各来源给出的状态有冲突" : ""].filter(Boolean).join("。");
      if (known !== row.known) this.core.todos.updateFollowup(row.id, row.rev, { known });
      return;
    }
    const progress = this.progress(row, rule), pending = progress.filter(one => !one.confirmed);
    const good = progress.filter(one => one.confirmed).map(one => `${one.criterion.label}：${one.references[0].value}（${one.references[0].ref}）`);
    const unresolved = pending.map(one => `${one.criterion.label}${one.conflict ? "的确认互相冲突" : ""}`);
    const unavailable = this.sourcesOf(row).filter(one => one.error).map(one => one.label);
    const known = [good.length ? `已确认 ${good.join("、")}` : "", unresolved.length ? `还差 ${unresolved.join("、")}` : "",
      unavailable.length ? `${unavailable.join("、")}暂时查不全` : ""].filter(Boolean).join("。");
    if (rule.releaseAfter && this.evidence(row).some(one => one.criterion === "!failed")) {
      this.releases.failed(row.id, rule);
      return;
    }
    // 分页或多来源尚未读完时，后面仍可能有矛盾的确认。先存依据，不交稿或出上线决定。
    if (!pending.length && row.who !== "owner" && ((!scanFinished && this.checking.has(row.id + "/" + row.rev)) ||
      this.sourcesOf(row).some(one => one.cursor !== null || one.error !== null && one.scan_no > 0))) {
      const progressOnly = "已收到确认，等补查完整再核实";
      if (row.known !== progressOnly) this.core.todos.updateFollowup(row.id, row.rev, { known: progressOnly });
      return;
    }
    if (rule.releaseAfter && this.releases.evidence(row.id, known, pending.length > 0, rule.reportBy)) return;
    if (pending.length) {
      if (row.who === "owner") {
        const { core } = this, now = core.clock.now();
        const deadline = row.reported_at === null && rule.reportBy !== undefined && rule.reportBy > now ? rule.reportBy : row.report_by;
        if (core.todos.updateFollowup(row.id, row.rev, { known, who: "agent", owner_step: null, day: null, report_by: deadline,
          next_at: rule.sourceKeys.some(key => this.source(key)?.read) ? now + intervalOf(rule) : null,
          next_kind: "wait_for", next_text: "有新的冲突，先核实再交回" })) {
          core.record("reminder", `T${row.id} ${row.title}：${unresolved.join("、")}。先别用刚才的草稿，我会继续核实。`, "跟进");
        }
      }
      else if (known !== row.known) this.core.todos.updateFollowup(row.id, row.rev, { known });
      return;
    }
    if (row.watch_mode === "periodic") {
      const now = this.core.clock.now();
      if (this.core.store.run("update watch_periods set completed_at=? where todo=? and rev=? and period=? and completed_at is null",
        now, row.id, row.rev, row.period_key)) this.core.record("system", `${row.period_key} 这一期查完了。\n${good.join("\n")}`, "周期跟进");
      if (known !== row.known) this.core.todos.updateFollowup(row.id, row.rev, { known });
      return;
    }
    if (row.who === "owner") return;
    const draft = this.draft(rule, progress)?.text ?? good.join("\n"), { core } = this;
    const late = row.reported_at === null && row.report_by !== null && core.clock.now() >= row.report_by;
    const note = `T${row.id} 草稿已整理：\n${draft}${rule.ownerStep ? `\n接下来由你做：${rule.ownerStep.title}` : ""}`;
    core.record(late ? "reminder" : "system", late ? `原定报告时间已过。${note}` : note, late ? "承诺报告" : "跟进");
    core.todos.updateFollowup(row.id, row.rev, { known, next_at: null,
      ...(row.reported_at === null && row.report_by !== null && core.clock.now() < row.report_by ? { report_by: null } : {}),
      ...(late ? { reported_at: core.clock.now() } : {}),
      next_kind: null, next_text: null,
      ...(rule.ownerStep ? { who: "owner", day: rule.ownerStep.day, owner_step: JSON.stringify(rule.ownerStep), owner_step_at: core.clock.now() } : { state: "done" }),
    });
  }

  read(key: string) {
    const id = idOf(key), row = id && this.row(id);
    if (!row) return undefined;
    const effective = row.state === "open" ? row : {
      ...row, next_at: null, rev: this.core.store.get<{ rev: number | null }>("select max(rev) as rev from todo_sources where todo=?", row.id)?.rev ?? row.rev,
    };
    const rule = ruleOf(row), fact = this.progress(effective, rule);
    const confirmed = fact.filter(one => one.confirmed).flatMap(one => one.references.slice(0, 1));
    return { subjectKey: key, version: versionOf(row), title: row.title, state: row.state, confirmed, periodKey: row.period_key, health: this.healthOf(effective)?.status,
      draft: this.draft(rule, fact), ownerStep: row.who === "owner" && row.state === "open" ? rule.ownerStep : undefined,
      conflicts: fact.filter(one => one.conflict).map(({ criterion, references }) => ({ criterion: criterion.id, alternatives: references })),
      summary: this.summary(effective, rule, fact),
    };
  }
  summaryFor(id: number): AppWatchSummary | undefined {
    const row = this.row(id);
    if (!row) return undefined;
    const rule = ruleOf(row);
    return this.summary(row, rule, this.progress(row, rule));
  }
  private summary(row: Row, rule: WatchRule, fact: ReturnType<WatchEvents["progress"]>): AppWatchSummary {
    const open = fact.filter(one => !one.confirmed).map(one => one.criterion.label);
    const statuses = this.sourcesOf(row).map(one => {
      const source = this.source(one.source_key);
      return { label: source?.label ?? one.label, lastSuccessAt: one.last_ok_at,
        reason: one.error ?? (!source ? "现在看不到来源" : !source.read ? "只能等新消息，历史记录还查不全" : null) };
    });
    return { mode: row.watch_mode, waitingFor: open.join("、") || rule.waitingFor,
        sourceLabel: statuses.map(one => one.label).join("、"), lastSuccessAt: statuses.length && statuses.every(one => one.lastSuccessAt !== null)
          ? Math.min(...statuses.map(one => one.lastSuccessAt!)) : null, lastObservation: row.known,
        ...(row.next_at !== null && row.watch_mode !== "periodic" ? { intervalMinutes: intervalOf(rule) / MINUTE } : {}),
        nextAt: row.next_at, reportBy: row.report_by, finishWhen: rule.finishWhen,
        unavailableReason: statuses.filter(one => one.reason).map(one => `${one.label}：${one.reason}`).join("；") || undefined, sources: statuses,
    };
  }

  canCheck(key: string, version: string) {
    const id = idOf(key), row = id && this.row(id);
    if (!row || row.state !== "open" || versionOf(row) !== version) throw new Refused("这件事已经变了，请重新打开");
    if (row.watch_mode === "reminder") throw new Refused("现在看不到来源，这件事只会按时提醒");
    return row;
  }
  queue(row: Row) {
    if (!this.live(row.id, row.rev)) return;
    this.core.store.run(`insert into watch_checks(todo,rev,requested_at,period) values (?,?,?,?)
      on conflict(todo,rev) do update set requested_at=excluded.requested_at,period=excluded.period,generation=generation+1
      where watch_checks.period!=excluded.period`, row.id, row.rev, this.core.clock.now(), row.period_key ?? "");
  }

  check(row: Row) {
    this.queue(row);
    this.kick();
  }

  kick() {
    const { store } = this.core;
    if (this.core.dead) return;
    const queued = store.all<{ todo: number; rev: number; period: string; generation: number }>("select * from watch_checks order by requested_at,todo");
    for (const item of queued) {
      if (this.checking.size >= 12) return;
      const row = this.live(item.todo, item.rev), key = `${item.todo}/${item.rev}`;
      if (this.checking.has(key)) continue;
      const discard = () => store.run("delete from watch_checks where todo=? and rev=? and generation=?", item.todo, item.rev, item.generation);
      if (!row || (row.period_key ?? "") !== item.period) { discard(); continue; }
      this.checking.add(key);
      void this.runCheck(row).finally(() => {
        this.checking.delete(key);
        if (this.core.dead) return;
        discard();
        this.kick();
        this.core.changed();
      });
    }
  }

  private async runCheck(row: Row) {
    if (!this.live(row.id, row.rev)) return;
    const rule = ruleOf(row);
    const frames = await Promise.all(this.sourcesOf(row).map(async item => {
      const source = this.source(item.source_key);
      const key = `${row.id}/${row.rev}/${item.source_key}`;
      if (this.reading.has(key)) return;
      if (!source?.read) {
        this.core.store.run("update todo_sources set error=? where todo=? and rev=? and source_key=?",
          source ? "只能等新消息" : "来源暂时不可用", row.id, row.rev, item.source_key);
        return;
      }
      const abort = new AbortController();
      this.reading.set(key, { todo: row.id, abort });
      try { return await this.scan(row, rule, item, source, abort.signal); }
      finally { this.reading.delete(key); }
    }));
    const live = this.live(row.id, row.rev);
    if (live && live.period_key === row.period_key) this.core.store.tx(() => {
      const conflict = live.watch_mode === "ongoing" && this.applyHealth(live, rule, frames.flatMap(page => page ?? []));
      this.updateSummary(live, rule, conflict, true);
      this.warnUnavailable(this.live(row.id, row.rev));
    });
  }

  private warnUnavailable(row: Row | undefined) {
    const { core } = this, now = core.clock.now();
    if (!row || row.report_by === null || row.reported_at !== null || now >= row.report_by ||
      row.next_at !== null && row.next_at < row.report_by) return;
    const missing = this.sourcesOf(row).filter(source => source.error !== null);
    if (!missing.length) return;
    const marker = `notice/report/${row.report_by}`;
    if (core.store.run("insert or ignore into todo_events(todo,rev,event_key,fact_key,source_key,evidence,seen_at) values (?,?,?,?,?,'{}',?)",
      row.id, row.rev, marker, `ignored/${marker}`, missing[0].source_key, now)) {
      core.record("reminder", `T${row.id} ${row.title}：${missing.map(source => source.label).join("、")}暂时查不全，下次补查赶不上报告。我会按原时间告诉你进展。`, "跟进");
    }
  }

  private async scan(row: Row, rule: WatchRule, initial: SourceRow, source: WatchSource, signal: AbortSignal) {
    const { core } = this, { store, clock } = core, no = initial.scan_no + 1;
    const matched = () => this.sourceRow(row.id, row.rev, initial.source_key)?.scan_no === no;
    const currentPeriod = () => this.live(row.id, row.rev)?.period_key === row.period_key;
    if (!store.run("update todo_sources set scan_no=?,last_try_at=? where todo=? and rev=? and source_key=? and scan_no=?",
      no, clock.now(), row.id, row.rev, initial.source_key, initial.scan_no)) return;
    let cursor = initial.cursor;
    try {
      const seen = new Set<string>();
      for (let pages = 0; pages < 30; pages++) {
        if (!currentPeriod() || !this.source(source.key)) return;
        const page = await source.read!({ cursor, through: initial.last_ok_at, since: rule.since, signal });
        if (signal.aborted || core.dead || !currentPeriod() || !this.source(source.key)) return;
        this.validatePage(page, source, seen);
        const samples = store.tx(() => {
          const live = this.live(row.id, row.rev);
          const current = live && this.sourceRow(row.id, row.rev, initial.source_key);
          if (!live || live.period_key !== row.period_key || !current || current.scan_no !== no || current.cursor !== cursor || !this.source(source.key)) return;
          const complete = page.coverage === "complete" && page.through !== null && page.nextCursor === null &&
            page.through >= (current.last_ok_at ?? rule.since) && page.through <= clock.now();
          if (live.watch_mode !== "ongoing") for (const record of page.records) this.record(live, rule, record);
          store.run("update todo_sources set cursor=?,last_ok_at=?,error=?,failure_count=case when ? then 0 else failure_count+? end where todo=? and rev=? and source_key=? and scan_no=?",
            page.nextCursor ?? (complete ? null : cursor), complete ? page.through : current.last_ok_at,
            complete ? null : compact(page.reason ?? "历史记录还没有查全", 300), Number(complete), Number(page.nextCursor === null),
            row.id, row.rev, initial.source_key, no);
          if (live.watch_mode !== "ongoing") this.updateSummary(live, rule);
          else if (complete) return this.healthSamples(rule, page);
        });
        if (page.nextCursor === null || !this.live(row.id, row.rev) || !matched()) return samples;
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      throw new Error("记录还没翻完，下次接着查");
    } catch {
      if (signal.aborted || core.dead) return;
      store.tx(() => {
        const live = this.live(row.id, row.rev);
        if (!live || live.period_key !== row.period_key || !matched()) return;
        store.run("update todo_sources set error=?,failure_count=failure_count+1 where todo=? and rev=? and source_key=? and scan_no=?",
          "这次没能查全，已保留上次读到的位置", row.id, row.rev, initial.source_key, no);
        if (live.watch_mode !== "ongoing") this.updateSummary(live, rule);
      });
    }
  }

  private healthOf(row: Row) {
    return this.core.store.get<Health>("select status,last_at,cycle from watch_health where todo=? and rev=?", row.id, row.rev);
  }

  private healthSamples(rule: WatchRule, page: ReadWatchPage) {
    const now = this.core.clock.now();
    return page.records.filter(one => one.verified && this.inScope(rule, one) && one.actorKey === rule.health?.actorKey
      && (!rule.healthSources || rule.healthSources.includes(one.sourceKey))
      && (one.health === "healthy" || one.health === "fault") && Number.isSafeInteger(one.occurredAt)
      && one.occurredAt >= rule.since && one.occurredAt >= now - 10 * MINUTE && one.occurredAt <= page.through!);
  }

  private applyHealth(row: Row, rule: WatchRule, samples: WatchRecord[]): boolean {
    const { store, clock } = this.core, now = clock.now();
    const times = new Map<string, number>();
    for (const sample of samples) times.set(sample.sourceKey, Math.max(times.get(sample.sourceKey) ?? 0, sample.occurredAt));
    const latest = samples.filter(one => one.occurredAt === times.get(one.sourceKey));
    if (!latest.length) return false;
    const conflict = new Set(latest.map(one => one.health)).size > 1;
    const sample = latest[0], old = this.healthOf(row);
    const lastAt = Math.max(...times.values());
    const missing = (rule.healthSources ?? rule.sourceKeys).some(key => !times.has(key));
    if (!conflict && (old && lastAt <= old.last_at || sample.health === "healthy" && missing)) return false;
    const cycle = (old?.cycle ?? 0) + Number(sample.health === "fault" && old?.status !== "fault");
    if (!conflict) store.run("insert or replace into watch_health values (?,?,?,?,?)", row.id, row.rev, sample.health!, lastAt, cycle);
    const fact = subjectVersion([sample.objectKey, rule.targetVersion, "health", cycle, sample.health]);
    for (const one of latest) {
      const key = subjectVersion([one.sourceKey, one.sourceId, one.revision]);
      const duplicate = store.get("select 1 from todo_events where todo=? and rev=? and fact_key=? and applied_at is not null", row.id, row.rev, fact);
      store.run("insert or ignore into todo_events values (?,?,?,?,?,?,?,?)", row.id, row.rev, key, conflict ? `uncertain/${key}` : fact, one.sourceKey,
        JSON.stringify({ ref: compact(one.evidenceRef, 400), observedAt: one.occurredAt, source: one.sourceKey, value: one.health }),
        now, conflict || duplicate ? null : now);
    }
    if (!conflict && sample.health === "fault" && old?.status !== "fault") {
      this.core.record("reminder", `T${row.id} 核实到故障。依据：${compact(sample.evidenceRef, 300)}`, "持续观察");
    }
    return conflict;
  }

  private validatePage(page: ReadWatchPage, source: WatchSource, seen: Set<string>) {
    if (page.sourceKey !== source.key || !["complete", "partial", "unknown"].includes(page.coverage) ||
      !Array.isArray(page.records) || page.records.length > 250 || page.records.some(one => one.sourceKey !== source.key) ||
      page.through !== null && !Number.isSafeInteger(page.through) ||
      page.nextCursor !== null && (typeof page.nextCursor !== "string" || page.nextCursor.length > 1000 || seen.has(page.nextCursor))) {
      throw new Error("没能核实这页来源");
    }
  }

  tick() {
    const { store, clock } = this.core, now = clock.now();
    for (const row of store.all<Row>("select * from todos where watch_mode is not null and state='open' and who='agent' and next_at<=? order by next_at,id", now)) {
      if (row.watch_mode === "periodic") this.rollPeriod(row);
      else store.tx(() => {
        const failures = this.sourcesOf(row).map(one => one.failure_count);
        const retry = intervalOf(ruleOf(row)) * 2 ** Math.min(5, ...(failures.length ? failures : [0]));
        this.core.todos.updateFollowup(row.id, row.rev, { next_at: now + retry });
        this.queue(row);
      });
    }
    this.kick();
  }
  private rollPeriod(row: Row) {
    const rule = ruleOf(row), plan = rule.period, { store, clock } = this.core, now = clock.now();
    if (!plan || row.next_at === null) return;
    const day = dayAt(row.next_at, plan.zone), next = nextSlot(plan, day, now), due = day === dayAt(now, plan.zone);
    const run = store.tx(() => {
      if (!this.live(row.id, row.rev) || this.row(row.id)?.next_at !== row.next_at) return false;
      if (!due) {
        this.core.todos.updateFollowup(row.id, row.rev, { next_at: next.at, period_key: null, known: "错过了上次检查，下一期照常" });
        this.discard(row.id);
        this.core.record("reminder", `T${row.id} 错过了原定 ${day} 起的检查。下一期是 ${next.day}。`, "周期跟进");
        return true;
      }
      if (!store.run("insert or ignore into watch_periods(todo,rev,period,opened_at) values (?,?,?,?)", row.id, row.rev, day, row.next_at)) return false;
      if (!this.core.todos.updateFollowup(row.id, row.rev, { period_key: day, next_at: next.at, known: "正在查这一期" })) return false;
      this.queue(this.row(row.id)!);
      return true;
    });
    if (run) { this.stop(row.id); this.kick(); }
  }
  nextAt() {
    const watched = this.core.store.get<{ at: number | null }>("select min(next_at) at from todos where watch_mode is not null and state='open' and who='agent'")?.at;
    const revisit = nextCommitmentAt(this.core);
    return watched == null ? revisit : revisit === undefined ? watched : Math.min(watched, revisit);
  }
  stop(id?: number) {
    for (const entry of this.reading.values()) if (id === undefined || id === entry.todo) entry.abort.abort();
  }
  discard(id?: number) {
    this.core.store.run(`delete from watch_checks${id === undefined ? "" : " where todo=?"}`, ...(id === undefined ? [] : [id]));
  }
}
