import { devDeploymentProposal } from "../../pi/issues/devDeploymentFollowup.ts";
import { respondRuleSuggestion } from "../pi/piRuleSuggestions.ts";
import { decidePrecedentAsk } from "../pi/precedentAskApi.ts";
import { decideTodoOffer } from "../pi/todoOfferApi.ts";
import { decideOwnSessionDone, decideOwnSessionLink } from "../pi/ownSessionLinkApi.ts";
import { jsonObject } from "../../db/repositories/intakeRunSupport.ts";
import { recordOwnerDecisionLedger } from "../../pi/brain/brainLedgerHooks.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { sayToAppRun } from "./appRunService.ts";
import { createReadApiDomainHandlers } from "../readApiDomain.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { isSkillCandidateProposal, startCandidateRevision } from "../../skills/business/skillCandidateRevision.ts";
import { reviseProposal } from "../../app/reviseProposal.ts";
import type { AppCardDecisionRequest } from "../../app/appContract.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { getInboxDecisionByProposal } from "../../db/repositories/inbox/inboxDecisions.ts";
import { upsertInboxTriageAnnotation, ANNOTATION_CONCLUSIONS, type AnnotationConclusion } from "../../db/repositories/inbox/inboxTriageAnnotations.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { evaluateInboxAutonomy } from "../../pi/actions/inboxAutonomy.ts";
import { recordCardRevisionPreference } from "../../pi/feedback/behaviorFeedback.ts";
import { INBOX_AUTONOMY_ACTOR } from "../pi/piInboxAutonomyExecution.ts";
import { approveAndExecuteActionProposal } from "../pi/piActionProposalExecution.ts";
import { resolveProposalDecision } from "../work/attentionDecisionService.ts";
import { registerPiInboxItemRoutes } from "../pi/piInboxItemsApi.ts";
import { createRouter } from "../router.ts";
import { HttpError } from "../errors.ts";
import type { AppContext } from "./appApi.ts";
import { reviewHumanIssue } from "../../domain/review/humanReview.ts";
import { resolveInternalActionDecision, resolveProviderApprovalDecision } from "../work/attentionDecisionService.ts";
import { markAgentSessionSeen } from "../../app/externalAgentSessions.ts";
import { continuationApprovalOption } from "../../app/continuationApprovals.ts";
import { continuationRow, pendingContinuationApproval } from "../../app/sessionContinuationStore.ts";
import { bt } from "../../i18n/text.ts";

