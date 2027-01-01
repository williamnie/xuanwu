import { answerContext, hasBoardQuestion } from "../ownerDecision.ts";
import type { Alarm } from "../alarms.ts";
import type { Core } from "../core.ts";
import type { SQLQueryBindings } from "bun:sqlite";
import { subjectVersion } from "../subjects.ts";
import { ANSWERED, byOwner, Refused, type Turn } from "../turn.ts";
import { migrateTodos, todoIntent } from "./todoStore.ts";
import { addDate, clockAt, dayAt, localInstant, nextPeriod, parseLocal, type RepeatTodo, timeZone, validDay } from "./time.ts";

type Purpose = "check" | "remind" | "report";
type Next = "do_now" | "ask_owner" | "check_at" | "wait_for";
type State = "open" | "done" | "stopped";
export type TodoView = "today" | "upcoming" | "undated";
export interface TodoPatch {
  op: "create" | "edit" | "complete" | "delegate" | "remove" | "stop";
  title?: string; day?: string | null; dayEnd?: string | null; remindAt?: number | null; repeat?: RepeatTodo | null;
  scope?: "step" | "all";
}
export interface ProgressPatch {
  title?: string; want?: string; known?: string; state?: State; next?: Next; next_step?: string;
  next_at?: string | null; look_first?: string; report_by?: string | null; finish_when?: string; who?: "owner" | "agent";
  day?: string | null; day_end?: string | null; remind_at?: string | null; repeat?: RepeatTodo | null;
  choices?: string[];
}
interface TodoRow {
  id: number; rev: number; version: number;
  title: string; want: string; words: string; known: string; look_first: string; state: State;
  by_owner: number; by_name: string; who: "owner" | "agent";
  next_kind: Next | null; next_text: string | null; next_at: number | null;
  day: string | null; day_end: string | null; remind_at: number | null;
  repeat_rule: RepeatTodo | null; repeat_anchor: string | null; remind_local: string | null; remind_zone: string | null; nudge_day: string | null;
  owner_step: string | null; owner_step_at: number | null;
  report_by: number | null; reported_at: number | null; finish_when: string | null;
  question_rev: number; question_choices: string;
  session_task: string | null;
  watch_mode: string | null;
  updated_at: number; created_at: number;
}
type Fields = Record<string, SQLQueryBindings>;
const fieldsOf = { check: "next_at", remind: "remind_at", report: "report_by" } as const;
export const todoVersion = (id: number, rev: number, version: number) => subjectVersion([id, rev, version]);
const bounded = (text: string | undefined, max: number) => text?.trim().slice(0, max);
const lateText = "原定时间已过";

/** 个人待办、玄武复查和承诺报告分开排钟，同一件事共用一个版本。 */
export class Todos {
  constructor(private readonly core: Core) { migrateTodos(core.store, core.clock.now()); }
  get zone(): string { return timeZone(this.core.options.timeZone); }
  get today(): string { return dayAt(this.core.clock.now(), this.zone); }
  private row(id: number) { return this.core.store.get<TodoRow>("select * from todos where id=?", id); }
  private at(value: string | null | undefined, old: number | null): number | null {
    if (value === undefined) return old;
    if (value === null) return null;
    const at = parseLocal(value, this.zone);
    if (at <= this.core.clock.now()) throw new Refused("这个时刻已经过了，请重新定一个");
    return at;
  }

  /** 旧入口只能记看板进展，正式提问要在同一事务里核实原卡、去重并绑定。 */
  saveFromTool(id: number | undefined, args: ProgressPatch, turn: Turn) {
    const old = id === undefined ? undefined : this.row(id);
    const asking = (args.state ?? old?.state ?? "open") === "open" && (args.next ?? old?.next_kind) === "ask_owner";
    if (asking && (args.next || args.next_step !== undefined || args.choices || args.state) &&
        (this.core.issueReports.applies(turn) || old && hasBoardQuestion(this.core, old.id)))
      throw new Refused("看板任务要用 ask_owner 核对原单后提问，不能用待办改写决定");
    if (old?.state==="open" && old.next_kind==="ask_owner" && ["other","ai","feed"].includes(turn.from) &&
        (args.next || args.next_step!==undefined || args.choices || args.state || args.want!==undefined || args.title!==undefined || args.finish_when!==undefined))
      throw new Refused("这道问题正在等主人回答，不能用待办改写。另一道问题请用 ask_owner 单独提问");
    return this.save(id, args, turn);
  }

