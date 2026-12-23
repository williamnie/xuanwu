import { devDeploymentProposal } from "../pi/issues/devDeploymentFollowup.ts";
import { selfStartFromPayload } from "../pi/actions/inboxSelfStart.ts";
import { precedentAskCard } from "../pi/precedents/precedentAskItem.ts";
import { todoOfferCard } from "../pi/inbox/todoOffer.ts";
import { listAppMessageTools } from "./appMessageTools.ts";
import { handoffResultText } from "../domain/handoff/acceptedDelivery.ts";
import { skillCandidateCard } from "./skillCards.ts";
import { SKILL_CANDIDATE_ACTION } from "../skills/business/skillCandidates.ts";
import { activeWorkCounts, isQueuedWork } from "./queuedWork.ts";
import { ruleSuggestionCard } from "./ruleSuggestionCard.ts";
import { ownSessionLinkCard } from "../pi/ownSessions/ownSessionLinkItem.ts";
import { ownSessionDoneCard } from "../pi/ownSessions/ownSessionDone.ts";
import type { SoulChange } from "./soulChangeContract.ts";
import { readFeedCardStates, type FeedCardState } from "./feedCardStates.ts";
import { pendingProviderApprovals, rememberAppRun } from "./appRunAccess.ts";
import { getRun, listLatestRunsForWorkIDs } from "../db/repositories/runs.ts";
import type { RunID, WorkID } from "../domain/run/contracts.ts";
import type { RunnerDatabase } from "../db/database.ts";
import type { ActionProposalRecord } from "../db/repositories/pi/actionProposals.ts";
import { findSelfReplyForProposal } from "../pi/feedback/behaviorFeedback.ts";
import { getMatter, matterForEntity } from "../pi/matters/matterStore.ts";
import { getActionProposal, listActionProposals } from "../db/repositories/pi/actionProposals.ts";
import { getAttentionInboxItem } from "../db/repositories/intakeRuns.ts";
import { getInboxDecisionByProposal } from "../db/repositories/inbox/inboxDecisions.ts";
import { countOpenTodos } from "../pi/inbox/todos.ts";
import { readInboxPersonalItems } from "../http/work/commandCenterInboxItems.ts";
import { readInboxAttention } from "../http/work/commandCenterAttentionDetails.ts";
import { commandCenterSectionReaders } from "../http/work/commandCenterApi.ts";
import { commandCenterInboxReaders } from "../http/work/commandCenterInbox.ts";
import { listBriefs } from "../pi/briefs/briefs.ts";
import type { AppCard, AppFeedItem, AppFeedPage } from "./appContract.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { listProjects } from "../db/repositories/projects.ts";
import { proposalCardId } from "./cardIdentity.ts";
import { unseenAgentSessionCards } from "./externalAgentSessions.ts";
import { linkedContinuationCards } from "./linkedSessionContinuations.ts";
import { continuationApprovalCards } from "./continuationApprovals.ts";
import { listAppMessageAttachments } from "./appMessageAttachments.ts";
import { listAppMessageCardRefs } from "./appMessageCardRefs.ts";
import { bt } from "../i18n/text.ts";

/** 交付记录的摘要写给审计看；手机上只留验收说明本身。 */
export function deliveryBody(summary: string): string {
  // 有写给主人的结果就只给结果，验收说明留在电脑上的交付记录里。
  const result = handoffResultText(summary);
  if (result) return result;
  return summary
    .replace(/本凭证关联执行事实[^。\n]*。\s*/g, "")
    .replace(/PI 已接受任务「[^」\n]*」。\s*/g, "")
    .replace(/(^|\n)\s*验收说明[:：]\s*/g, "$1")
    .trim();
}

export type CardTarget = { kind: "rule_suggestion" | "own_session_link" | "own_session_done" | "precedent_ask" | "todo_offer" | "proposal" | "todo" | "attention" | "work" | "handoff" | "review" | "engineering" | "approval" | "session_approval" | "agent_session"; id: string; issueId?: number; revision?: number; reviewKind?: "acceptance" | "decision" | "risk_acceptance" };
export type ProjectedFeed = { page: AppFeedPage; targets: Map<string, CardTarget>; timings: Array<[string, number]> };
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const str = (value: unknown) => typeof value === "string" ? value : "";
const secondary = (): AppCard["secondary"] => ([
  { label: bt("b.app.feedProjection.1"), decision: "request_changes" }, { label: bt("b.app.feedProjection.2"), decision: "reject" }, { label: bt("b.app.feedProjection.3"), decision: "snooze" }
]);

