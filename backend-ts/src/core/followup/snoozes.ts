import type { AppSubjectRow } from "../../app/appSubjectsContract.ts";
import type { Core } from "../core.ts";
import { collectSubjectFacts, type SubjectFact } from "../subjectFacts.ts";
import { subjectVersion } from "../subjects.ts";
import { sessionHistory } from "../perception/sessions/bridge.ts";
import { Refused } from "../turn.ts";
import { addDate, localInstant } from "./time.ts";

interface SnoozeRow { subject_key: string; basis: string; until_at: number | null; version: number }
// 关闭只对这一版有效。与定时稍后共用一条记录，没有唤醒时间。
const dismissed = (saved: SnoozeRow | undefined, decision: Decision) => saved?.basis === `dismissed:${decision.version}`;
type Decision = AppSubjectRow["pending"][number];

const cardPrefix = "card:agent_session:";
const correctionPrefix = "owner-session:";
const reasons = { handled: "我已处理", unneeded: "不需要跟进", notMine: "不是我的事", ignore: "忽略会话", delegate: "交给玄武", undo: "撤销提醒设置" };
export type SessionReason = keyof typeof reasons;
type Correction = { reason: SessionReason; subjectKey: string; title: string; at: number; through: number; todoId?: number };
const readCorrection = (row: SnoozeRow) => {
  const { through, ...value } = JSON.parse(row.basis) as Correction;
  return { ...value, version: subjectVersion([row.subject_key, row.version, through]) };
};
const source = (key: string) => key.startsWith(cardPrefix) ? key.slice(cardPrefix.length) : "";

export class Snoozes {
  constructor(private readonly core: Core) {}

  // 普通提醒只影响可见性。正式审批和处理中的对外动作从不走这里。
  sessionVisibility(key: string, topic: string, at: number) {
    const { store, clock } = this.core;
    const base = correctionPrefix + key;
    const rows = store.all<SnoozeRow>("select * from snoozes where subject_key in (?,?,?)", base, base + ":" + topic, cardPrefix + key);
    for (const row of rows) {
      if (row.subject_key === cardPrefix + key) continue;
      const value = JSON.parse(row.basis) as Correction;
      if (value.reason !== "undo" || at <= value.through || value.todoId) return "hidden";
    }
    return rows.some(row => row.basis === "topic:" + topic && (row.until_at ?? 0) > clock.now()) ? "later" : "visible";
  }

  sessionCorrections() {
    return this.core.store.all<SnoozeRow>("select * from snoozes where subject_key glob 'owner-session:*'")
      .map(readCorrection).filter(row => row.reason !== "undo").sort((a, b) => b.at - a.at);
  }

  correctSession(subjectKey: string, version: string, reason: SessionReason) {
    const { core } = this, { store, clock } = core, key = source(subjectKey);
    if (!/^session:[a-f0-9]{64}$/.test(key) || !Object.hasOwn(reasons, reason)) throw new Refused("只能处理普通会话提醒");
    return store.tx(() => {
      const at = clock.now(), current = sessionHistory(core, key), base = correctionPrefix + key;
      let id: string, value: Correction;
      if (reason === "undo") {
        const saved = store.all<SnoozeRow>("select * from snoozes where subject_key=? or subject_key glob ?", base, base + ":*")
          .find(row => readCorrection(row).version === version);
        if (!saved || readCorrection(saved).reason === "undo") throw new Refused("这个提醒设置已经变了");
        id = saved.subject_key;
        const previous = JSON.parse(saved.basis) as Correction;
        value = { ...previous, reason, at, through: Math.max(at, previous.through, current?.at ?? 0) };
      } else {
        const found = this.options(subjectKey)?.decision;
        if (!current || !found || found.version !== version || found.subjectKey !== subjectKey ||
          !this.project(collectSubjectFacts(core, [], subjectVersion)).dismissible[subjectKey]) {
          throw new Refused("这张提醒已经变了，请重新读取");
        }
        id = reason === "ignore" ? base : base + ":" + current.topic;
        const title = found.question.slice(0, 120);
        value = { subjectKey, reason, title, at, through: current.at };
        if (reason === "delegate") {
          const created = core.todos.change("todo:new", "0", { op: "create", title: "核对本人会话的阻塞：" + title });
          // 来源和待核实内容与跟进放在同一条记录中。会话文字不授予任何操作权限。
          store.run("update todos set look_first=?,known=? where id=?", key, "仅核实原会话，未经许可不回话、不替主人批准。", created.id);
          core.todos.change(created.subjectKey, created.version, { op: "delegate" });
          value.todoId = created.id;
        }
      }
      store.run(`insert into snoozes(subject_key,basis,version) values (?,?,1)
        on conflict(subject_key) do update set basis=excluded.basis,version=snoozes.version+1`, id, JSON.stringify(value));
      core.journal.add("mark", { text: `${reasons[reason]} ${key}${value.todoId ? " T" + value.todoId : ""}` });
      return readCorrection(store.get<SnoozeRow>("select * from snoozes where subject_key=?", id)!);
    });
  }

  private basis(one: Decision) {
    const key = source(one.subjectKey);
    const item = key && sessionHistory(this.core, key);
    return item ? "topic:" + item.topic : one.version;
  }