  save(id: number | undefined, args: ProgressPatch, turn: Turn) {
    const { core } = this, { store, clock } = core, now = clock.now();
    return store.tx(() => {
      const intent = id === undefined ? todoIntent(store, turn, "save_todo", { ...args }) : undefined;
      if (intent?.prior) {
        const saved = this.row(intent.prior);
        if (saved) return this.view(saved);
      }
      const old = id === undefined ? undefined : this.row(id);
      if (id !== undefined && !old) throw new Refused(`没有 T${id}`);
      if (old?.session_task || old?.watch_mode) throw new Refused("这件事记录着原来源和范围，请用它的详情操作");
      const title = bounded(args.title, 200) ?? old?.title, want = bounded(args.want, 4000) ?? old?.want;
      if (!title || !want) throw new Refused("新建要写 title 和 want");
      const state = args.state ?? old?.state ?? "open", who = args.who ?? old?.who ?? "agent";
      if (state === "open" && old?.state === "stopped" && turn.from !== "owner") throw new Refused(`T${old.id} 已经停了，只有主人说继续才能继续`);
      if ((args.report_by !== undefined || args.who === "owner" || args.day !== undefined || args.remind_at !== undefined
        || args.day_end !== undefined || args.repeat !== undefined) && turn.from !== "owner") throw new Refused("这个时间或本人待办要照主人这次的话记");
      const next = args.next ?? old?.next_kind ?? null, nextStep = bounded(args.next_step, 2000) ?? old?.next_text ?? null;
      const at = state === "open" ? this.at(args.next_at, old?.next_at ?? null) : null;
      if (state === "open" && who === "agent" && (!next || !nextStep)) throw new Refused("还没完的事必须写 next 和 next_step");
      if (state === "open" && next === "check_at" && at === null) throw new Refused("check_at 要写下一次看的时间");
      const words = old ? JSON.parse(old.words) as Array<{ at: number; text: string }> : [];
      if (turn.from === "owner") for (const mail of turn.mails) if (mail.who === "owner" && mail.body && !words.some(one => one.at === mail.said_at && one.text === mail.body)) {
        words.push({ at: mail.said_at, text: mail.body });
      }
      const schedule = this.personalFields(old, args.day, args.day_end, this.at(args.remind_at, old?.remind_at ?? null), args.remind_at !== undefined, args.repeat);
      const reportBy = this.at(args.report_by, old?.report_by ?? null);
      const finishWhen = bounded(args.finish_when, 2000) ?? old?.finish_when ?? null;
      const asking = state === "open" && next === "ask_owner";
      if (args.choices && (!asking || args.choices.length > 3 || args.choices.some(one => typeof one !== "string" || !one.trim() || one.length > 160))) {
        throw new Refused("提问时可以给一到三个简短选项");
      }
      const choices = asking ? args.choices ? JSON.stringify([...new Set(args.choices.map(one => one.trim()))])
        : old?.next_text === nextStep ? old.question_choices : "[]" : "[]";
      const questionRev = (old?.question_rev ?? 0) + Number(asking !== (old?.state === "open" && old.next_kind === "ask_owner")
        || asking && (choices !== old?.question_choices || old?.next_text !== nextStep));
      const fields: Fields = {
        title, want, who, state, words: JSON.stringify(words), known: bounded(args.known, 4000) ?? old?.known ?? "",
        look_first: bounded(args.look_first, 2000) ?? old?.look_first ?? "", finish_when: finishWhen,
        next_kind: state === "open" ? next : null, next_text: state === "open" ? nextStep : null, next_at: at, report_by: reportBy,
        reported_at: reportBy === (old?.report_by ?? null) ? old?.reported_at ?? null : null,
        question_choices: choices, question_rev: questionRev,
        ...schedule, owner_step_at: turn.from === "owner" ? now : old?.owner_step_at ?? null,
      };
      if (old) {
        const revision = old.rev + Number(old.want !== want || old.who !== who || old.state !== state || old.finish_when !== finishWhen);
        if (old.state === "open" && old.next_kind === "ask_owner" && state === "open" &&
            (old.question_rev !== questionRev || old.rev !== revision || old.title !== title) && hasBoardQuestion(core, old.id))
          throw new Refused("看板问题已绑定原单。请等主人回答，有新的决定用 ask_owner 另问");
        this.update(old, fields, revision);
        if (old.state === "open" && state === "done") core.requester.closed(old.id, revision, turn);
        return this.view(this.row(old.id)!);
      }
      const newId = store.insert("todos", { ...fields, by_owner: byOwner(turn) ? 1 : 0, by_name: turn.name, created_at: now, updated_at: now });
      if (who === "agent") core.requester.bindTodo(newId, turn);
      intent?.remember(newId);
      const current = this.row(newId)!;
      this.sync(current);
      return this.view(current);
    });
  }

