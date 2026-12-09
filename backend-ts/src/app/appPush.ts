import { appCardPushPriority, auditPushSuppression, reserveOrdinaryPush } from "./appPushPolicy.ts";
import { setAppPushActive } from "./appPushRecipients.ts";
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../db/database.ts";
import type { AppFeedUpdates, FeedNotice } from "./appFeedUpdates.ts";
import { getInboxDecision, getInboxDecisionByProposal } from "../db/repositories/inbox/inboxDecisions.ts";
import { isOnDuty, readUserSchedule, todayAt } from "../pi/contact/userSchedule.ts";
import { projectAppFeed } from "./feedProjection.ts";
import type { AppCard, AppFeedPage } from "./appContract.ts";
import type { AppPushTestResult } from "./appPushContract.ts";
import { appIsOnline, appOfflineGraceUntil, subscribeAppPresence } from "./appPresence.ts";
import { FcmClient, type PushResult, type PushHealth, type SessionPushNotice } from "./fcm.ts";
import { agentSessionPromptTitle } from "./externalAgentSessions.ts";
import { LINKED_CONTINUATION_INTENT } from "./linkedSessionContinuations.ts";
import { EXTERNAL_AGENTS, type ExternalAgent } from "./sessionContinuationTypes.ts";
import { sessionNotifyMode, type SessionNotifyMode } from "./sessionNotifyMode.ts";
import { appContactCardTarget, isAppContactMessage, isUrgentAppContactMessage } from "../pi/contact/appContactDelivery.ts";
import { bt } from "../i18n/text.ts";

type Pending = { id: string; revision: string; group_key: string; urgent: number };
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
/**
 * 普通桌面会话只推「在问你（decide）」，选「不推送」时静默；
 * 玄武主动转入的续聊（linked_continuation）跑完 / 提问 / 失败都需要回流通知，不受桌面会话静默开关影响。
 */
const isLinkedContinuationCard = (card: AppCard | undefined) =>
  card?.subject_ref.type === "agent_session" && card.intent === LINKED_CONTINUATION_INTENT;

const pushes = (card: AppCard, mode: SessionNotifyMode) => {
  if (card.subject_ref.type === "agent_session") {
    if (isLinkedContinuationCard(card)) return card.kind === "decide" || card.kind === "delivered";
    return mode !== "off" && card.kind === "decide";
  }
  return card.kind === "decide" && card.subject_ref.type !== "skill_candidate";
};
/** Session title only: never pass body/source (reply, branch, machine) to FCM. */
function pushText(db: RunnerDatabase, card: AppCard): SessionPushNotice | undefined {
  if (card.subject_ref.type !== "agent_session") return;
  const agent = card.subject_ref.id.split(":")[0] as ExternalAgent;
  if (!EXTERNAL_AGENTS.includes(agent)) return;
  const project = card.facts?.find(fact => fact.key === "project" || fact.label === "项目")?.value ?? "";
  const headline = isLinkedContinuationCard(card) && card.headline ? card.headline : agentSessionPromptTitle(db, card.subject_ref.id);
  return { agent, project, headline, question: card.kind === "decide" };
}
type StoredCard = Pending & { kind: string; pending: number };
/** 同一张非紧急卡在冷却窗口内已成功推送过时，不因 running→decide 反复重弹推送。 */
const SAME_CARD_COOLDOWN_MS = 15 * 60 * 1000;

function recentlyPushedCard(db: RunnerDatabase, cardId: string, now: Date): boolean {
  const since = new Date(now.getTime() - SAME_CARD_COOLDOWN_MS).toISOString();
  return Boolean(db.sqlite.query<{ ok: number }, [string, string]>(
    "select 1 as ok from app_push_audit where card_id=? and result='OK' and created_at>=? limit 1"
  ).get(cardId, since));
}

