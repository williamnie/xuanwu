/**
 * 「等主人太久」（v0.4.0 M2.6）：确定性规则，不调模型。原来放在主动回合（proactiveTurn.ts）里，
 * M2.8 合成一个大脑后主动回合整个拆掉，只剩这一步。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { readContactSettings } from "../contact/contactSettings.ts";
import { appendMatterEvent, matterForEntity } from "../matters/matterStore.ts";
import { listBrainEvents, type BrainEvent } from "./brainLedger.ts";

/** 只看最近一天里还在等的事，更早的交给简报。 */
const EVENT_LOOKBACK_MS = 24 * 60 * 60_000;

/**
 * 午间回合与事件回合已拆除（14 天线上：午间 10 次全部没说话；事件 14 次、说话 5 次，和主 Pi 的 Matter 事件重叠）。
 * 现在只做确定性的一步：账本里 needs_owner 的事等了 wait_minutes 还没处理、且属于某件 Matter 时，
 * 给那件事写一条 owner_waiting 待决事件，由玄武在后台回合里决定要不要推。同一事项只写一次（事件去重键）。
 * 不属于任何 Matter 的（比如单独的待批动作）留给简报的「还等你的」。
 */
export function raiseOwnerWaitingOnce(db: RunnerDatabase, options: { now?: Date } = {}): { status: "skipped" | "raised"; reason: string; count?: number } {
  const now = options.now ?? new Date();
  const settings = readContactSettings(db);
  if (!settings.proactive.enabled) return { status: "skipped", reason: "disabled" };
  const cutoff = now.getTime() - settings.proactive.wait_minutes * 60_000;
  const recent = listBrainEvents(db, { sinceTime: new Date(now.getTime() - EVENT_LOOKBACK_MS), limit: 100 });
  const seen = new Set<string>();
  let count = 0;
  for (const event of [...recent].reverse()) {
    if (event.importance !== "needs_owner" || !event.subject_ref || seen.has(event.subject_ref)) continue;
    seen.add(event.subject_ref);
    if (Date.parse(event.created_at) > cutoff || !stillWaiting(db, event, recent)) continue;
    const matterId = matterOfSubject(db, event.subject_ref);
    if (matterId === null) continue;
    const created = appendMatterEvent(db, {
      matterId, kind: "owner_waiting", dedupeKey: `owner_waiting:${event.subject_ref}`, needsDecision: true, now,
      payload: { subject_ref: event.subject_ref, title: event.title, waiting_since: event.created_at }
    });
    if (created.inserted) count += 1;
  }
  return count ? { status: "raised", reason: "owner_waiting", count } : { status: "skipped", reason: "nothing_due" };
}

function matterOfSubject(db: RunnerDatabase, ref: string): number | null {
  const [kind, id] = splitRef(ref);
  if (kind === "proposal") return matterForEntity(db, "pi_action_proposal", id);
  if (kind === "issue") return matterForEntity(db, "issue", id);
  return null;
}

/** 有权威表的引用读权威表；其余看账本里之后有没有同一事项的新记录（用户处理过通常会留一行）。 */
function stillWaiting(db: RunnerDatabase, event: BrainEvent, recent: BrainEvent[]): boolean {
  const [kind, id] = splitRef(event.subject_ref);
  if (kind === "proposal") {
    const row = db.sqlite.query<{ status: string }, [string]>("select status from pi_action_proposals where id=?").get(id);
    return row?.status === "proposed";
  }
  if (kind === "pi_action") {
    const row = db.sqlite.query<{ status: string }, [string]>("select status from pi_actions where id=?").get(id);
    return row?.status === "pending";
  }
  return !recent.some(other => other.id > event.id && other.subject_ref === event.subject_ref && other.origin !== "proactive");
}

function splitRef(ref: string): [string, string] {
  const index = ref.indexOf(":");
  return index < 0 ? [ref, ""] : [ref.slice(0, index), ref.slice(index + 1)];
}
