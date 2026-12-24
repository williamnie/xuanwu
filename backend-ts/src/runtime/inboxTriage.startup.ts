import { kickAutoProject } from "../http/readApiDomain.ts";
import { bt } from "../i18n/text.ts";
import { sendContactMessage } from "../pi/contact/contactDelivery.ts";
import { runInboxProposalsAutonomy } from "../http/pi/piInboxAutonomyExecution.ts";
import { runStandingAsks } from "../http/pi/standingApi.ts";
import type { PiActionDecisionContext } from "../http/pi/piActionDecision.ts";
import { dirname } from "node:path";
import type { RunnerDatabase } from "../db/database.ts";
import type { EventBus } from "../events/bus.ts";
import { publishInboxChatUpdated } from "../http/pi/piInboxApi.ts";
import { createInboxScheduler } from "../pi/inbox/inboxScheduler.ts";
import { createPiTriageModel, piTriageModelConfigured } from "../pi/inbox/triageModel.ts";
import { createBrainModel, type BrainPurpose } from "../pi/brain/brainModel.ts";
import { createInboxTriageHandler, type TriageModel } from "../pi/inbox/triageRunner.ts";
import { autoTriageEnabled, initializeAutoTriage } from "../pi/inbox/triageSettings.ts";
import { createInboxPacer, createJevPaceClassifier, type PaceClassifier } from "../pi/inbox/triagePacing.ts";
import { reviewSelfReplies } from "../pi/inbox/selfReplyReview.ts";
import { closeAnsweredReviews } from "../pi/inbox/selfReplySupersede.ts";
import { remindUntouchedMatters } from "../pi/backstop/remind.ts";
import { recordSilentIgnoreFeedback } from "../pi/feedback/behaviorFeedback.ts";
import { requeueNewKinds, settleHandlingCases } from "../pi/precedents/handlingCaseSettle.ts";
import { refreshStaleProfiles } from "../pi/projectProfile/profileRefresh.ts";
import { refreshPersonTopics } from "../pi/circle/personTopics.ts";
import { startReplyShadowRuntime } from "./replyShadow.startup.ts";
import { startSkillDiscoveryRuntime } from "./skillDiscovery.startup.ts";

const SELF_REPLY_REVIEW_INTERVAL_MS = 30_000;
const PERSON_TOPICS_INTERVAL_MS = 3 * 60 * 60_000;
const BACKSTOP_INTERVAL_MS = 2 * 60_000;
const HANDLING_CASE_INTERVAL_MS = 30 * 60_000;
/** 启动后先把分拣用得上的先例（交付分支、提交）补齐，不和别的消息排队。 */
const HANDLING_CASE_FIRST_MS = 60_000;
const HANDLING_CASE_QUICK_MAX = 60;