/** 已交付卡在手机信息流里保留的天数。 */
export const DELIVERED_CARD_DAYS = 3;

/** Reuses desktop read authorities; only presentation and stable card identity live here. */
export function projectAppFeed(db: RunnerDatabase, now = new Date(), { includeHiddenDeliveries = false } = {}): ProjectedFeed {
  // 分段耗时，经 Server-Timing 响应头暴露，用于线上排查。
  const timings: Array<[string, number]> = [];
  let lastMark = performance.now();
  const mark = (name: string) => { const at = performance.now(); timings.push([name, at - lastMark]); lastMark = at; };
  const cards = new Map<string, AppCard>();
  const hiddenDeliveries = new Set<string>();
  const targets = new Map<string, CardTarget>();
  const originByWork = new Map<string, string>();
  for (const proposal of listActionProposals(db, { status: "approved" })) {
    const action = proposal.actions[0];
    if (proposal.actions.length === 1 && action.type === "issue.create" && typeof action.result?.id === "number") {
      originByWork.set(`xw:work:issues:${action.result.id}`, proposalCardId(db, proposal.id));
    }
  }
  const workCardId = (workId: string) => originByWork.get(workId) ?? `work:${workId}`;
  const attentionStates = new Map<string, FeedCardState | null>();
  const runRefs = new Map<string, { run_id: string; provider: string } | null>();
  const runRefQuery = db.sqlite.query<{ run_id: string; provider: string }, [string]>("select run_id, provider from issue_runs where run_id=?");
  const runRef = (id: string) => {
    if (!runRefs.has(id)) runRefs.set(id, runRefQuery.get(id) ?? null);
    return runRefs.get(id)!;
  };
  const add = (card: AppCard, target: CardTarget) => {
    const state = attentionStates.has(card.id) ? attentionStates.get(card.id) : db.sqlite.query<FeedCardState, [string]>(
      "select * from app_card_state where id=?"
    ).get(card.id);
    if (state && state.snoozed_until > now.toISOString()) return;
    if (state?.revised_by_user && target.kind === "proposal") { card.revised_by_user = true; card.previous_body = state.previous_body ?? undefined; }
    if (state && state.updated_at > card.updated_at) card.updated_at = state.updated_at;
    if (target.kind === "handoff" && state?.hidden_handoff_id === target.id && state.hidden_handoff_revision === card.hide_delivery_revision) {
      hiddenDeliveries.add(card.id);
    }
    if(card.run_ref) {
      const canonical = card.run_ref.run_id.startsWith("xw:run:") ? card.run_ref.run_id : `xw:run:issue_runs:${card.run_ref.run_id}`;
      // 只需要 id 和 provider：完整 getRun 会重建进度投影（扫该 Run 的 issue.log），每张卡一次太贵。
      const run=runRef(canonical);
      if(run)card.run_ref={run_id:run.run_id,agent:run.provider};
      rememberAppRun(db,card.run_ref.run_id,now);
      const notes=db.sqlite.query<{text:string},[string]>("select text from app_run_messages where run_id=? and noted_at<>'' and undone_at='' order by created_at desc limit 3").all(card.run_ref.run_id);
      if(notes.length)card.facts=[...(card.facts??[]),...notes.map(n=>({label:bt("b.app.feedProjection.4"),value:n.text}))];
    }
    if (card.matter_id === undefined) {
      const matterId = cardMatterId(db, target);
      if (matterId !== null) card.matter_id = matterId;
    }
    cards.set(card.id, card); targets.set(card.id, target);
  };
  const seen = new Set<string>();
  mark("approved_origins");
  for (const row of readInboxPersonalItems(db, now)) {
    const item = row.inbox;
    const working = str(item?.working) ? [{ label: bt("b.pi.backstop.workingLabel"), text: str(item?.working) }] : [];
    if (item?.kind === "own_session_done") {
      const card = ownSessionDoneCard(db, Number(item.attention_item_id));
      if (card) add(card, { kind: "own_session_done", id: String(item.attention_item_id) });
      continue;
    }
    if (item?.kind === "todo_offer") {
      const card = todoOfferCard(db, Number(item.attention_item_id));
      if (card) add(card, { kind: "todo_offer", id: String(item.attention_item_id) });
      continue;
    }
    if (item?.kind === "precedent_ask") {
      const card = precedentAskCard(db, Number(item.attention_item_id));
      if (card) add({ ...card, evidence: [...working, ...(card.evidence ?? [])] }, { kind: "precedent_ask", id: String(item.attention_item_id) });
      continue;
    }
    if (item?.kind === "own_session_link") {
      const card = ownSessionLinkCard(db, Number(item.attention_item_id));
      if (card) add(card, { kind: "own_session_link", id: String(item.attention_item_id) });
      continue;
    }
    if (item?.kind === "rule_suggestion") {
      const card = ruleSuggestionCard(db, Number(item.attention_item_id));
      if (card) add(card, { kind: "rule_suggestion", id: String(item.attention_item_id) });
      continue;
    }
    if (item?.kind === "engineering") {
      const issue = getIssue(db, Number(item.issue_id));
      if (!issue || !row.work_id) continue;
      if (issue.status === "triage" && waitingOnOthers(db, "issue", issue.id)) continue;
      const source = [str(item.project_name) || issue.project_id, `#${issue.id}`].filter(Boolean).join(" · ");
      add({ schema: "app.card.v1", id: workCardId(row.work_id), kind: "decide", tone: "run", label: bt("b.app.feedProjection.5"),
        subject_ref: { type: "work", id: row.work_id }, headline: issue.title,
        body: str(item.plan), risk: "high", source: source || undefined,
        primary: { label: bt("b.app.feedProjection.6"), decision: "approve" }, secondary: secondary().filter(action => action.decision !== "request_changes"),
        evidence: [...working, { label: bt("b.app.feedProjection.7"), text: str(item.quote) }, { label: bt("b.app.feedProjection.8"), text: str(item.reason) }].filter(evidence => evidence.text),
        updated_at: issue.updated_at
      }, { kind: "engineering", id: String(issue.id) });
      continue;
    }
    if (!item || !["reply_draft", "reminder", "triage_issue", "todo", "skill_run"].includes(str(item.kind))) continue;
    const proposalId = str(item.proposal_id);
    const proposal = proposalId ? getActionProposal(db, proposalId) : null;
    const decision = proposalId ? getInboxDecisionByProposal(db, proposalId) : null;
    const todoId = Number(item.attention_item_id);
    const todo = !proposal ? getAttentionInboxItem(db, todoId) : null;
    if (!proposal && !todo) continue;
    if (proposal) {
      seen.add(proposal.id);
      if (proposal.actions[0]?.payload.dev_delivery_followup === true) continue;
      // 玄武已判断这件在等别人（如同事说「我给春博看看」）：先不问你开不开工，等对方有回音、事情重新打开再出现。
      if (item.kind === "triage_issue" && waitingOnOthers(db, "pi_action_proposal", proposal.id)) continue;
    }
    const id = decision ? `inbox:${decision.id}` : proposal ? `proposal:${proposal.id}` : `todo:${todoId}`;
    const chat = object(item.chat);
    const reply = item.kind === "reply_draft";
    const projectSelection = item.kind === "triage_issue" ? issueProjectSelection(db, proposal) : { needsProject: false };
    const primary = projectSelection.needsProject
      ? (projectSelection.choices?.length ? { label: bt("b.app.feedProjection.pickProject"), decision: "approve" as const } : undefined)
      : { label: reply ? bt("b.app.feedProjection.16") : todo ? bt("b.app.feedProjection.17") : item.kind === "skill_run" ? bt("b.app.feedProjection.run") : bt("b.app.feedProjection.18"), decision: "approve" as const };
    add({
      schema: "app.card.v1", id, kind: "decide", tone: "wait",
      intent: ({ reply_draft: "reply", reminder: "reminder", triage_issue: "task", todo: "todo", skill_run: "skill_run" } as Record<string, string>)[str(item.kind)],
      // 待办是你自己要做的事，不用你定：卡片只当新待办的提醒，标签不带「要你定」，也不计入 waiting。
      label: item.kind === "todo" ? bt("b.app.feedProjection.12") : bt("b.app.feedProjection.14", { value: { reply_draft: bt("b.app.feedProjection.9"), reminder: bt("b.app.feedProjection.10"), triage_issue: bt("b.app.feedProjection.11"), skill_run: bt("b.app.feedProjection.13") }[str(item.kind)] }),
      subject_ref: { type: decision ? "inbox_decision" : "action_proposal", id: String(decision?.id ?? proposal?.id ?? todoId) },
      headline: str(item.title) || str(item.summary) || bt("b.app.feedProjection.15"),
      body: str(item.draft) || str(item.body) || str(item.summary) || undefined,
      source: str(chat.label) ? `${chat.label} · ${str(chat.source)}` : undefined,
      evidence: [
        ...working,
        ...(Array.isArray(proposal?.actions[0]?.payload.verification_refs)
          ? proposal.actions[0].payload.verification_refs.filter((ref): ref is string => typeof ref === "string")
            .map((ref) => ({ label: bt("b.app.feedProjection.8"), text: ref, source_ref: ref })) : []),
        ...(str(item.quote) ? [{ label: bt("b.app.feedProjection.7"), text: str(item.quote) }] : []),
        ...(str(item.reason) ? [{ label: bt("b.app.feedProjection.8"), text: str(item.reason) }] : [])
      ],
      risk: reply || item.risk !== "low" ? "high" : "low",
      facts: proposal ? selfReplyFacts(db, proposal) : undefined,
      ...(proposal?.actions[0]?.payload.self_start
        ? { self_start: selfStartFromPayload(proposal.actions[0].payload.self_start) } : {}),
      ...(projectSelection.choices?.length ? { choices: projectSelection.choices, default_choice: projectSelection.defaultChoice } : {}),
      primary,
      secondary: todo ? secondary().filter(action => action.decision !== "request_changes") : secondary(),
      updated_at: proposal?.updated_at ?? todo!.updated_at
    }, { kind: proposal ? "proposal" : "todo", id: proposal?.id ?? String(todoId) });
  }
  mark("personal_items");
  for (const proposal of listActionProposals(db, { status: "proposed" })) {
    if (seen.has(proposal.id)) continue;
    if (proposal.actions[0]?.type === SKILL_CANDIDATE_ACTION) { add(skillCandidateCard(proposal, proposalCardId(db, proposal.id)), { kind: "proposal", id: proposal.id }); continue; }
    const plan=db.sqlite.query<{provider:string;acceptance:string;parent_run_id:string;parent_summary:string},[string]>("select provider,acceptance,parent_run_id,parent_summary from app_plans where proposal_id=?").get(proposal.id);
    const payload=proposal.actions[0]?.payload;
    const projectSelection = plan ? { needsProject: false } : issueProjectSelection(db, proposal);

    add({ schema: "app.card.v1", id: proposalCardId(db, proposal.id), kind: "decide", tone: "wait", intent: "plan", label: bt("b.app.feedProjection.19"),
      subject_ref: { type: "action_proposal", id: proposal.id }, headline: proposal.summary || bt("b.app.feedProjection.20"),
      risk: proposal.actions.every(action => action.risk === "low") ? "low" : "high",
      ...(projectSelection.choices?.length ? { choices: projectSelection.choices, default_choice: projectSelection.defaultChoice } : {}),
      primary: projectSelection.needsProject
        ? (projectSelection.choices?.length ? { label: bt("b.app.feedProjection.pickProject"), decision: "approve" } : undefined)
        : { label: plan ? bt("b.app.feedProjection.6") : bt("b.app.feedProjection.18"), decision: "approve" },
      facts: plan ? [{key:"project",label:bt("b.app.feedProjection.project"),value:String(payload?.project_id)},{key:"what",label:bt("b.app.feedProjection.what"),value:String(payload?.body).split("\n\n验收：")[0]!.split("\n\n上次 Run：")[0]!},{key:"acceptance",label:bt("b.app.feedProjection.21"),value:plan.acceptance},{key:"provider",label:bt("b.app.feedProjection.22"),value:plan.provider},...(plan.parent_run_id ? [{label:bt("b.app.feedProjection.23"),value:plan.parent_run_id},{label:bt("b.app.feedProjection.24"),value:plan.parent_summary.slice(0,400)}] : [])] : undefined,
      secondary: plan ? secondary() : secondary().filter(action => action.decision !== "request_changes"),
      evidence: proposal.actions.map(action => ({ label: action.type, text: action.summary || action.rationale || action.type })),
      updated_at: proposal.updated_at
    }, { kind: "proposal", id: proposal.id });
  }
  mark("proposals");
  const attentionRows = readInboxAttention(db, now);
  const attentionCardIDs = attentionRows.flatMap((row) => {
    const refs = row.attention?.source_refs;
    const action = Array.isArray(refs) ? refs.map(object).find(ref => ref.authority === "pi_actions") : undefined;
    return action ? [`action:${str(action.local_id)}`] : [];
  });
  for (const [id, state] of readFeedCardStates(db, attentionCardIDs)) attentionStates.set(id, state);
  for (const row of attentionRows) {
    if (!row.attention || !row.attention_id) continue;
    const item = row.attention;
    const refs = Array.isArray(item.source_refs) ? item.source_refs.map(object) : [];
    // Proposal-backed Inbox items were projected above. Only Gate actions belong here.
    const action = refs.find(ref => ref.authority === "pi_actions");
    if (!action) continue;
    const details = object(item.details);
    const id = `action:${str(action.local_id)}`;
    // host_shell 的单条简单命令可以「以后都允许」这个程序。
    const program = str(details.always_allow_program);
    add({ schema: "app.card.v1", id, kind: "decide", tone: "wait", intent: "action", label: bt("b.app.feedProjection.25"),
      subject_ref: { type: "action_proposal", id: str(action.local_id) }, headline: str(details.title) || str(item.summary),
      soul_change: details.soul_change as SoulChange | undefined,
      body: str(item.summary), risk: "high", primary: { label: bt("b.app.feedProjection.18"), decision: "approve" },
      secondary: program ? [{ label: bt("b.app.feedProjection.26", { program }), decision: "approve_always" as const }, ...secondary()] : secondary(),
      updated_at: str(item.updated_at)
    }, { kind: "attention", id: row.attention_id });
  }
  mark("attention");
  const readers = commandCenterSectionReaders(db);
  const input = { limit: 100, now };
  for (const raw of readers.active_work(input).items ?? []) {
    const item = object(raw), run = object(item.latest_run);
    const detail = str(run.id) ? getRun(db,str(run.id) as RunID) : null;
    const queued = isQueuedWork(item.status, run.status);
    const interrupted = !queued && detail?.attempts.at(-1)?.status === "interrupted";
    if (!["running", "recovering"].includes(str(run.status)) && item.status !== "todo" && !interrupted) continue;
    const id = workCardId(str(item.id));
    add({ schema: "app.card.v1", id, kind: interrupted ? "decide" : "running", tone: interrupted ? "problem" : "run", ...(queued && !interrupted ? { intent: "queued" } : {}), label: interrupted ? bt("b.app.feedProjection.27") : queued ? bt("b.app.feedProjection.queued") : bt("b.app.feedProjection.28"),
      subject_ref: { type: "work", id: str(item.id) }, headline: str(item.title), risk: "low", secondary: interrupted ? [{label:bt("b.app.feedProjection.3"),decision:"snooze"}] : [],
      primary: interrupted ? {label:bt("b.app.feedProjection.29"),decision:"approve"} : undefined,
      choices: interrupted ? [{id:"continue",label:bt("b.app.feedProjection.30"),detail:bt("b.app.feedProjection.31")},{id:"stay_stopped",label:bt("b.app.feedProjection.32")}] : undefined,
      default_choice: interrupted ? "stay_stopped" : undefined,
      progress: { stage: queued ? bt("b.app.feedProjection.33") : str(run.phase) || bt("b.app.feedProjection.34") },
      run_ref: str(run.id) ? { run_id: str(run.id), agent: str(run.provider) || "agent" } : undefined, updated_at: str(run.updated_at) || str(item.updated_at)
    }, { kind: "work", id: str(item.id) });
  }
  mark("active_work");
  // 交付卡只是告知，不需要处理：只放最近几天的，更早的在网页任务列表里看，不在手机首页堆积。
  const deliveredSince = now.getTime() - DELIVERED_CARD_DAYS * 86_400_000;
  const deliveries = (readers.recent_deliveries(input).items ?? []).map(object)
    .filter(item => Date.parse(str(item.updated_at)) >= deliveredSince);
  // 一次批量取各 Work 的最新 Run，不再每条交付查一次（接口单次最多 100 个 Work）。
  const latestByWork = new Map<string, { id: string; provider: string }>();
  const deliveryWorkIDs = [...new Set(deliveries.map(item => str(item.work_id)).filter(Boolean))];
  for (let offset = 0; offset < deliveryWorkIDs.length; offset += 100) {
    for (const run of listLatestRunsForWorkIDs(db, deliveryWorkIDs.slice(offset, offset + 100) as WorkID[])) latestByWork.set(run.work_id, run);
  }
  for (const item of deliveries) {
    const issue = object(item.issue);
    const id = workCardId(str(item.work_id));
    const latest = latestByWork.get(str(item.work_id));
    const deploy = devDeploymentProposal(db, str(item.id));
    if (cards.has(id)) continue;
    add({ schema: "app.card.v1", id, kind: "delivered", tone: "done", label: bt("b.app.feedProjection.35"),
      subject_ref: { type: "handoff", id: str(item.id) }, headline: str(issue.title) || str(item.summary) || bt("b.app.feedProjection.36"),
      body: deliveryBody(str(item.summary)) || undefined, source: str(item.project_id) || undefined,
      facts: deliveryFacts(db, Number(item.risk_count), Number(issue.id)),
      risk: "low", secondary: [], ...(deploy ? { primary: { label: deploy.summary, decision: "approve" as const } } : {}),
      hide_delivery_revision: Number(item.revision), updated_at: str(deploy?.updated_at ?? item.updated_at),
      run_ref: latest ? {run_id:latest.id,agent:latest.provider} : undefined, followup_available: issue.status === "done"
    }, { kind: "handoff", id: str(item.id) });
  }
  mark("recent_deliveries");
  for (const row of commandCenterInboxReaders(db, () => []).human_review()) {
    const review = row.request;
    if (!review || !row.work_id) continue;
    const issue = getIssue(db, review.issue_id);
    const issueTitle = issue?.title?.trim() || "";
    const source = [issue?.project_id, issue ? `#${issue.id}` : ""].filter(Boolean).join(" · ") || undefined;
    const question = review.question.trim();
    const recommendation = review.recommendation?.trim() || "";
    const bodyParts = issueTitle
      ? [question, recommendation ? bt("b.app.feedProjection.reviewRecommendation", { text: recommendation }) : ""].filter(Boolean)
      : [recommendation].filter(Boolean);
    add({ schema: "app.card.v1", id: workCardId(row.work_id), kind: "decide", tone: "run", intent: "acceptance",
      label: review.kind === "acceptance" ? bt("b.app.feedProjection.39") : bt("b.app.feedProjection.reviewConfirm"),
      subject_ref: { type: "work", id: row.work_id },
      headline: issueTitle || question,
      source,
      body: bodyParts.join("\n\n") || undefined, risk: "high", review_kind: review.kind, followup_available: review.kind === "acceptance",
      primary: { label: bt("b.app.feedProjection.40"), decision: "approve" },
      secondary: [
        ...(review.kind !== "risk_acceptance" ? [{ label: bt("b.app.feedProjection.1"), decision: "request_changes" as const }] : []),
        ...(review.kind !== "acceptance" ? [{ label: bt("b.app.feedProjection.41"), decision: "reject" as const }] : [])
      ],
      evidence: review.acceptance_summary.map(text => ({ label: bt("b.app.feedProjection.42"), text })), updated_at: review.created_at,
      run_ref: review.origin_run_id ? { run_id: review.origin_run_id, agent: "agent" } : undefined
    }, { kind: "review", id: review.id, issueId: review.issue_id, revision: review.revision, reviewKind: review.kind });
  }
  // Coding agents blocked on a permission prompt (ADR 2.10): every live run, not only runs opened on the phone.
  mark("human_review");
  for (const { approval, card } of pendingProviderApprovals(db)) add(card, { kind: "approval", id: approval.approval_id });
  // 续聊进你自己会话后 agent 弹的原生授权：几分钟内不答就被拒，和 run 授权一样排在最前。
  for (const { messageId, card } of continuationApprovalCards(db, now)) add(card, { kind: "session_approval", id: messageId });
  // 桌面 claude / codex 会话：主信息流只保留「在问你（decide）」，普通跑完收进独立会话页，不再刷屏与推送。
  mark("approvals");
  for (const { key, card } of unseenAgentSessionCards(db, now)) {
    if (card.kind === "decide") add(card, { kind: "agent_session", id: key });
  }
  // 玄武转进你会话的续聊：同一会话的卡由它接管（在跑 / 跑完了 / 没送进）。
  for (const { key, card } of linkedContinuationCards(db, now)) add(card, { kind: "agent_session", id: key });
  mark("agent_sessions");
  // 同一 Work 只显示最近交付。等选出最终卡再收起，避免露出旧交付或遮住后来的验收卡。
  if (!includeHiddenDeliveries) for (const id of hiddenDeliveries) {
    if (targets.get(id)?.kind === "handoff") { cards.delete(id); targets.delete(id); }
  }
  const items: AppFeedItem[] = [...cards.values()].map(card => ({ type: "card", id: card.id, at: card.updated_at, card }));
  // Only the latest brief belongs in the phone feed. Reading it must not reveal an older unread one.
  for (const brief of listBriefs(db, 1)) {
    if (brief.body && !brief.read_at) items.push({ type: "brief", id: `brief:${brief.id}`, brief_id: brief.id,
      kind: brief.kind, body: brief.body, read_at: brief.read_at, at: brief.created_at });
  }
  const messages = db.sqlite.query<{ id: string; role: "user" | "xuanwu"; text: string; created_at: string }, []>(
    "select * from app_messages order by created_at desc limit 100"
  ).all();
  const userMessageIds = messages.filter(message => message.role === "user").map(message => message.id);
  const cardRefs = listAppMessageCardRefs(db, userMessageIds);
  const attachments = listAppMessageAttachments(db, userMessageIds);
  const tools = listAppMessageTools(db, messages.filter(message => message.role === "xuanwu").map(message => message.id));
  const matterByMessage = messageMatterIds(db, messages);
  for (const message of messages) {
    const matterId = matterByMessage.get(message.id);
    items.push({ type: "message", id: message.id, role: message.role, text: message.text, at: message.created_at,
      ...(cardRefs.get(message.id) ? { about: cardRefs.get(message.id) } : {}),
      ...(attachments.get(message.id) ? { attachments: attachments.get(message.id) } : {}),
      ...(tools.get(message.id) ? { tools: tools.get(message.id) } : {}),
      ...(matterId ? { matter_id: matterId } : {}),
      ...(message.id.startsWith("run-note:") ? {links:[{label:bt("b.app.feedProjection.43"),href:`/api/app/notes/${message.id.slice(9)}/undo`}]} : {}) });
  }
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  mark("messages");
  return { page: { contract: "app.v1", items, status: {
    waiting: [...cards.values()].filter(card => card.kind === "decide" && card.intent !== "todo").length,
    todos: countOpenTodos(db),
    ...activeWorkCounts(cards.values()),
    state_text: bt("b.app.feedProjection.44")
  } }, targets, timings };
}

