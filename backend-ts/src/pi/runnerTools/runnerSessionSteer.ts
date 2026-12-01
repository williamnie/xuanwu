import type { RunnerDatabase } from "../../db/database.ts";
import { steerSession } from "../../http/pi/piActionDispatch.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";
import { resolveToolSession } from "./runnerActionValues.ts";
import { createPendingPiAction, executeSafePiAction } from "../actions/actionEngine.ts";
import type { PiRunnerActionContext, SessionSteerProposalInput } from "./runnerActionInputs.ts";
import { isRunnerChatSource, scopedRunnerChatActionContext } from "./runnerChatAuthorization.ts";
import { sessionSteerProposal } from "./runnerProposalActions.ts";

/**
 * 把补充指令发给正在执行的会话。
 * 用户在自己的对话里点名要求时，按目标精确授权后当场发送；其他来源（Supervisor 等）仍只生成待确认提案。
 */
export function createSessionSteer(db: RunnerDatabase, context: PiRunnerActionContext, input: SessionSteerProposalInput) {
  const target = resolveToolSession(db, input.session_key, context.source);
  if (target.kind === "desktop") return continueOwnSession(db, context, target.session, input);
  const proposal = sessionSteerProposal(db, target.session, input);
  if (!isRunnerChatSource(context.source)) return createPendingPiAction(db, context, proposal);
  const actionContext = scopedRunnerChatActionContext(context, proposal.actionType, {
    issueID: proposal.issueID,
    projectID: proposal.projectID
  });
  return createPendingPiAction(db, actionContext, proposal, () => steerSession({
    bus: context.bus,
    database: db,
    providers: context.providers
  }, proposal.payload));
}

function continueOwnSession(
  db: RunnerDatabase, context: PiRunnerActionContext,
  session: { session_key: string; project_id: string }, input: SessionSteerProposalInput
) {
  const { continuations, sourceTurn, authorization } = context;
  if (!continuations || !sourceTurn?.id || !sourceTurn.userPrompt?.trim() || !authorization) throw new Error(bt("b.pi.runnerTools.ownSession.unavailable"));
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 4000) throw new Error(bt("b.pi.runnerTools.ownSession.invalidText"));
  const actionType = "session.continue_own";
  const clientMessageId = `pi-chat-${sourceTurn.id}`;
  const payload = { session_key: session.session_key, prompt: redactSensitiveText(prompt), client_message_id: clientMessageId };
  // 未绑定项目的主人对话按本次选中的会话授权。绑定项目或显式限制的策略仍由 Gate 核对。
  const scoped = authorization.askOnMissingAuthorization === true
    ? { ...authorization, authorizedActions: [...(authorization.authorizedActions ?? []), { action_type: actionType, payload }] }
    : authorization;
  return executeSafePiAction(db, { ...context, authorization: scoped }, {
    actionType, projectID: session.project_id, payload, rationale: input.rationale,
    preconditionFailure: context.project && context.project.id !== session.project_id
      ? bt("b.pi.runnerTools.ownSession.projectMismatch") : undefined,
    execute: async () => {
      // 续聊服务按「目标会话 + 客户端消息 ID」去重；同一轮工具重试不能再投一次。
      const receipt = await continuations.send(session.session_key, prompt, clientMessageId);
      return { session_key: session.session_key, message_id: receipt.message_id, status: receipt.status, reason: receipt.reason };
    }
  });
}