  addSessionTask(title: string, want: string, task: object, firstCheck: number | null, reportBy: number | null, takeoverKey?: string) {
    const { store, clock } = this.core, now = clock.now();
    const id = store.insert("todos", { title, want, by_owner: 1, by_name: "主人", state: "open",
      next_kind: "wait_for", next_text: want, next_at: firstCheck, report_by: reportBy,
      session_task: JSON.stringify(task), takeover_key: takeoverKey ?? null, created_at: now, updated_at: now });
    const current = this.row(id)!;
    this.sync(current);
    return this.view(current);
  }

  updateSessionTask(id: number, version: string, fields: Fields): boolean {
    const old = this.row(id);
    if (!old?.session_task || old.state !== "open" || version !== this.version(old)) return false;
    this.update(old, fields, old.rev);
    return true;
  }

  addFollowup(title: string, waitingFor: string, finishWhen: string, rule: object, firstCheck: number | null, reportBy: number | null, mode = "once") {
    const { store, clock } = this.core, now = clock.now();
    const id = store.insert("todos", { title, want: waitingFor, by_owner: 1, by_name: "主人", state: "open",
      next_kind: "wait_for", next_text: waitingFor, next_at: firstCheck, report_by: reportBy,
      watch_mode: mode, watch_rule: JSON.stringify(rule), finish_when: finishWhen, created_at: now, updated_at: now });
    this.sync(this.row(id)!);
    return id;
  }

  updateFollowup(id: number, rev: number, fields: Fields, advance = false): boolean {
    const old = this.row(id);
    if (!old?.watch_mode || old.state !== "open" || old.rev !== rev) return false;
    this.update(old, fields, rev + Number(advance));
    return true;
  }

  resumeFollowup(id: number, rev: number, fields: Fields): number {
    const old = this.row(id);
    if (!old?.watch_mode || old.state !== "stopped" || old.rev !== rev) throw new Refused("停下的跟进事项已经变了");
    this.update(old, { ...fields, state: "open", who: "agent", owner_step: null, day: null, day_end: null, remind_at: null,
      next_kind: "wait_for", period_key: null, reported_at: null }, rev + 1);
    return rev + 1;
  }

  answer(key: string, version: string, selected: { choiceId: string } | { text: string }, channel: string, before?: (answer: { subjectKey: string; rev: number }) => void, mailKey?: string) {
    const id = /^todo:([1-9]\d*):question$/.exec(key)?.[1];
    const core = this.core, old = id && this.row(Number(id));
    const found = core.snoozes.options(key)?.decision;
    if (!old || old.state !== "open" || old.next_kind !== "ask_owner" || found?.version !== version) throw new Refused("这个问题已经变了，请重新读取");
    const text = "choiceId" in selected ? found.choices?.find(one => one.id === selected.choiceId)?.label : selected.text;
    if (!text?.trim() || text.length > 4000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) throw new Refused("这条答复没写对");
    const token = mailKey ?? `answer/${old.id}/${old.question_rev}`;
    const result = { subjectKey: `todo:${old.id}`, rev: old.rev };
    const release = core.watches.releases.byTodo(old.id);
    const accepted = core.ownerSays(text, channel, token, `${ANSWERED} T${old.id} 的这个问题：${old.next_text}${answerContext(core, old)}`, [], {
      todo: old.id, handled: !!release, before: () => {
        if (release) core.watches.releases.answer(old.id, text);
        else {
          this.update(old, { next_kind: "do_now", next_text: "按主人刚才的答复继续", question_choices: "[]", question_rev: old.question_rev + 1 }, old.rev);
        }
        before?.(result);
      },
    });
    if (accepted === undefined) throw new Refused("这个问题已经答过了");
    return result;
  }