/** 交付卡的要点：风险条数；群里交代的事说明没替你在群里回（小北 2026-12-09：群里不回）。 */
export function deliveryFacts(db: RunnerDatabase, risks: number, issueId: number) {
  const facts: { label: string; value: string; key?: string }[] = [];
  if (risks > 0) facts.push({ label: bt("b.app.feedProjection.37"), value: bt("b.app.feedProjection.38", { Number: risks }) });
  if (Number.isSafeInteger(issueId) && issueId > 0 && db.sqlite.query(
    "select 1 from pi_brain_events where kind='completion_reply_skipped' and subject_ref=? and json_extract(detail_json,'$.reason')='group_chat' limit 1"
  ).get(`issue:${issueId}`)) {
    facts.push({ key: "group_reply", label: bt("b.app.feedProjection.groupReplyLabel"), value: bt("b.app.feedProjection.groupReplyValue") });
  }
  return facts.length ? facts : undefined;
}

/** 卡片冒出来之前你已经在原会话里回过了：标出来，桌宠据此问「还要办吗」而不是照常推一件过时的事。 */
export function selfReplyFacts(db: RunnerDatabase, proposal: ActionProposalRecord) {
  const reply = findSelfReplyForProposal(db, proposal).reply;
  if (!reply) return undefined;
  const text = reply.content.replace(/\s+/g, " ").trim();
  return [{ key: "you_replied", label: bt("b.app.feedProjection.youRepliedLabel"), value: Array.from(text).length > 80 ? `${Array.from(text).slice(0, 79).join("")}…` : text }];
}