const inFlight = new WeakMap<object, Set<string>>();
export async function decideAppCard(context: AppContext, id: string, body: AppCardDecisionRequest): Promise<void> {
  const db = context.database;
  let locks = inFlight.get(db);
  if (!locks) { locks = new Set(); inFlight.set(db, locks); }
  if (locks.has(id)) throw new HttpError(409, bt("b.http.app.appDecisions.1"));
  locks.add(id);
  try {
    const projected = projectAppFeed(db, context.now?.());
    const item = projected.page.items.find(item => item.type === "card" && item.card.id === id);
    const target = projected.targets.get(id);
    if (!item || item.type !== "card" || !target) throw new HttpError(409, bt("b.http.app.appDecisions.2"));
    const card = item.card;
    const handledProposal = target.kind === "proposal" && body.decision === "reject" && body.reason === "handled";
    if (card.updated_at !== body.expected_updated_at) throw new HttpError(409, bt("b.http.app.appDecisions.3"));
    if (![card.primary, ...card.secondary].some(action => action?.decision === body.decision)) throw new HttpError(400, "unsupported card decision");
    if (target.kind === "review") {
      const allowed = target.reviewKind === "risk_acceptance" ? ["approve", "reject"]
        : target.reviewKind === "decision" ? ["approve", "request_changes", "reject"] : ["approve", "request_changes"];
      if (!allowed.includes(body.decision)) throw new HttpError(400, "unsupported review decision");
      if (body.decision === "reject" && (!body.instruction?.trim() || body.instruction.length > 4000)) {
        throw new HttpError(400, bt("b.http.app.appDecisions.4"));
      }
    }
    if ((target.kind === "approval" || target.kind === "session_approval") && !["approve", "reject"].includes(body.decision)) throw new HttpError(400, "unsupported approval decision");
    if (target.kind === "agent_session" && body.decision !== "approve") throw new HttpError(400, "unsupported session decision");
    // 候选技能（ADR-XW-0101）的「删除」就是不要，不问 Inbox 分拣原因；App 也不会带。
    const rejectsWithoutReason = ["review", "approval", "session_approval", "rule_suggestion", "own_session_link", "own_session_done", "precedent_ask", "todo_offer"].includes(target.kind)
      || card.subject_ref.type === "skill_candidate";
    if (!rejectsWithoutReason && body.decision === "reject" && !["handled", "ignore", "todo"].includes(body.reason ?? "")) throw new HttpError(400, bt("b.http.app.appDecisions.5"));
    if (body.decision === "request_changes" && (!body.instruction?.trim() || body.instruction.length > 4000)) throw new HttpError(400, bt("b.http.app.appDecisions.6"));
    const actor = "user:mobile";
    const now = new Date().toISOString();
    const internal = (path: string, value: unknown) => new Request(`http://internal${path}`, {
      method: "POST", headers: { "content-type": "application/json", "x-runner-actor": actor }, body: JSON.stringify(value)
    });
    if (target.kind === "own_session_done") {
      await decideOwnSessionDone(context, Number(target.id), body.decision === "approve", actor);
    } else if (target.kind === "todo_offer") {
      // 旧手机端点「不用」会先问原因，选了「记成待办」就是要记。
      decideTodoOffer(context, Number(target.id), body.decision === "approve" || body.reason === "todo", actor);
    } else if (target.kind === "precedent_ask") {
      if (body.decision !== "approve" || !body.choice_id) throw new HttpError(400, bt("b.http.app.appDecisions.7"));
      await decidePrecedentAsk(context, Number(target.id), body.choice_id, actor);
    } else if (target.kind === "own_session_link") {
      if (body.decision !== "approve" || !body.choice_id) throw new HttpError(400, bt("b.http.app.appDecisions.7"));
      await decideOwnSessionLink(context, context.continuations, Number(target.id), body.choice_id, actor);
    } else if (target.kind === "rule_suggestion") {
      respondRuleSuggestion(db, Number(target.id), body.decision === "approve", actor, context.now?.());
      context.bus?.publish({ type: "attention.rule_updated" });
    } else if (target.kind === "agent_session") {
      // 「先不看」 only marks the finished turn as seen; the session itself lives on the desktop.
      markAgentSessionSeen(db, target.id, context.now?.());
      context.bus?.publish({ type: "agent_session.changed" });
    } else if (target.kind === "session_approval") {
      // agent 原生的选项原样交回跑这段会话的那台电脑；选项不在这条授权里的一律不收。
      const row = continuationRow(db, target.id);
      const approval = row && pendingContinuationApproval(row, context.now?.());
      const option = approval && continuationApprovalOption(approval, body.decision, body.choice_id);
      if (!approval || !option) throw new HttpError(409, bt("b.app.sessionContinuationExecutor.approvalGone"));
      if (!context.continuations) throw new HttpError(503, bt("b.app.sessionContinuationExecutor.approvalGone"));
      await context.continuations.approve(target.id, approval.id, option.id);
    } else if (target.kind === "approval") {
      // Same resolver as the run view: one turn only, the agent's own sandbox policy stays in force.
      await resolveProviderApprovalDecision(context, target.id, body.decision, { scope: "turn" });
    } else if (target.kind === "attention") {
      const result = await resolveInternalActionDecision(context, card.subject_ref.id, body.decision, {
        actor, reason: body.reason, comment: body.instruction,
        until: new Date(Date.now() + 60 * 60_000).toISOString()
      });
      if (body.decision === "approve") assertActionExecution(result.status, jsonObject(result.result_json).error);
    } else if (body.decision === "snooze") {
      db.sqlite.run(`insert into app_card_state(id,snoozed_until,updated_at) values(?,?,?)
        on conflict(id) do update set snoozed_until=excluded.snoozed_until,updated_at=excluded.updated_at`,
      [id, new Date(Date.now() + 60 * 60_000).toISOString(), now]);
    } else if (target.kind === "work" && card.run_ref && body.decision === "approve") {
      if(!["continue","stay_stopped"].includes(body.choice_id??""))throw new HttpError(400,bt("b.http.app.appDecisions.8"));
      if(body.choice_id==="continue")await sayToAppRun(context,card.run_ref.run_id,bt("b.http.app.appDecisions.9"),"after_step");
    } else if (target.kind === "engineering") {
      const handlers = createReadApiDomainHandlers(context);
      const mobileActor = { kind: "operator" as const, source: actor, threadID: "" };
      if (body.decision === "approve") await handlers.issues.enqueue(Number(target.id), {}, mobileActor);
      else await handlers.issues.cancel(Number(target.id), mobileActor);
    } else if (target.kind === "review") {
      try {
        await reviewHumanIssue(db, target.issueId!, {
          action: body.decision === "approve" ? "accept" : body.decision,
          review_request_id: target.id, review_revision: target.revision, comment: body.instruction?.trim() ?? ""
        }, context);
      } catch (error) { throw new HttpError(409, error instanceof Error ? error.message : bt("b.http.app.appDecisions.10")); }
    } else if (target.kind === "handoff" && body.decision === "approve") {
      const deploy = devDeploymentProposal(db, target.id);
      if (!deploy) throw new HttpError(409, "deployment proposal is no longer pending");
      const result = await resolveProposalDecision(context, deploy.id, "approve", { actor });
      for (const action of result.executions ?? []) assertActionExecution(action.execution_status, action.error);
    } else if (target.kind === "todo") {
      const router = createRouter(); registerPiInboxItemRoutes(router, context);
      const response = await router.handle(internal(`/api/pi/inbox/todos/${target.id}/${body.decision === "approve" ? "complete" : "dismiss"}`, {}));
      if (!response.ok) throw new HttpError(response.status, bt("b.http.app.appDecisions.11"));
    } else if (target.kind === "proposal") {
      const proposal = getActionProposal(db, target.id)!;
      if (body.decision === "request_changes" && isSkillCandidateProposal(db, target.id)) {
        // ADR-XW-0101：改写整份技能常超过网关等待，后台改，改完卡片版本变化随 SSE 刷新。
        startCandidateRevision(db, target.id, body.instruction ?? "", reviseProposal, context.revisionModel);
      } else if (body.decision === "request_changes") {
        const revised = await reviseProposal(db, target.id, body.instruction!, context.revisionModel);
        recordCardRevisionPreference(db, { proposal, instruction: body.instruction!, actor, now: context.now?.() });
        db.sqlite.run(`insert into app_card_state(id,previous_body,revised_by_user,updated_at) values(?,?,1,?)
          on conflict(id) do update set previous_body=excluded.previous_body,revised_by_user=1,updated_at=excluded.updated_at`, [id, card.body ?? "", new Date().toISOString()]);
        if (card.risk === "low") {
          const evaluated = evaluateInboxAutonomy(db, revised, revised.actions[0]);
          if (evaluated.decision.result === "auto" && evaluated.category) {
            const result = await approveAndExecuteActionProposal(context, {
              proposalID: revised.id, actor: INBOX_AUTONOMY_ACTOR, autonomy: { ruleId: evaluated.decision.rule_id, category: evaluated.category }
            });
            for (const action of result.executions) assertActionExecution(action.execution_status, action.error);
          }
        }
      } else if (body.decision === "approve" && proposal.actions.length === 1 && proposal.actions[0].type === "message.reply_draft") {
        const router = createRouter(); registerPiInboxItemRoutes(router, context);
        const response = await router.handle(internal(`/api/pi/inbox/proposals/${encodeURIComponent(target.id)}/send`, {}));
        if (!response.ok) {
          const detail = await response.json().catch(() => null) as { message?: string; error?: string } | null;
          throw new HttpError(response.status, detail?.message?.trim() || detail?.error?.trim() || bt("b.http.app.appDecisions.12"));
        }
      } else {
        const issueAction = body.decision === "approve" ? proposal.actions.find(action => action.type === "issue.create") : undefined;
        const currentProject = typeof issueAction?.payload.project_id === "string" ? issueAction.payload.project_id.trim() : "";
        const needsProject = Boolean(issueAction && (currentProject === "" || issueAction.payload.project_confirmation_required === true));
        let actionEdits: Record<string, { payload: Record<string, unknown> }> | undefined;
        let pickedProjectId = "";
        if (issueAction && needsProject) {
          pickedProjectId = body.choice_id?.startsWith("project:") ? body.choice_id.slice("project:".length).trim() : "";
          if (!pickedProjectId || !getProject(db, pickedProjectId)) throw new HttpError(400, bt("b.http.app.appDecisions.pickProject"));
          actionEdits = {
            [issueAction.id]: {
              payload: { project_id: pickedProjectId, project_confirmation_required: false, project_confirmed: true }
            }
          };
        }
        const result = await resolveProposalDecision(context, target.id, body.decision, {
          actor, reason: body.reason, reason_code: body.reason, ...(actionEdits ? { action_edits: actionEdits } : {})
        });
        for (const action of result.executions ?? []) assertActionExecution(action.execution_status, action.error);
        if (pickedProjectId) {
          db.sqlite.run("update inbox_decisions set project_id=? where proposal_id=? and project_id=''", [pickedProjectId, target.id]);
        }
      }
      if(body.decision === "approve" && db.sqlite.query("select 1 from app_plans where proposal_id=?").get(target.id)) {
        const approved=getActionProposal(db,target.id);
        const issueID=approved?.actions[0]?.result?.id;
        if(typeof issueID !== "number")throw new HttpError(409,bt("b.http.app.appDecisions.13"));
        await createReadApiDomainHandlers(context).issues.enqueue(issueID,{}, {kind:"operator",source:actor,threadID:""});
      }
      const decision = handledProposal ? null : getInboxDecisionByProposal(db, target.id);
      if (decision && (ANNOTATION_CONCLUSIONS as readonly string[]).includes(decision.conclusion)) upsertInboxTriageAnnotation(db, {
        triage_run_id: decision.triage_run_id, inbox_chat_id: decision.inbox_chat_id,
        expected_conclusion: (body.reason === "ignore" ? "ignore" : body.reason === "todo" ? "todo" : decision.conclusion) as AnnotationConclusion,
        expected_project: decision.project_id, note: (body.instruction ?? body.reason ?? body.decision).slice(0, 200),
        predicted_conclusion: decision.conclusion, event_ids: decision.event_ids, actor
      });
    } else throw new HttpError(400, "card is read-only");
    // Preserve a strictly newer optimistic version even when two lifecycle transitions share a millisecond.
    db.sqlite.run(`insert into app_card_state(id,updated_at) values(?,?)
      on conflict(id) do update set updated_at=excluded.updated_at`,
      [id, new Date(Math.max(Date.now(), Date.parse(card.updated_at) + 1)).toISOString()]);
    createPiActionEvent(db, { action_id: id, actor, event_type: "app.card_decision", decision: body.decision, reason: body.reason ?? "" });
    recordOwnerDecisionLedger(db, { subjectRef: target.kind === "review" ? `issue:${target.issueId}` : `${target.kind}:${target.id}`,
      decision: handledProposal ? "close" : body.decision, title: card.headline, reason: body.reason, channel: "mobile" });
  } finally { locks.delete(id); }
}

function assertActionExecution(status: string, error: unknown): void {
  if (!["failed", "denied", "rejected"].includes(status)) return;
  const reason = typeof error === "string" ? redactSensitiveText(error).split("\n", 1)[0]?.trim().slice(0, 50) : "";
  throw new HttpError(422, reason ? bt("b.http.app.appDecisions.14", { reason }) : bt("b.http.app.appDecisions.15"));
}
