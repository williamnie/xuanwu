/**
 * ADR-XW-0104：玄武在后台办事的入口。每 10 秒看一眼有没有该办的事，主人点了批准之类的事件来了就马上看。
 * 模型回合可能跑很久，所以不放在自动管理的调度周期里排队，每件事各跑各的。
 */
import type { RunnerDatabase } from "../db/database.ts";
import type { AppEvent, EventBus } from "../events/bus.ts";
import type { PiConversationContext } from "../http/pi/piConversationApi.ts";
import { INBOX_CHAT_UPDATED_EVENT } from "../http/pi/piInboxApi.ts";
import { continueChatsWithActionResults } from "../http/pi/piConversationActionResults.ts";
import { MATTER_DRAFT_SEND_BLOCKED_EVENT } from "../pi/matters/matterDrafts.ts";
import { runMatterSessions, type MatterDecide, type MatterRunResult } from "../pi/matters/matterSession.ts";
import { offerOwnerTodos } from "../pi/matters/ownerPromises.ts";
import { startProjectLoop } from "../runner/projectLoopManager.ts";
import { errorMessage } from "../util/values.ts";

const POLL_MS = 10_000;
const WAKE_DELAY_MS = 200;
/** 动作有了下落、主人改了事项、点发送时发现草稿过时、分拣刚出结论：不等下一次轮询。 */
const WAKE_EVENTS = new Set([MATTER_DRAFT_SEND_BLOCKED_EVENT, INBOX_CHAT_UPDATED_EVENT, "pi.action_completed", "pi.action_failed", "pi.action_rejected", "pi.action_changes_requested", "matter.updated"]);

export type MatterSessionRuntimeOptions = {
  chat?: Omit<PiConversationContext, "bus" | "database">;
  decide?: MatterDecide; pollMs?: number; onSettled?: (result: MatterRunResult) => void;
};

export function startMatterSessionRuntime(db: RunnerDatabase, bus: EventBus, options: MatterSessionRuntimeOptions = {}): () => void {
  const chat: PiConversationContext = { ...options.chat, bus, database: db };
  const runtime = {
    bus, providers: options.chat?.providers,
    onIssueEnqueued: (projectId: string) => {
      if (options.chat?.providers) startProjectLoop({ bus, database: db, providers: options.chat.providers }, projectId, { forceOnce: true });
    }
  };
  let stopped = false;
  let wakeTimer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    if (stopped) return;
    void runMatterSessions(db, { decide: options.decide, runtime })
      .then((result) => options.onSettled?.(result))
      .catch((error) => { if (!stopped) console.warn("[matters] running matter sessions failed:", errorMessage(error)); });
    void offerOwnerTodos(db)
      .then((offered) => { if (offered > 0) for (const type of ["app.feed_changed", "attention.rule_updated"] as const) bus.publish({ type }); })
      .catch((error) => { if (!stopped) console.warn("[matters] offering todos failed:", errorMessage(error)); });
    void continueChatsWithActionResults(chat)
      .catch((error) => { if (!stopped) console.warn("[action-results] returning results to chats failed:", errorMessage(error)); });
  };
  const wakeSoon = () => { wakeTimer ??= setTimeout(() => { wakeTimer = undefined; run(); }, WAKE_DELAY_MS); };
  const stopObserving = bus.observe((event: AppEvent) => {
    if (WAKE_EVENTS.has(event.type)) wakeSoon();
  });
  const poll = setInterval(run, options.pollMs ?? POLL_MS);
  return () => {
    stopped = true;
    stopObserving();
    clearInterval(poll);
    clearTimeout(wakeTimer);
  };
}
