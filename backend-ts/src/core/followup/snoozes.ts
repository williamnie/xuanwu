import type { AppSubjectRow } from "../../app/appSubjectsContract.ts";
import type { Core } from "../core.ts";
import { collectSubjectFacts, type SubjectFact } from "../subjectFacts.ts";
import { subjectVersion } from "../subjects.ts";
import { Refused } from "../turn.ts";
import { addDate, localInstant } from "./time.ts";

interface SnoozeRow { subject_key: string; basis: string; until_at: number | null; version: number }
// 关闭只对这一版有效。与定时稍后共用一条记录，没有唤醒时间。
const dismissed = (saved: SnoozeRow | undefined, decision: Decision) => saved?.basis === `dismissed:${decision.version}`;
type Decision = AppSubjectRow["pending"][number];

export class Snoozes {
  constructor(private readonly core: Core) {}

  private adjusted(decision: Decision, saved: SnoozeRow | undefined): Decision {
    if (!saved || saved.basis !== decision.version) return decision;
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
        until === "dismiss" ? `dismissed:${found.version}` : found.version, until === "dismiss" ? null : until);
      core.journal.add("mark", { text: until === "dismiss" ? `关闭提醒 ${key}` : until === null ? `提前取回 ${key}` : `稍后再看 ${key}` });
      return this.adjusted(found, store.get<SnoozeRow>("select * from snoozes where subject_key=?", key));
    });
  }

  project(input: SubjectFact[]) {
    const saved = new Map(this.core.store.all<SnoozeRow>("select * from snoozes").map(one => [one.subject_key, one]));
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