  change(key: string, version: string, patch: TodoPatch) {
    const { store, clock, inbox } = this.core;
    return store.tx(() => {
      const now = clock.now();
      if (patch.op === "create") {
        if (key !== "todo:new" || version !== "0" || !bounded(patch.title, 200)) throw new Refused("请写下要做的事");
        const title = bounded(patch.title, 200)!;
        const fields = this.personalFields(undefined, patch.day, patch.dayEnd, patch.remindAt ?? null, patch.remindAt !== undefined, patch.repeat);
        const id = store.insert("todos", { ...fields, title, want: title, by_owner: 1, who: "owner", by_name: "主人",
          created_at: now, updated_at: now, owner_step_at: now });
        const current = this.row(id)!;
        this.sync(current);
        return this.view(current);
      }
      const id = /^todo:([1-9]\d*)$/.exec(key)?.[1], old = id && this.row(Number(id));
      if (!old || old.state !== "open" || old.who !== "owner" || version !== this.version(old)) throw new Refused("待办已经变了，请重新读取");
      let values: Fields, revision = old.rev;
      if (patch.op === "edit") {
        const title = bounded(patch.title, 200) ?? old.title;
        if (!title) throw new Refused("待办标题不能为空");
        values = { ...this.personalFields(old, patch.day, patch.dayEnd, patch.remindAt === undefined ? old.remind_at : patch.remindAt, patch.remindAt !== undefined, patch.repeat),
          title, owner_step_at: now };
      } else if (patch.op === "complete") {
        revision++;
        values = this.complete(old, now);
      } else if (patch.op === "delegate") {
        revision++;
        values = { who: "agent", next_kind: "do_now", next_text: old.owner_step ? old.next_text ?? old.title : old.title, owner_step: null, remind_at: null, owner_step_at: now };
        inbox.put({ who: "self", name: "主人交回待办", channel: "待办", todo: old.id,
          body: `主人把 T${old.id} ${old.title} 交回玄武。检查能否代办；需要本人亲办的照实说明。对外动作仍走关口。`,
          key: `todo:${old.id}:${revision}:delegated` });
      } else {
        revision++;
        if (old.owner_step && patch.op === "remove" && !patch.scope) throw new Refused("请选择只删转交这一步，还是停止整件事");
        values = old.owner_step && patch.scope === "step" ? {
          who: "agent", owner_step: null, remind_at: null, next_kind: "ask_owner", next_text: "转交取消了，接下来怎么办？",
        } : { state: "stopped", next_at: null, remind_at: null, report_by: null };
      }
      this.update(old, values, revision);
      if (values.state === "done") this.core.requester.closed(old.id, revision);
      return this.view(this.row(old.id)!);
    });
  }

  private personalFields(old: TodoRow | undefined, dayInput: string | null | undefined, endInput: string | null | undefined, remindAt: number | null,
    changedReminder: boolean, repeatInput: RepeatTodo | null | undefined): Fields {
    const day = dayInput === undefined ? old?.day ?? (remindAt !== null ? dayAt(remindAt, this.zone) : null) : dayInput;
    const end = endInput === undefined ? old?.day_end ?? null : endInput;
    if (day !== null && !validDay(day) || end !== null && (!day || !validDay(end) || end < day)) throw new Refused("日期或日期范围写错了");
    if (dayInput !== undefined && day !== old?.day && old?.remind_at && !changedReminder) throw new Refused("改日子时请一起改响铃时间，或者明确清除原来的提醒");
    if (remindAt !== null && (!Number.isSafeInteger(remindAt) || !day || changedReminder && (dayAt(remindAt, this.zone) < day || remindAt <= this.core.clock.now()))) {
      throw new Refused("响铃时间要在归属日的未来");
    }
    const repeat = repeatInput === undefined ? old?.repeat_rule ?? null : repeatInput;
    if (repeat && (!day || !["daily", "weekly", "monthly"].includes(repeat))) throw new Refused("重复待办先选日期和重复方式");
    return {
      day, day_end: end, remind_at: remindAt,
      repeat_rule: repeat, repeat_anchor: repeat ? day !== old?.day || repeat !== old?.repeat_rule ? day : old?.repeat_anchor ?? day : null,
      remind_local: remindAt === null ? null : changedReminder ? clockAt(remindAt, this.zone) : old?.remind_local ?? null,
      remind_zone: remindAt === null ? null : changedReminder ? this.zone : old?.remind_zone ?? null,
      nudge_day: day !== old?.day || end !== old?.day_end || repeat !== old?.repeat_rule ? null : old?.nudge_day ?? null,
    };
  }