export function startInboxTriageRuntime(db: RunnerDatabase, bus: EventBus, options: {
  actionContext?: Omit<PiActionDecisionContext, "database" | "bus">;
  model?: TriageModel; modelAvailable?: () => boolean; intervalMs?: number; paceClassifier?: PaceClassifier
} = {}) {
  initializeAutoTriage(db);
  try {
    const closed = closeAnsweredReviews(db);
    if (closed > 0) console.info(JSON.stringify({ event: "inbox.answered_reviews_closed", count: closed }));
  } catch (error) { console.warn("[inbox] closing answered reviews failed:", error instanceof Error ? error.message : error); }
  // 分拣节奏：Jev 判断说完了 / 紧急就提前分拣，判断不了照旧等静默窗（triagePacing）。
  const pacer = createInboxPacer(db, {
    classifier: options.paceClassifier ?? createJevPaceClassifier(db),
    enabled: () => autoTriageEnabled(db),
    onChatChanged: id => publishInboxChatUpdated(bus, id, "triage_state")
  });
  const scheduler = createInboxScheduler(db, {
    triage: createInboxTriageHandler(db, { model: options.model ?? createPiTriageModel(db), dataDir: dirname(db.path),
      pace: (chatId, lastPendingId) => pacer.decisionFor(chatId, lastPendingId),
      onProposalsCreated: ids => runInboxProposalsAutonomy({ ...options.actionContext, database: db, bus }, ids),
      onIssueResumed: ({ issueId, projectId, eventId }) => {
        bus.publish({ type: "issue.status_changed", issueId, projectId, payload: JSON.stringify({ status: "todo" }) });
        kickAutoProject({ ...options.actionContext, database: db, bus }, projectId);
        sendContactMessage(db, { kind: "pi_user_notice", idempotencyKey: `inbox-resume:${issueId}:${eventId}`,
          issueID: issueId, projectID: projectId, text: bt("b.pi.inbox.triageIssueFollowup.notice", { id: issueId }) });
      },
      onStandingAsks: ids => runStandingAsks({ ...options.actionContext, database: db, bus }, ids),
      onWithdrawNotices: notices => { for (const notice of notices) sendContactMessage(db, {
        kind: "pi_user_notice", idempotencyKey: notice.key, issueID: notice.issue_id, text: notice.text
      }); } }),
    modelAvailable: options.modelAvailable ?? (() => piTriageModelConfigured(db)),
    autoEnabled: () => autoTriageEnabled(db),
    onChatChanged: id => publishInboxChatUpdated(bus, id, "triage_state")
  });
  scheduler.start(options.intervalMs);
  pacer.start();
  const stopReplyShadow = startReplyShadowRuntime(db);
  const stopSkillDiscovery = startSkillDiscoveryRuntime(db);
  // 你回过之后，看看会话里开着的待办 / 工程活是不是已经办完（personal-agent-experience 5.1）。
  // 三个后台用途各记各的调用；测试注入的 options.model 仍然优先。
  const model = (purpose: BrainPurpose) => options.model ?? createBrainModel(db, purpose);
  const available = options.modelAvailable ?? (() => piTriageModelConfigured(db));
  const reviewAbort = new AbortController();
  let reviewing: Promise<unknown> | null = null;
  const reviewTimer = setInterval(() => {
    if (reviewing || !available() || !autoTriageEnabled(db)) return;
    reviewing = reviewSelfReplies(db, model("self_reply_review"), new Date(), reviewAbort.signal)
      .catch((error) => console.warn("[inbox] self-reply review failed:", error instanceof Error ? error.message : error))
      .finally(() => { reviewing = null; });
  }, SELF_REPLY_REVIEW_INTERVAL_MS);
  // 项目名片按业务增量低频刷新（每项目 48h 冷却 + 仅新记忆/新纠错/新分拣结论达标才跑，不看 git commit，避免白烧 token）；
  // 同时给常联系的人写"最近在聊"（personal-agent-experience 10.5）。
  let refreshing: Promise<unknown> | null = null;
  const refreshTimer = setInterval(() => {
    if (refreshing || !available()) return;
    refreshing = refreshStaleProfiles(db, { model: model("project_profile"), signal: reviewAbort.signal })
      .then(() => refreshPersonTopics(db, model("person_topics"), new Date(), reviewAbort.signal))
      .catch((error) => console.warn("[profiles] background refresh failed:", error instanceof Error ? error.message : error))
      .finally(() => { refreshing = null; });
  }, PERSON_TOPICS_INTERVAL_MS);
  // 消息处理完以后，看用户最后做了什么，记成先例，分拣时用（ADR-XW-0103 §5）。
  // 卡片没人理、用户也没动手的事，替用户记着（ADR-XW-0103 §6）。不调模型。
  const backstopTimer = setInterval(() => {
    try { remindUntouchedMatters(db); } catch (error) { console.warn("[backstop] remind failed:", error instanceof Error ? error.message : error); }
    try { recordSilentIgnoreFeedback(db); } catch (error) { console.warn("[feedback] silent ignore scan failed:", error instanceof Error ? error.message : error); }
  }, BACKSTOP_INTERVAL_MS);
  let settling: Promise<unknown> | null = null;
  const settle = () => {
    if (settling || !available() || !autoTriageEnabled(db)) return;
    try { requeueNewKinds(db); } catch (error) { console.warn("[precedents] requeue failed:", error instanceof Error ? error.message : error); }
    settling = settleHandlingCases(db, model("handling_case"), { signal: reviewAbort.signal, onlyQuickKinds: true, max: HANDLING_CASE_QUICK_MAX })
      .then(() => settleHandlingCases(db, model("handling_case"), { signal: reviewAbort.signal }))
      .catch((error) => console.warn("[precedents] settle failed:", error instanceof Error ? error.message : error))
      .finally(() => { settling = null; });
  };
  const firstSettle = setTimeout(settle, HANDLING_CASE_FIRST_MS);
  const settleTimer = setInterval(settle, HANDLING_CASE_INTERVAL_MS);
  return async () => {
    clearInterval(backstopTimer);
    clearTimeout(firstSettle);
    clearInterval(settleTimer);
    clearInterval(reviewTimer);
    clearInterval(refreshTimer);
    reviewAbort.abort();
    const shadowStopped = stopReplyShadow();
    const discoveryStopped = stopSkillDiscovery();
    pacer.stop();
    scheduler.stop();
    await pacer.idle();
    await scheduler.idle();
    await reviewing;
    await refreshing;
    await settling;
    await shadowStopped;
    await discoveryStopped;
  };
}
