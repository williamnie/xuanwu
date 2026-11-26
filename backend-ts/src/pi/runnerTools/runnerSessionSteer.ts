import type { RunnerDatabase } from "../../db/database.ts";
import { steerSession } from "../../http/pi/piActionDispatch.dispatchWorkControlAction.ts";
import { createPendingPiAction } from "../actions/actionEngine.ts";
import type { PiRunnerActionContext, SessionSteerProposalInput } from "./runnerActionInputs.ts";
import { isRunnerChatSource, scopedRunnerChatActionContext } from "./runnerChatAuthorization.ts";
import { sessionSteerProposal } from "./runnerProposalActions.ts";

/**
 * 把补充指令发给正在执行的会话。
 * 用户在自己的对话里点名要求时，按目标精确授权后当场发送；其他来源（Supervisor 等）仍只生成待确认提案。
 */
export function createSessionSteer(db: RunnerDatabase, context: PiRunnerActionContext, input: SessionSteerProposalInput) {
  const proposal = sessionSteerProposal(db, input);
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
