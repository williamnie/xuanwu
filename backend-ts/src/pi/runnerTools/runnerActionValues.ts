import { refHome, restoreExactRefs } from "../inbox/exactRefs.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue, type Issue } from "../../db/repositories/issues.ts";
import { ProjectNotFoundError } from "../../db/repositories/projects.ts";
import { readOwnSessionSummary } from "../ownSessions/ownSessionStore.ts";
import { type AgentSession, getAgentSessionByReference } from "../../db/repositories/agentSessions.ts";
import { observeSessionProgress } from "./sessionObserver.ts";
import { readCodexRolloutTerminalStatus } from "../../providers/codex/rolloutTerminalStatus.ts";
import { cleanString } from "../../util/values.ts";
import { IssueListInput, PiRunnerActionContext, IssueQueryScope, SessionListInput } from "./runnerActionInputs.ts";
import { bt } from "../../i18n/text.ts";

export function normalizeIssueFilter(input: IssueListInput, context: PiRunnerActionContext) {
  const explicitProjectID = cleanString(input.project_id);
  const requestedScope = cleanString(input.scope);
  if (requestedScope !== "" && requestedScope !== "global" && requestedScope !== "project") {
    throw new Error("scope must be global or project");
  }
  if (requestedScope === "global" && explicitProjectID !== "") {
    throw new Error("project_id must be empty when scope is global");
  }
  const defaultScope = context.issueQueryDefaultScope ?? (context.project?.id ? "project" : "global");
  const scope: IssueQueryScope = requestedScope === "global" || requestedScope === "project"
    ? requestedScope
    : explicitProjectID !== "" ? "project" : defaultScope;
  const projectId = scope === "project" ? explicitProjectID || (context.project?.id ?? "") : "";
  if (scope === "project" && projectId === "") throw new ProjectNotFoundError();
  return {
    projectId,
    scope,
    scopeSource: requestedScope !== ""
      ? "explicit_scope"
      : explicitProjectID !== "" ? "explicit_project_id" : "runtime_default",
    status: cleanString(input.status),
    sourceSessionId: ""
  };
}

export function normalizeSessionFilter(input: SessionListInput, context: PiRunnerActionContext) {
  return {
    projectId: cleanString(input.project_id) || (context.project?.id ?? ""),
    provider: cleanString(input.provider),
    role: cleanString(input.role)
  };
}

export function requiredCreateProjectID(id: unknown): string {
  const projectID = cleanString(id);
  if (projectID === "") {
    throw new Error(bt("b.pi.runnerTools.runnerActionValues.1"));
  }
  return projectID;
}

export function issueProjectID(db: RunnerDatabase, id: number, context: PiRunnerActionContext): string {
  return mustGetIssue(db, id).project_id || (context.project?.id ?? "");
}

export function mustGetIssue(db: RunnerDatabase, id: number) {
  const issue = getIssue(db, id);
  if (!issue) throw new ProjectNotFoundError();
  return issue;
}

export function explicitIssues(db: RunnerDatabase, ids: number[]): Issue[] {
  const uniqueIDs = [...new Set(ids)];
  if (uniqueIDs.length === 0 || uniqueIDs.length > 40) throw new Error("issue_ids must contain 1-40 items");
  return uniqueIDs.map((id) => mustGetIssue(db, id));
}

export function singleProjectID(projectIDs: string[]): string {
  const unique = [...new Set(projectIDs.filter(Boolean))];
  if (unique.length !== 1) throw new Error(bt("b.pi.runnerTools.runnerActionValues.2"));
  return unique[0]!;
}

export function runnerSettingsContext(db: RunnerDatabase, context: PiRunnerActionContext) {
  return {
    bus: context.bus,
    config: context.config,
    database: db,
    providers: context.providers
  };
}

export function systemRestartContext(context: PiRunnerActionContext) {
  return {
    audit: context.auditSystemRestart,
    providers: context.providers,
    restartDelayMs: context.restartDelayMs,
    restartProcess: context.restartProcess,
    supervisorManaged: context.supervisorManaged
  };
}

export function resolveToolSession(db: RunnerDatabase, reference: string, source?: string) {
  const key = restoreExactRefs(db, cleanString(reference));
  const managed = getAgentSessionByReference(db, key);
  if (managed) return { kind: "runner" as const, session: managed };
  const own = source === "runner_chat" && readOwnSessionSummary(db, key);
  if (own) {
    const { session_key, agent, project_id, headline, summary, status, last_turn_at } = own;
    return { kind: "desktop" as const, session: { session_key, agent, project_id, headline, summary, status, last_turn_at } };
  }
  // 同事产品里的会话编号也叫 session：说清楚在哪，别让模型以为是玄武丢了记录。
  const host = refHome(db, key);
  throw new Error(host ? bt("b.pi.runnerTools.runnerActionValues.elsewhere", { key, host }) : bt("b.pi.runnerTools.runnerActionValues.3"));
}

export function readSessionSummary(db: RunnerDatabase, session: AgentSession) {
  const active = ["running", "inprogress", "active"].includes(session.status.toLowerCase());
  // 只采信「已中断」：一次运行可能分几轮，上一轮 task_complete 到下一轮开始之间日志也是「已完成」，不能当成做完了。
  const nativeTerminal = active && session.provider.toLowerCase() === "codex"
    && readCodexRolloutTerminalStatus(session.provider_session_id) === "interrupted"
    ? "interrupted" as const
    : null;
  return {
    agent_role: session.agent_role,
    issue_id: session.issue_id,
    ...(nativeTerminal ? { native_terminal_status: nativeTerminal } : {}),
    preview: session.preview,
    progress: observeSessionProgress(db, session.session_key),
    project_id: session.project_id,
    provider: session.provider,
    provider_session_id: session.provider_session_id,
    session_key: session.session_key,
    status: nativeTerminal ?? session.status,
    title: session.title,
    updated_at: session.updated_at
  };
}

export function cleanObjectPayload(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => (
    Array.isArray(value) ? value.length > 0 : value !== undefined && value !== ""
  )));
}
