import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../db/database.ts";
import type { AppFeedUpdates } from "./appFeedUpdates.ts";
import { getInboxDecision, getInboxDecisionByProposal } from "../db/repositories/inbox/inboxDecisions.ts";
import { isOnDuty, readUserSchedule } from "../pi/contact/userSchedule.ts";
import { projectAppFeed } from "./feedProjection.ts";
import type { AppCard } from "./appContract.ts";
import { appIsOnline } from "./appPresence.ts";
import { FcmClient, type PushResult, type PushHealth } from "./fcm.ts";

type Pending = { id: string; group_key: string; urgent: number };
type Sender = Pick<FcmClient, "send">;
/** Only typed source hints count, never an @ substring in message text. */
export function pushOrigin(db: RunnerDatabase, card: AppCard) {
  // Several prompts from one blocked run share a notification; quiet hours still apply (ADR 2.5).
  if (card.subject_ref.type === "agent_session") return { group: `session:${card.subject_ref.id}`, urgent: false };
  if (card.subject_ref.type === "run") return { group: `run:${card.subject_ref.id}`, urgent: false };
  const decision = card.subject_ref.type === "inbox_decision" ? getInboxDecision(db, Number(card.subject_ref.id)) : card.subject_ref.type === "action_proposal" ? getInboxDecisionByProposal(db, card.subject_ref.id) : null;
  if (!decision && db.sqlite.query("select 1 from app_plans where proposal_id=?").get(card.subject_ref.id)) return { group: "xuanwu-mobile", urgent: false };
  if (!decision) return { group: card.id, urgent: false };
  const group = `inbox:${decision.inbox_chat_id}`;
  if (decision.conclusion === "ignore") return { group, urgent: false };
  const chat = db.sqlite.query<{ chat_type: string }, [number]>("select chat_type from inbox_chats where id=?").get(decision.inbox_chat_id);
  const urgent = chat?.chat_type === "group" && decision.event_ids.some(id => {
    const event = db.sqlite.query<{ raw_json: string }, [number]>("select raw_json from external_events where id=? and is_self=0").get(id);
    try { return JSON.parse(event?.raw_json ?? "{}").hints?.mentions_self === true; } catch { return false; }
  });
  return { group, urgent };
}
const pushes = (card: AppCard) => card.kind === "decide" || card.subject_ref.type === "agent_session";
/** Notification line without any message body: only the agent name (ADR 4). */
function pushText(card: AppCard): string | undefined {
  return card.subject_ref.type === "agent_session" ? `${card.subject_ref.id.split(":")[0]} 跑完了，等你看看` : undefined;
}
/** Durable edge detection: edits to an existing decide card do not alert again. */
export async function flushAppPush(db: RunnerDatabase, sender: Sender, now = new Date(), page = projectAppFeed(db, now).page) {
  const cards = page.items.flatMap(item => item.type === "card" ? [item.card] : []);
  const online = appIsOnline(db, now.getTime());
  db.transaction(() => {
    const ids = new Set(cards.map(c => c.id));
    for (const row of db.sqlite.query<{ id: string }, []>("select id from app_push_cards").all()) {
      if (!ids.has(row.id)) db.sqlite.run("update app_push_cards set kind='absent',pending=0 where id=?", [row.id]);
    }
    for (const card of cards) {
      const old = db.sqlite.query<{ kind: string; pending: number }, [string]>("select kind,pending from app_push_cards where id=?").get(card.id);
      if (old?.kind !== card.kind) db.sqlite.run("delete from app_push_deliveries where card_id=?", [card.id]);
      const origin = pushOrigin(db, card);
      // Decide cards alert; so does a desktop session that finished unseen (ADR 2.11), once per appearance.
      const pending = !online && pushes(card) && (old?.kind !== card.kind || old.pending === 1);
      db.sqlite.run(`insert into app_push_cards(id,kind,revision,pending,group_key,urgent) values(?,?,?,?,?,?)
        on conflict(id) do update set kind=excluded.kind,revision=excluded.revision,pending=excluded.pending,group_key=excluded.group_key,urgent=excluded.urgent`,
      [card.id, card.kind, card.updated_at, pending ? 1 : 0, origin.group, origin.urgent ? 1 : 0]);
    }
  }).immediate();
  if (online) return;
  const schedule = readUserSchedule(db);
  const quiet = schedule.off_duty.hold_notices && !isOnDuty(schedule, now);
  const pending = db.sqlite.query<Pending, []>("select id,group_key,urgent from app_push_cards where pending=1 order by rowid").all();
  const groups = new Map<string, Pending[]>();
  for (const row of pending) {
    if (quiet && !row.urgent) continue;
    groups.set(row.group_key, [...groups.get(row.group_key) ?? [], row]);
  }
  for (const [group, rows] of groups) {
    const last = db.sqlite.query<{ last_sent: number }, [string]>("select last_sent from app_push_groups where id=?").get(group);
    // First card alerts immediately; subsequent cards in the minute share one replacement notification.
    if (last && now.getTime() - last.last_sent < 60_000) continue;
    const devices = db.sqlite.query<{ id: string; push_token: string }, []>("select id,push_token from app_devices where revoked_at='' and push_token<>''").all();
    if (!devices.length) continue;
    db.transaction(() => {
      for (const row of rows) db.sqlite.run("update app_push_cards set pending=0 where id=?", [row.id]);
      db.sqlite.run("insert into app_push_groups values(?,?) on conflict(id) do update set last_sent=excluded.last_sent", [group, now.getTime()]);
    }).immediate();
    for (const device of devices) {
      // Recheck after every awaited request: revocation or foregrounding wins over a queued send.
      if (appIsOnline(db) || !db.sqlite.query("select 1 from app_devices where id=? and push_token=? and revoked_at=''").get(device.id, device.push_token)) continue;
      if (rows.every(row => db.sqlite.query("select 1 from app_push_deliveries where card_id=? and device_id=?").get(row.id, device.id))) continue;
      const last = cards.find(card => card.id === rows.at(-1)!.id);
      const result: PushResult = await sender.send(device.push_token, rows.at(-1)!.id, page.status.waiting,
        createHash("sha256").update(group).digest("hex").slice(0, 24), last ? pushText(last) : undefined);
      for (const row of rows) {
        db.sqlite.run("insert into app_push_audit(card_id,device_id,result,created_at) values(?,?,?,?)", [row.id, device.id, result, now.toISOString()]);
        if (result !== "AUTH_ERROR" && result !== "UNAVAILABLE") db.sqlite.run("insert or ignore into app_push_deliveries values(?,?)", [row.id, device.id]);
      }
      if (result === "UNREGISTERED" || result === "INVALID_ARGUMENT") db.sqlite.run("update app_devices set push_token='' where id=? and push_token=?", [device.id, device.push_token]);
      // Unknown delivery is deliberately not retried (could have reached FCM).
      if (result === "AUTH_ERROR" || result === "UNAVAILABLE") for (const row of rows) db.sqlite.run("update app_push_cards set pending=1 where id=? and (kind='decide' or id like 'agent_session:%')", [row.id]);
    }
  }
}
const workers = new WeakMap<RunnerDatabase, FcmClient>();
export function appPushHealth(db: RunnerDatabase): PushHealth {
  return workers.get(db)?.health ?? { status: "not_configured", last_failure_at: null, next_attempt_at: null };
}
export function startAppPush(db: RunnerDatabase, updates: AppFeedUpdates, file = process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE): void {
  if (!file || workers.has(db)) return;
  const sender = new FcmClient(file);
  let running = false, stopped = false;
  const tick = async (readPage: AppFeedUpdates["readPage"], notice = { changed: true }) => {
    // 只在信息流有变化（或兜底周期到期）时检查推送；心跳不读库。
    if (running || stopped || !notice.changed) return;
    running = true;
    try { await flushAppPush(db, sender, new Date(), readPage()); } catch { if (!stopped) sender.recordFailure("delivery_error"); /* Never log credentials or payloads. */ }
    finally { running = false; }
  };
  const unsubscribe = updates.subscribe(tick);
  const close = db.close.bind(db);
  db.close = () => { stopped = true; unsubscribe(); workers.delete(db); close(); };
  workers.set(db, sender);
  void tick(updates.readPage);
}
