/**
 * 分拣节奏：每来一条他人消息，就请 Jev 看一眼这段话，决定还要不要按静默窗等下去。
 *
 * - 说完了的请求 / 通知：只等 PACE_SETTLE_SEC（防对方紧接着补一句）就分拣；
 * - 紧急：马上分拣；
 * - 说完了的闲聊：也提前，并且分拣时不调大模型直接 ignore（你 30 分钟内说过话时照常分拣，"好的"可能是在答你）；
 * - 还有下文、说不清、Jev 不可用 / 超时 / 出错：什么都不改，照旧按静默窗等。
 *
 * 只会把 due_at 往前提，不会推后；新消息入库会按静默窗重算 due_at，下一轮再看新的这段。
 * 判断结果留在内存里给分拣用；服务重启后丢失只意味着按老规矩等。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { firstPendingInboxEventId, listInboxChatMessages } from "../../db/repositories/inbox/inboxEvents.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import {
  callJevHostTool, DEFAULT_PREFILTER_THRESHOLD, INPUT_LIMITS, JEV_CHAT_KINDS, probability, safeReason,
  type InboxPrefilterInput, type JevChatKind, type JevHostDependencies
} from "./triagePrefilter.ts";
import { SEGMENT_MAX_MESSAGES } from "./inboxScheduler.ts";

export const JEV_PACE_TOOL_NAME = "jev_pace_chat";
/** 判为说完了以后，最后一条消息之后再等多久（18% 的追加消息在 10 秒内到）。 */
export const PACE_SETTLE_SEC = 10;
export const PACE_COMPLETE_MIN = 0.8;
export const PACE_URGENT_MIN = 0.8;
/** 你最近说过话时不跳过分拣：和本地闲聊预筛一致。 */
export const PACE_RECENT_SELF_MS = 30 * 60_000;
export const PACER_INTERVAL_MS = 2000;
const PACER_CONCURRENCY = 3;
const PACER_MEMORY = 500;

const COMPLETENESS = ["complete", "more_coming", "unclear"] as const;
const URGENCY = ["urgent", "normal"] as const;
type Completeness = typeof COMPLETENESS[number];

export type PaceVerdict =
  | {
    status: "observed"; model: string;
    kind: JevChatKind; kindP: number;
    completeness: Completeness; completeP: number;
    urgentP: number;
  }
  | { status: "unavailable"; reason: string; model?: string };

export type PaceClassifier = (input: InboxPrefilterInput, signal: AbortSignal) => Promise<PaceVerdict>;

export type PaceDecision = {
  /** 最后一条消息之后多少秒分拣；undefined 表示照旧等 */
  settleSec?: number;
  /** 分拣时不调大模型，整段 ignore */
  skip: boolean;
  reason: "urgent" | "complete" | "chitchat" | "wait" | "unavailable";
  model?: string;
  kind?: JevChatKind;
  chitchat?: number;
  completeness?: Completeness;
  complete?: number;
  urgent?: number;
  duration_ms?: number;
  unavailable?: string;
};

/** 按 Jev 的三问给出节奏。`recentSelf`：你 30 分钟内在这个会话说过话。 */
export function decidePace(verdict: PaceVerdict, recentSelf: boolean): PaceDecision {
  if (verdict.status !== "observed") return { skip: false, reason: "unavailable", unavailable: verdict.reason, model: verdict.model };
  const base = {
    model: verdict.model, kind: verdict.kind, completeness: verdict.completeness,
    complete: verdict.completeP, urgent: verdict.urgentP, ...(verdict.kind === "chitchat" ? { chitchat: verdict.kindP } : {})
  };
  if (verdict.kind !== "chitchat" && verdict.urgentP >= PACE_URGENT_MIN) return { ...base, settleSec: 0, skip: false, reason: "urgent" };
  const complete = verdict.completeness === "complete" && verdict.completeP >= PACE_COMPLETE_MIN;
  if (!complete) return { ...base, skip: false, reason: "wait" };
  if (verdict.kind === "request" || verdict.kind === "notification") return { ...base, settleSec: PACE_SETTLE_SEC, skip: false, reason: "complete" };
  if (verdict.kind === "chitchat" && verdict.kindP >= DEFAULT_PREFILTER_THRESHOLD) {
    return { ...base, settleSec: PACE_SETTLE_SEC, skip: !recentSelf, reason: "chitchat" };
  }
  return { ...base, skip: false, reason: "wait" };
}