  private complete(old: TodoRow, now: number): Fields {
    if (old.owner_step) return old.watch_mode === "once"
      ? { state: "done", owner_step: null, remind_at: null, next_at: null }
      : { who: "agent", owner_step: null, next_kind: "wait_for", next_text: "主人已确认转交，等对方回复", remind_at: null };
    if (!old.repeat_rule || !old.day) return { state: "done", remind_at: null, next_at: null, report_by: null };
    this.core.store.run("insert into todo_periods values (?,?,?,?)", old.id, old.rev, old.day, now);
    const day = nextPeriod(old.repeat_rule, old.repeat_anchor ?? old.day, old.day, this.today);
    const remindAt = old.remind_local && old.remind_zone ? this.nextReminder(day, old.remind_local, old.remind_zone, now) : null;
    return { day, day_end: null, nudge_day: null, remind_at: remindAt, owner_step_at: now };
  }

  private nextReminder(day: string, local: string, zone: string, now: number): number | null {
    try { const instant = localInstant(day, local, zone); return instant > now ? instant : null; }
    catch (error) { if (error instanceof Refused) return null; throw error; }
  }

  /** 只把问主人时间的那道题收起来，改成到点核对。不改别的，也不生成他的回答。 */
  postpone(id: number, questionRev: number, at: number, step: string): void {
    const old = this.row(id);
    if (!old || old.state !== "open" || old.next_kind !== "ask_owner" || old.question_rev !== questionRev) throw new Refused("待办已经变了，请重新读取");
    this.update(old, { next_kind: "wait_for", next_text: step, next_at: at, question_choices: "[]", question_rev: questionRev + 1 }, old.rev);
  }

  private update(old: TodoRow, fields: Fields, rev: number) {
    const { store, clock } = this.core;
    const values = Object.entries(fields);
    if (!store.run(`update todos set ${values.map(([key]) => `${key}=?`).join(",")},rev=?,version=version+1,updated_at=? where id=? and rev=? and version=?`,
      ...values.map(([, value]) => value), rev, clock.now(), old.id, old.rev, old.version)) throw new Refused("待办已经变了，请重新读取");
    this.sync(this.row(old.id)!);
  }

  private sync(todo: TodoRow): void {
    const { store, clock } = this.core;
    if (todo.state !== "open") { this.core.alarms.voidForTodo(todo.id); return; }
    for (const [kind, field] of Object.entries(fieldsOf) as Array<[Purpose, (typeof fieldsOf)[Purpose]]>) {
      const at = kind === "report" && todo.reported_at !== null ? null : todo[field];
      const old = store.get<{ id: number; at: number; todo_rev: number }>(
        "select id,at,todo_rev from alarms where todo=? and purpose=? and state in ('set','paused')", todo.id, kind);
      if (old && at === old.at) {
        if (old.todo_rev !== todo.rev) store.run("update alarms set todo_rev=? where id=?", todo.rev, old.id);
        continue;
      }
      if (old) store.run("update alarms set state='void' where id=?", old.id);
      if (at !== null && at > clock.now()) store.insert("alarms", {
        at, why: todo.title, todo: todo.id, from_todo: 1, by_owner: todo.by_owner, purpose: kind, todo_rev: todo.rev,
      });
    }
  }

  ring(alarm: Alarm): boolean {
    if (!alarm.purpose) return false;
    const { core } = this, { store, clock } = core, now = clock.now();
    const todo = alarm.todo === null ? undefined : this.row(alarm.todo);
    const field = fieldsOf[alarm.purpose as Purpose];
    if (!todo || !field || todo.state !== "open" || alarm.todo_rev !== todo.rev || todo[field] !== alarm.at) {
      store.run("update alarms set state='void' where id=? and state='set'", alarm.id);
      return true;
    }
    if (!store.run("update alarms set state='fired' where id=? and state='set' and todo_rev=? and at=?", alarm.id, todo.rev, alarm.at)) return true;
    const kind = alarm.purpose as Purpose, late = now - alarm.at > 300_000;
    if (kind === "check") {
      if (todo.session_task || todo.watch_mode) return true;
      this.update(todo, { next_at: null }, todo.rev);
      core.inbox.put({ who: "self", name: "复查", channel: `R${alarm.id}`, body: todo.next_text ?? todo.title, todo: todo.id,
        key: `check/${todo.id}/${todo.rev}/${alarm.id}/${alarm.at}`, note: "说好的时间过了，按保存的范围核对现况。这个时钟本身不授予对外操作权限。" });
    } else if (kind === "report") {
      this.update(todo, { reported_at: now, ...(todo.watch_mode === "reminder" ? { state: "done", next_kind: null, next_text: null } : {}) }, todo.rev);
      const prefix = late ? `${lateText}（${dayAt(alarm.at, this.zone)} ${clockAt(alarm.at, this.zone)}）。` : "";
      const draft = todo.watch_mode ? core.watches.read(`todo:${todo.id}`)?.draft : undefined;
      const content = draft ? `${draft.text}${draft.waiting.length ? `\n请确认：${draft.waiting.join("、")}。` : ""}` : todo.known || "目前还查不到结果";
      core.record("reminder", `${prefix}${todo.title}：${content}。${todo.next_text ? `接下来：${todo.next_text}` : ""}`, "承诺报告");
    } else core.record("reminder", late ? `${todo.title}（原定 ${clockAt(alarm.at, this.zone)}）` : todo.title, "提醒");
    core.journal.add("mark", { text: `T${todo.id} 的 ${kind} 已记入玄武，R${alarm.id}` });
    return true;
  }