function waitingOnOthers(db: RunnerDatabase, entityType: string, entityId: string | number): boolean {
  const matterId = matterForEntity(db, entityType, entityId);
  return matterId !== null && getMatter(db, matterId)?.status === "waiting_others";
}

const COMPLETION_REPLY_PROPOSAL_RE = /^inbox-completion-reply:issue:(\d+)$/;
const WORK_ISSUE_RE = /^xw:work:issues:(\d+)$/;
const MATTER_MESSAGE_RE = /^contact:(?:app:)?matter:(?:delivered|ask):(\d+):/;

function cardMatterId(db: RunnerDatabase, target: CardTarget): number | null {
  if (target.kind === "proposal") {
    const direct = matterForEntity(db, "pi_action_proposal", target.id);
    if (direct !== null) return direct;
    const match = COMPLETION_REPLY_PROPOSAL_RE.exec(target.id);
    return match ? matterForEntity(db, "issue", Number(match[1])) : null;
  }
  if (target.kind === "engineering") return matterForEntity(db, "issue", target.id);
  if (target.kind === "review") return matterForEntity(db, "issue", target.issueId);
  if (target.kind === "work") {
    const match = WORK_ISSUE_RE.exec(target.id);
    return match ? matterForEntity(db, "issue", Number(match[1])) : null;
  }
  return null;
}