  private adjusted(decision: Decision, saved: SnoozeRow | undefined): Decision {
    if (!saved || saved.basis !== decision.version && saved.basis !== this.basis(decision)) return decision;
    return { ...decision, version: subjectVersion([decision.version, saved.version]),
      ...(saved.until_at !== null && saved.until_at > this.core.clock.now() ? { snoozedUntil: saved.until_at } : {}) };
  }

  change(key: string, version: string, until: number | null | "dismiss"): Decision {
    const { core } = this, { store, clock } = core;
    return store.tx(() => {
      const fact = collectSubjectFacts(core, [], subjectVersion).find(one => one.pending.some(item => item.subjectKey === key));
      const found = fact?.pending.find(item => item.subjectKey === key);
      const old = store.get<SnoozeRow>("select * from snoozes where subject_key=?", key);
      if (!found || dismissed(old, found) || this.adjusted(found, old).version !== version) throw new Refused("这张卡已经变了，请重新读取");
      if (until === "dismiss" && !fact?.dismissible) throw new Refused("这张卡需要你处理，不能直接关闭");
      if (typeof until === "number" && (!Number.isSafeInteger(until) || until <= clock.now() || found.expiresAt !== undefined && until >= found.expiresAt)) {
        throw new Refused("稍后时间要在现在之后、这张卡的期限之前");
      }
      store.run(`insert into snoozes (subject_key,basis,until_at,version) values (?,?,?,1)
        on conflict(subject_key) do update set basis=excluded.basis, until_at=excluded.until_at,version=snoozes.version+1`, key,
        until === "dismiss" ? `dismissed:${found.version}` : this.basis(found), until === "dismiss" ? null : until);
      core.journal.add("mark", { text: until === "dismiss" ? `关闭提醒 ${key}` : until === null ? `提前取回 ${key}` : `稍后再看 ${key}` });
      return this.adjusted(found, store.get<SnoozeRow>("select * from snoozes where subject_key=?", key));
    });
  }

  project(input: SubjectFact[]) {
    const saved = new Map(this.core.store.all<SnoozeRow>("select * from snoozes where subject_key not glob 'owner-session:*'").map(one => [one.subject_key, one]));
    const active: SubjectFact[] = [], later: SubjectFact[] = [], hiddenCards = new Set<string>();
    const dismissible: Record<string, string> = {};
    for (const { dismissible: canDismiss, ...fact } of input) {
      const pending = fact.pending.flatMap(one => {
        const row = saved.get(one.subjectKey);
        if (!canDismiss || !dismissed(row, one)) return [this.adjusted(one, row)];
        if (one.cardId) hiddenCards.add(one.cardId);
        return [];
      });
      const visible = pending.filter(one => one.snoozedUntil === undefined), hidden = pending.filter(one => one.snoozedUntil !== undefined);
      if (canDismiss) for (const one of visible) dismissible[one.subjectKey] = one.version;
      for (const card of hidden) if (card.cardId) hiddenCards.add(card.cardId);
      if (hidden.length) later.push({ ...fact, next: "wait", pending: hidden });
      active.push({ ...fact, next: fact.next === "decision" && !visible.length ? null : fact.next, pending: visible });
    }
    return { active, later, hiddenCards, dismissible };
  }

  options(cardId: string) {
    const { core } = this, now = core.clock.now(), { today, zone } = core.todos;
    const facts = this.project(collectSubjectFacts(core, [], subjectVersion)).active;
    const generated = /^(watch-pick|subject-question):T([1-9]\d*):([a-f0-9]{64})$/.exec(cardId);
    const taskKey = generated && `todo:${generated[2]}:${generated[1] === "watch-pick" ? "pickCommit" : "question"}`;
    const delivery = /^delivery-ready:([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(cardId);
    const decision = facts.flatMap(one => one.pending).find(one => one.cardId === cardId || one.subjectKey === cardId ||
      delivery && one.subjectKey === `delivery:${delivery[1]}:prepare` && one.version === delivery[2] ||
      one.subjectKey === taskKey && one.version === generated?.[3]);
    if (!decision) return undefined;
    const offset = new Date(`${today}T00:00:00Z`).getUTCDay(), monday = addDate(today, (8 - offset) % 7 || 7);
    const when = (day: string, time: string) => {
      try { return localInstant(day, time, zone); } catch (error) { if (error instanceof Refused) return 0; throw error; }
    };
    const choices = [
      { id: "hour", label: "一小时后", until: now + 60 * 60 * 1000 },
      { id: "tonight", label: "今晚", until: when(today, "19:00") },
      { id: "tomorrow", label: "明早", until: when(addDate(today, 1), "09:00") },
      { id: "monday", label: "下周一", until: when(monday, "09:00") },
    ].filter(one => one.until > now && (decision.expiresAt === undefined || one.until < decision.expiresAt));
    return { decision, choices, zone };
  }

  nextAt(): number | undefined {
    return this.core.store.get<{ at: number | null }>("select min(until_at) at from snoozes where until_at is not null")?.at ?? undefined;
  }

  tick(): void {
    this.core.store.run("update snoozes set until_at=null,version=version+1 where until_at<=?", this.core.clock.now());
  }
}