/** 段内他人待分拣消息组成 Jev 输入（本人消息不发送）；超长时保留最近的部分。 */
export function paceInput(chat: { source: string; chat_type: string }, texts: string[]): InboxPrefilterInput {
  const lines = texts.map((text) => redactSensitiveText(text.replace(/\s+/g, " ").trim())).filter(Boolean);
  let body = lines.join("\n");
  if (body.length > INPUT_LIMITS.body) body = body.slice(body.length - INPUT_LIMITS.body);
  return {
    title: `${chat.source} ${chat.chat_type === "group" ? "group" : "direct"} chat, pending messages in order`.slice(0, INPUT_LIMITS.title),
    body,
    latest_message: (lines.at(-1) ?? "").slice(-INPUT_LIMITS.latest_message)
  };
}

/** 运行时节奏分类器：调 Jev 包里的 `jev_pace_chat`。 */
export function createJevPaceClassifier(db: RunnerDatabase, dependencies: JevHostDependencies = {}): PaceClassifier {
  return async (input, signal) => {
    let verdict: PaceVerdict | undefined;
    const result = await callJevHostTool(db, {
      tool: JEV_PACE_TOOL_NAME, source: "inbox_pace", input, signal,
      description: "Host-only Inbox pacing: whether a chat segment is finished, its kind and urgency."
    }, dependencies, (output, model) => (verdict = parseJevPaceOutput(output, model)));
    if (result.status === "unavailable") return { status: "unavailable", reason: result.reason, model: result.model };
    return verdict!;
  };
}

/** 校验 `jev_pace_chat` 的输出；不合法一律视为不可用。 */
export function parseJevPaceOutput(output: unknown, fallbackModel = ""): PaceVerdict {
  const value = record(output);
  if (value.status === "unavailable") return { status: "unavailable", reason: safeReason(value.reason), model: fallbackModel };
  const invalid: PaceVerdict = { status: "unavailable", reason: "invalid_response", model: fallbackModel };
  const model = typeof value.model === "string" && /^jev-[a-z0-9.-]{1,80}$/.test(value.model) ? value.model : "";
  if (value.status !== "observed" || !model) return invalid;
  const kind = answer(value.chat_kind, JEV_CHAT_KINDS);
  const completeness = answer(value.completeness, COMPLETENESS);
  const urgency = answer(value.urgency, URGENCY);
  if (!kind || !completeness || !urgency) return invalid;
  return {
    status: "observed", model, kind: kind.choice, kindP: kind.probabilities[kind.choice],
    completeness: completeness.choice, completeP: completeness.probabilities.complete, urgentP: urgency.probabilities.urgent
  };
}