function messageMatterIds(db: RunnerDatabase, messages: Array<{ id: string; role: "user" | "xuanwu" }>): Map<string, number> {
  const out = new Map<string, number>();
  const contactIds: string[] = [];
  for (const message of messages) {
    if (message.role !== "xuanwu") continue;
    const match = MATTER_MESSAGE_RE.exec(message.id);
    if (match) {
      const id = Number(match[1]);
      if (Number.isSafeInteger(id) && id > 0) out.set(message.id, id);
    } else if (message.id.startsWith("contact:")) {
      contactIds.push(message.id);
    }
  }
  if (contactIds.length) {
    const rows = db.sqlite.query<{ message_id: string; matter_id: number | null }, string[]>(
      `select json_extract(payload_json, '$.app_message_id') as message_id,
              cast(json_extract(payload_json, '$.matter_id') as integer) as matter_id
       from pi_notification_intents
       where kind = 'app_contact'
         and json_extract(payload_json, '$.app_message_id') in (${contactIds.map(() => "?").join(",")})
         and json_extract(payload_json, '$.matter_id') is not null`
    ).all(...contactIds);
    for (const row of rows) {
      if (row.message_id && typeof row.matter_id === "number" && Number.isSafeInteger(row.matter_id) && row.matter_id > 0) {
        out.set(row.message_id, row.matter_id);
      }
    }
  }
  return out;
}