function reconcilePushCards(db: RunnerDatabase, cards: AppCard[], page: AppFeedPage, now = new Date()): void {
  const stored = db.sqlite.query<StoredCard, []>("select id,kind,revision,pending,group_key,urgent from app_push_cards").all();
  const byId = new Map(stored.map(row => [row.id, row]));
  const mode = sessionNotifyMode(db);
  const candidates = cards.map(card => {
    const origin = pushOrigin(db, card);
    const priority = isLinkedContinuationCard(card) && card.kind === "delivered" ? "ordinary" : appCardPushPriority(card, origin.urgent);
    const enabled = pushes(card, mode);
    return {
      id: card.id, kind: card.kind as string, revision: card.updated_at,
      push: enabled && priority !== "silent",
      suppressed: enabled && priority === "silent",
      origin: { ...origin, group: priority === "ordinary" ? `ordinary:${origin.group}` : origin.group }
    };
  });
  for (const item of page.items) {
    if (item.type !== "brief" || !db.sqlite.query("select 1 from pi_briefs where id=? and delivery_status='app_delivered' and read_at=''").get(item.brief_id)) continue;
    candidates.push({ id: item.id, kind: "brief", revision: item.at, push: true, suppressed: false, origin: { group: "briefs", urgent: false } });
  }
  // T1：联系我写进信息流的玄武消息也推送（只推最近 24 小时的，避免历史消息首次对账时补推）。
  const contactSince = now.getTime() - 86_400_000;
  for (const item of page.items) {
    if (item.type !== "message" || item.role !== "xuanwu" || Date.parse(item.at) < contactSince || !isAppContactMessage(db, item.id)) continue;
    const urgent = isUrgentAppContactMessage(db, item.id);
    candidates.push({ id: item.id, kind: "contact", revision: item.at, push: true, suppressed: false, origin: { group: urgent ? "contact" : "ordinary:contact", urgent } });
  }
  const ids = new Set(candidates.map(card => card.id));
  const absent = stored.filter(row => !ids.has(row.id) && (row.kind !== "absent" || row.pending !== 0));
  const changed: Array<{ row: StoredCard; resetDelivery: boolean; suppressed: boolean }> = [];
  for (const card of candidates) {
    const old = byId.get(card.id);
    const origin = card.origin;
    const cooledDown = !origin.urgent && !card.id.startsWith("agent_session:") && old?.kind !== card.kind && card.push && recentlyPushedCard(db, card.id, now);
    const row: StoredCard = { id: card.id, kind: card.kind, revision: card.revision,
      pending: card.push && !cooledDown && (old?.kind !== card.kind || old.pending === 1) ? 1 : 0,
      group_key: origin.group, urgent: origin.urgent ? 1 : 0 };
    if (old && old.kind === row.kind && old.revision === row.revision && old.pending === row.pending && old.group_key === row.group_key && old.urgent === row.urgent) continue;
    changed.push({ row, resetDelivery: old?.kind !== card.kind && !cooledDown, suppressed: card.suppressed });
  }
  if (!absent.length && !changed.length) return;
  db.transaction(() => {
    for (const row of absent) db.sqlite.run("update app_push_cards set kind='absent',pending=0 where id=?", [row.id]);
    const midnight = changed.some((entry) => entry.suppressed) ? todayAt(now, readUserSchedule(db).timezone, "00:00").toISOString() : "";
    for (const { row, resetDelivery, suppressed } of changed) {
      if (suppressed) auditPushSuppression(db, row.id, "SILENT", now, midnight);
      if (resetDelivery) db.sqlite.run("delete from app_push_deliveries where card_id=?", [row.id]);
      db.sqlite.run(`insert into app_push_cards(id,kind,revision,pending,group_key,urgent) values(?,?,?,?,?,?)
        on conflict(id) do update set kind=excluded.kind,revision=excluded.revision,pending=excluded.pending,group_key=excluded.group_key,urgent=excluded.urgent`,
        [row.id, row.kind, row.revision, row.pending, row.group_key, row.urgent]);
    }
  }).immediate();
}
/** Durable edge detection: unchanged cached pages only check outstanding deliveries. */
export async function flushAppPush(db: RunnerDatabase, sender: Sender, now = new Date(), page = projectAppFeed(db, now).page, reconcileCards = true) {
  const started = performance.now();
  const currentTime = () => now.getTime() + performance.now() - started;
  const updatedCards = reconcileCards ? page.items.flatMap(item => item.type === "card" ? [item.card] : []) : null;
  if (updatedCards) reconcilePushCards(db, updatedCards, page, now);
  const pending = db.sqlite.query<Pending, []>("select id,revision,group_key,urgent from app_push_cards where pending=1 order by rowid").all();
  if (!pending.length) return;
  const cards = updatedCards ?? page.items.flatMap(item => item.type === "card" ? [item.card] : []);
  if (appIsOnline(db, now.getTime())) return;
  // 「立即」提醒的会话卡和玄武主动转入的续聊卡不等刚离开 App 的宽限期；其它卡仍等。
  const graceUntil = () => appOfflineGraceUntil(db, currentTime());
  const skipsGrace = sessionNotifyMode(db) === "immediate";
  const isSession = (id: string) => cards.some(card => card.id === id && card.subject_ref.type === "agent_session" && card.kind === "decide");
  const bypassesGrace = (id: string) => {
    const card = cards.find(item => item.id === id);
    return card?.kind === "decide" && (isLinkedContinuationCard(card) || (skipsGrace && card.subject_ref.type === "agent_session"));
  };
  const inGrace = graceUntil() > currentTime();
  if (inGrace && !pending.some(row => bypassesGrace(row.id))) return;
  const schedule = readUserSchedule(db);
  const quiet = schedule.off_duty.hold_notices && !isOnDuty(schedule, now);
  const groups = new Map<string, Pending[]>();
  for (const row of pending) {
    if (inGrace && !bypassesGrace(row.id)) continue;
    if (quiet && !row.urgent && !isSession(row.id)) continue;
    groups.set(row.group_key, [...groups.get(row.group_key) ?? [], row]);
  }
  for (const [group, rows] of groups) {
    const last = db.sqlite.query<{ last_sent: number }, [string]>("select last_sent from app_push_groups where id=?").get(group);
    // First card alerts immediately; subsequent cards in the minute share one replacement notification.
    if (last && now.getTime() - last.last_sent < 60_000) continue;
    const devices = db.sqlite.query<{ id: string; push_token: string }, []>("select id,push_token from app_devices where revoked_at='' and scope='app' and push_token<>''").all();
    if (!devices.length) continue;
    const lastCard = cards.find(card => card.id === rows.at(-1)!.id);
    const sessionNotice = lastCard ? pushText(db, lastCard) : undefined;
    let attempted = false;
    for (const device of devices) {
      // Foregrounding, revocation and an already handled card win over queued work.
      if (appIsOnline(db, currentTime()) || (graceUntil() > currentTime() && !rows.every(row => bypassesGrace(row.id))) || !db.sqlite.query("select 1 from app_devices where id=? and push_token=? and revoked_at=''").get(device.id, device.push_token)) continue;
      const activeRows = rows.filter(row => db.sqlite.query("select 1 from app_push_cards where id=? and pending=1").get(row.id));
      if (!activeRows.length) continue;
      if (activeRows.every(row => db.sqlite.query("select 1 from app_push_deliveries where card_id=? and device_id=?").get(row.id, device.id))) continue;
      if (!attempted && group.startsWith("ordinary:")
        && !reserveOrdinaryPush(db, `budget:${createHash("sha256").update(JSON.stringify([group, rows.map((row) => [row.id, row.revision])])).digest("hex")}`, now, schedule.timezone)) {
        db.transaction(() => {
          const midnight = todayAt(now, schedule.timezone, "00:00").toISOString();
          for (const row of rows) {
            auditPushSuppression(db, row.id, "DAILY_BUDGET", now, midnight);
            db.sqlite.run("update app_push_cards set pending=0 where id=?", [row.id]);
          }
        }).immediate();
        break;
      }
      if (!attempted) db.sqlite.run("insert into app_push_groups values(?,?) on conflict(id) do update set last_sent=excluded.last_sent", [group, now.getTime()]);
      attempted = true;
      // Claim before the network request: a crash or unknown outcome must not resend.
      for (const row of activeRows) db.sqlite.run("insert or ignore into app_push_deliveries values(?,?)", [row.id, device.id]);
      const messageID = rows.at(-1)!.id;
      const contact = messageID.startsWith("contact:");
      const result: PushResult = await sender.send(device.push_token, contact ? appContactCardTarget(db, messageID) : messageID, page.status.waiting,
        createHash("sha256").update(group).digest("hex").slice(0, 24), contact ? bt("b.app.appPush.1") : undefined, sessionNotice);
      testHealth.delete(db);
      for (const row of activeRows) {
        db.sqlite.run("insert into app_push_audit(card_id,device_id,result,created_at) values(?,?,?,?)", [row.id, device.id, result, now.toISOString()]);
        if (result === "AUTH_ERROR" || result === "UNAVAILABLE") db.sqlite.run("delete from app_push_deliveries where card_id=? and device_id=?", [row.id, device.id]);
      }
      if (result === "UNREGISTERED" || result === "INVALID_ARGUMENT") db.sqlite.run("update app_devices set push_token='' where id=? and push_token=?", [device.id, device.push_token]);
      // Unknown outcomes count as attempted: never resend a possibly delivered push.
    }
    for (const row of rows) {
      const remaining = db.sqlite.query(`select 1 from app_devices d where d.revoked_at='' and d.scope='app' and d.push_token<>''
        and not exists(select 1 from app_push_deliveries p where p.card_id=? and p.device_id=d.id) limit 1`).get(row.id);
      if (!remaining) db.sqlite.run("update app_push_cards set pending=0 where id=?", [row.id]);
    }
  }
}
const workers = new WeakMap<RunnerDatabase, FcmClient>();
const testHealth = new WeakMap<RunnerDatabase, PushHealth>();
/** Explicit self-test bypasses foreground/quiet-hour policy and targets only this phone. */
export async function testAppPush(db: RunnerDatabase, deviceId: string, sender: Sender | undefined = workers.get(db)): Promise<AppPushTestResult> {
  const device = db.sqlite.query<{ push_token: string }, [string]>("select push_token from app_devices where id=? and scope='app' and revoked_at=''").get(deviceId);
  let result: AppPushTestResult["result"] = !sender ? "NOT_CONFIGURED" : !device?.push_token ? "UNREGISTERED" : "UNKNOWN";
  if (device?.push_token && sender) {
    try { result = await sender.send(device.push_token, "push-test", 0, `test:${deviceId}`, bt("b.app.appPush.2")); } catch { result = "UNKNOWN"; }
  }
  const at = new Date().toISOString();
  db.sqlite.run("insert into app_push_audit(card_id,device_id,result,created_at) values(?,?,?,?)", ["push-test", deviceId, result, at]);
  if (device && (result === "UNREGISTERED" || result === "INVALID_ARGUMENT")) db.sqlite.run("update app_devices set push_token='' where id=? and push_token=?", [deviceId, device.push_token]);
  const health = workers.get(db)?.health;
  testHealth.set(db, { status: result === "NOT_CONFIGURED" ? "not_configured" : result === "OK" ? "ready" : result === "AUTH_ERROR" ? "auth_error" : "delivery_error",
    last_failure_at: result === "NOT_CONFIGURED" ? null : result === "OK" ? health?.last_failure_at ?? null : at, next_attempt_at: result === "NOT_CONFIGURED" ? null : health?.next_attempt_at ?? null });
  return { result };
}
export function appPushHealth(db: RunnerDatabase): PushHealth {
  return testHealth.get(db) ?? workers.get(db)?.health ?? { status: "not_configured", last_failure_at: null, next_attempt_at: null };
}
export function startAppPush(db: RunnerDatabase, updates: AppFeedUpdates, file = process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE, suppliedSender?: FcmClient): void {
  if ((!file && !suppliedSender) || workers.has(db)) return;
  const sender = suppliedSender ?? new FcmClient(file!);
  let running = false, stopped = false;
  let previousPage: AppFeedPage | undefined;
  const tick = async (readPage: AppFeedUpdates["readPage"], notice: FeedNotice = { changed: true, heartbeat: false }) => {
    // Heartbeats reuse the feed cache, but still flush offline grace, leases and retries.
    if (running || stopped) return;
    running = true;
    try {
      const page = readPage();
      await flushAppPush(db, sender, new Date(), page, notice.changed || page !== previousPage);
      previousPage = page;
    } catch { if (!stopped) sender.recordFailure("delivery_error"); /* Never log credentials or payloads. */ }
    finally { running = false; }
  };
  const unsubscribe = updates.subscribe(tick);
  const unsubscribePresence = subscribeAppPresence(db, () => { void tick(updates.readPage, { changed: false, heartbeat: false }); });
  const close = db.close.bind(db);
  db.close = () => { stopped = true; unsubscribe(); unsubscribePresence(); workers.delete(db); setAppPushActive(db, false); testHealth.delete(db); close(); };
  workers.set(db, sender);
  setAppPushActive(db, true);
  void tick(updates.readPage);
}