function answer<T extends string>(value: unknown, choices: readonly T[]): { choice: T; probabilities: Record<T, number> } | null {
  const raw = record(value);
  const probabilities = record(raw.probabilities);
  const parsed = {} as Record<T, number>;
  for (const choice of choices) {
    const p = probability(probabilities[choice]);
    if (p === null) return null;
    parsed[choice] = p;
  }
  if (!choices.includes(raw.choice as T)) return null;
  return { choice: raw.choice as T, probabilities: parsed };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export type InboxPacer = {
  /** 扫一次在等的会话，对还没看过的新段调 Jev；返回本次发起的判断数 */
  tick(): number;
  /** 分拣用：这个会话最后一条待分拣消息是 `lastPendingId` 时的判断 */
  decisionFor(chatId: number, lastPendingId: number): PaceDecision | undefined;
  idle(): Promise<void>;
  start(intervalMs?: number): () => void;
  stop(): void;
};

export type InboxPacerOptions = {
  classifier: PaceClassifier;
  now?: () => Date;
  /** 自动分拣关闭时不判断（手动分拣不需要节奏） */
  enabled?: () => boolean;
  onChatChanged?: (chatId: number) => void;
  onError?: (error: unknown) => void;
};

type WaitingChat = { id: number; source: string; chat_type: string; last_event_at: string; last_self_at: string; due_at: string; last_pending: number };

export function createInboxPacer(db: RunnerDatabase, options: InboxPacerOptions): InboxPacer {
  const clock = options.now ?? (() => new Date());
  const report = options.onError ?? ((error: unknown) => console.warn("[inbox] pacer error:", error instanceof Error ? error.message : error));
  const decisions = new Map<number, { lastPendingId: number; decision: PaceDecision }>();
  const running = new Map<number, Promise<void>>();
  let controller = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;

  const remember = (chatId: number, lastPendingId: number, decision: PaceDecision) => {
    decisions.delete(chatId);
    decisions.set(chatId, { lastPendingId, decision });
    while (decisions.size > PACER_MEMORY) decisions.delete(decisions.keys().next().value!);
  };

  const assess = async (chat: WaitingChat): Promise<void> => {
    const first = firstPendingInboxEventId(db, chat.id);
    const pending = listInboxChatMessages(db, chat.id, { afterId: first - 1, uptoId: chat.last_pending })
      .filter((event) => event.inbox_status === "pending" && !event.is_self).slice(-SEGMENT_MAX_MESSAGES);
    if (!pending.length) return;
    const started = performance.now();
    let verdict: PaceVerdict;
    try {
      verdict = await options.classifier(paceInput(chat, pending.map((event) => event.content)), controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      verdict = { status: "unavailable", reason: "classifier_error" };
      report(error);
    }
    const now = clock();
    const recentSelf = chat.last_self_at !== "" && Date.parse(chat.last_self_at) >= now.getTime() - PACE_RECENT_SELF_MS;
    const decision = { ...decidePace(verdict, recentSelf), duration_ms: Math.round(performance.now() - started) };
    remember(chat.id, chat.last_pending, decision);
    if (decision.settleSec === undefined) return;
    const due = new Date(Math.max(now.getTime(), Date.parse(chat.last_event_at) + decision.settleSec * 1000)).toISOString();
    // 只在这段话没变（没有新消息、没被领取、没在退避）时提前；你在这期间说了话也算变了，照旧等。
    const result = db.sqlite.run(
      `update inbox_chats set due_at=?, updated_at=? where id=? and state='collecting' and attempts=0 and manual_queued=0
       and last_event_at=? and due_at>?`,
      [due, now.toISOString(), chat.id, chat.last_event_at, due]
    );
    if (Number(result.changes ?? 0) === 1) {
      try { options.onChatChanged?.(chat.id); } catch (error) { report(error); }
    }
  };

  const tick = (): number => {
    if (controller.signal.aborted) return 0;
    if (options.enabled && !safe(options.enabled, report)) return 0;
    const free = PACER_CONCURRENCY - running.size;
    if (free <= 0) return 0;
    const waiting = db.sqlite.query<WaitingChat, [string]>(
      `select c.id, c.source, c.chat_type, c.last_event_at, c.last_self_at, c.due_at,
         (select max(e.id) from external_events e where e.inbox_chat_id=c.id and e.inbox_status='pending' and e.is_self=0) as last_pending
       from inbox_chats c where c.state='collecting' and c.attempts=0 and c.manual_queued=0 and c.due_at>? order by c.due_at`
    ).all(clock().toISOString());
    let launched = 0;
    for (const chat of waiting) {
      if (launched >= free) break;
      if (!chat.last_pending || running.has(chat.id) || decisions.get(chat.id)?.lastPendingId === chat.last_pending) continue;
      launched++;
      const work = assess(chat).catch(report).finally(() => { running.delete(chat.id); });
      running.set(chat.id, work);
    }
    return launched;
  };

  return {
    tick,
    decisionFor(chatId, lastPendingId) {
      const entry = decisions.get(chatId);
      return entry && entry.lastPendingId === lastPendingId ? entry.decision : undefined;
    },
    idle: async () => { while (running.size > 0) await Promise.allSettled([...running.values()]); },
    start(intervalMs = PACER_INTERVAL_MS) {
      if (controller.signal.aborted) controller = new AbortController();
      if (timer) return () => this.stop();
      timer = setInterval(() => { try { tick(); } catch (error) { report(error); } }, intervalMs);
      return () => this.stop();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      controller.abort(new Error("inbox pacer stopped"));
    }
  };
}

function safe(check: () => boolean, report: (error: unknown) => void): boolean {
  try { return check(); } catch (error) { report(error); return false; }
}

/** 写进 `prefilter_json.pace` 的节奏判断，不含消息原文。 */
export function paceSummary(decision: PaceDecision | undefined): Record<string, unknown> | undefined {
  if (!decision) return undefined;
  return Object.fromEntries(Object.entries(decision).filter(([, value]) => value !== undefined));
}
