import type {
  AgentCommunicationDecision,
  AgentCommunicationDecisionInput
} from "../notifications/agentCommunicationGateway.ts";
import type { IssueSupervisorRecoveryContext } from "../pi/supervisor/issueSupervisorContext.ts";
import type { PiSupervisorDecisionRuntimeResult } from "../pi/supervisor/issueSupervisorDecision.ts";
import type { PiAutoManageProjectCycleInput } from "../runner/piAutoManageScheduler.ts";
import type { CompletionCard } from "../domain/acceptance/completionCard.ts";
import type { PiAcceptanceRuntimeResult } from "../pi/issues/issueAcceptance.ts";
import type { PiDispatchReviewRequest, PiDispatchReviewResult } from "../pi/issues/issueDispatchReview.ts";

export const AGENTIC_HEALTH_PATH = "/health";
export const AGENTIC_PROJECT_CYCLE_PATH = "/api/internal/agentic/project-cycle";
export const AGENTIC_COMMUNICATION_DECISION_PATH = "/api/internal/agentic/communication-decision";
export const AGENTIC_SUPERVISOR_DECISION_PATH = "/api/internal/agentic/supervisor-decision";
export const AGENTIC_ISSUE_ACCEPTANCE_PATH = "/api/internal/agentic/issue-acceptance";
export const AGENTIC_ISSUE_DISPATCH_REVIEW_PATH = "/api/internal/agentic/issue-dispatch-review";

export type AgenticProjectCycleRequest = PiAutoManageProjectCycleInput;
export type AgenticProjectCycleResult = Record<string, unknown>;
export type AgenticCommunicationDecisionRequest = AgentCommunicationDecisionInput;
export type AgenticCommunicationDecisionResult = AgentCommunicationDecision;
export type AgenticSupervisorDecisionRequest = { context: IssueSupervisorRecoveryContext };
export type AgenticSupervisorDecisionResult = PiSupervisorDecisionRuntimeResult;
export type AgenticIssueAcceptanceRequest = { card: CompletionCard };
export type AgenticIssueAcceptanceResult = PiAcceptanceRuntimeResult;
export type AgenticIssueDispatchReviewRequest = PiDispatchReviewRequest;
export type AgenticIssueDispatchReviewResult = PiDispatchReviewResult;

export type AgenticActivitySnapshot = {
  in_flight: number;
  last_activity_at: string;
  worker_pid?: number;
  worker_rss_bytes?: number;
  worker_started_at?: string;
};

export type AgenticWorkerClient = {
  activity(): AgenticActivitySnapshot;
  decideCommunication(input: AgenticCommunicationDecisionRequest): Promise<AgenticCommunicationDecisionResult>;
  decideIssueAcceptance?(card: CompletionCard): Promise<AgenticIssueAcceptanceResult>;
  reviewIssueDispatch?(request: AgenticIssueDispatchReviewRequest): Promise<AgenticIssueDispatchReviewResult>;
  decideSupervisor(context: IssueSupervisorRecoveryContext): Promise<AgenticSupervisorDecisionResult>;
  health(): Promise<{ ok: boolean; role: "agentic" }>;
  runProjectCycle(input: AgenticProjectCycleRequest): Promise<AgenticProjectCycleResult>;
};

type AgenticRpcError = { error: string; ok: false };
type AgenticRpcSuccess<T> = { ok: true; result: T };
export type AgenticRpcResponse<T> = AgenticRpcError | AgenticRpcSuccess<T>;