  cancelAlarm(id: number): boolean {
    const { store } = this.core;
    return store.tx(() => {
      const alarm = store.get<Alarm>("select * from alarms where id=? and state in ('set','paused')", id);
      if (!alarm || !store.run("update alarms set state='void' where id=? and state in ('set','paused')", id)) return false;
      if (!alarm.purpose || alarm.todo === null) return true;
      const field = fieldsOf[alarm.purpose as Purpose], todo = this.row(alarm.todo);
      if (!field || !todo || todo.state !== "open" || todo.rev !== alarm.todo_rev || todo[field] !== alarm.at) return true;
      this.update(todo, { [field]: null,
        ...(alarm.purpose === "check" && todo.next_kind === "check_at" ? { next_kind: "wait_for" } : {}),
        ...(alarm.purpose === "remind" ? { remind_local: null, remind_zone: null } : {}),
      }, todo.rev);
      return true;
    });
  }

  /** 不写编号就是全停，只停玄武在办的；主人自己的待办和提醒留着，点名才停。 */
  stop(todoId?: number): void {
    const { store, clock } = this.core;
    const tail = todoId === undefined ? " and who='agent'" : " and id=?";
    const params = todoId === undefined ? [] : [todoId];
    store.run(`update alarms set state='void' where purpose in ('check','report','remind') and state in ('set','paused') and todo in (select id from todos where state='open'${tail})`, ...params);
    store.run(`update todos set state='stopped',rev=rev+1,version=version+1,updated_at=? where state='open'${tail}`, clock.now(), ...params);
  }

  nextAt(): number | undefined {
    try { return localInstant(addDate(this.today, 1), "00:00", this.zone); }
    catch (error) { if (error instanceof Refused) return undefined; throw error; }
  }

  mine(view: TodoView) {
    const condition = view === "today" ? "day<=?" : view === "upcoming" ? "day>?" : "day is null";
    const rows = this.core.store.all<TodoRow>(`select * from todos where state='open' and who='owner' and ${condition} order by day, id`,
      ...view === "undated" ? [] : [this.today]);
    const today = this.today;
    return rows.map(row => {
      const eligible = view !== "upcoming" && row.nudge_day === null &&
        addDate([row.day ?? "", dayAt(row.owner_step_at ?? row.created_at, this.zone)].sort()[1], 3) <= today;
      if (eligible && this.core.store.run("update todos set nudge_day=? where id=? and state='open' and who='owner' and nudge_day is null and version=?",
        today, row.id, row.version)) row.nudge_day = today;
      return this.view(row);
    });
  }

  private version(row: TodoRow) { return todoVersion(row.id, row.rev, row.version); }
  private view(row: TodoRow) {
    return { subjectKey: `todo:${row.id}`, id: row.id, version: this.version(row), rev: row.rev, who: row.who, state: row.state, title: row.title,
      day: row.day, dayEnd: row.day_end, remindAt: row.remind_at, repeat: row.repeat_rule, nextAt: row.next_at, nextStep: row.next_text,
      reportBy: row.report_by, reportedAt: row.reported_at, linked: row.owner_step !== null, known: row.known, watch: row.watch_mode !== null,
      nudge: row.nudge_day === this.today,
      remindWall: row.remind_at === null ? undefined : `${dayAt(row.remind_at, this.zone)} ${clockAt(row.remind_at, this.zone)}` };
  }
}