/** 项目待定的建单提案：按相关性把可选项目排好序投影成 choices，避免无关项目把推荐项挤出视野。 */
function issueProjectSelection(db: RunnerDatabase, proposal: ActionProposalRecord | null): {
  needsProject: boolean;
  choices?: Array<{ id: string; label: string; detail?: string }>;
  defaultChoice?: string;
} {
  const action = proposal?.actions.find((item) => item.type === "issue.create");
  if (!action) return { needsProject: false };
  const currentProject = str(action.payload.project_id);
  const needsProject = currentProject === "" || action.payload.project_confirmation_required === true;
  if (!needsProject) return { needsProject: false };
  const projects = listProjects(db);
  const hintText = `${proposal?.summary ?? ""} ${str(action.payload.title)} ${str(action.payload.body)}`.toLowerCase();
  const currentPrefix = currentProject.includes("-") ? `${currentProject.split("-")[0]!.toLowerCase()}-` : "";
  const rank = (project: { id: string; name?: string | null }) => {
    if (currentProject && project.id === currentProject) return 0;
    const idLower = project.id.toLowerCase();
    const nameLower = (project.name?.trim() || "").toLowerCase();
    if (currentPrefix && idLower.startsWith(currentPrefix)) return 1;
    const tokens = new Set([idLower, nameLower, ...idLower.split(/[-_]+/).filter((part) => part.length >= 3)]);
    for (const token of tokens) {
      if (token && hintText.includes(token)) return 2;
    }
    return 3;
  };
  const ranked = [...projects].sort((a, b) => rank(a) - rank(b));
  const choices = ranked.map((project) => ({
    id: `project:${project.id}`,
    label: project.name?.trim() || project.id,
    ...(project.name?.trim() && project.name.trim() !== project.id ? { detail: project.id } : {})
  }));
  const defaultChoice = currentProject && ranked.some((project) => project.id === currentProject)
    ? `project:${currentProject}` : undefined;
  return { needsProject: true, choices, defaultChoice };
}
