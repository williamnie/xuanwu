import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import type { PiAuthorizationScope, PiAuthorizedAction, PiGatePolicy } from "./actionGate.ts";

export type ReferencedIssue = { id: number; projectID: string };

const MAX_REFERENCED_ISSUES = 5;

/**
 * 本人的 Issue 正文/标题里点名的 #N（任何项目）。只用于给 issue.read 开精确到单号的只读，
 * 不放开那个项目的仓库、会话或任何写动作。
 */
export function referencedIssuesForRead(db: RunnerDatabase, issueID: number): ReferencedIssue[] {
  const issue = getIssue(db, issueID);
  if (!issue) return [];
  const text = `${issue.title ?? ""}\n${issue.description ?? ""}`;
  const ids = [...new Set([...text.matchAll(/(?<![\w&])#(\d{1,7})\b/g)].map((match) => Number(match[1])))]
    .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== issueID)
    .slice(0, MAX_REFERENCED_ISSUES);
  return ids.flatMap((id) => {
    const referenced = getIssue(db, id);
    return referenced ? [{ id, projectID: referenced.project_id }] : [];
  });
}

export function piInternalReadAuthorization(input: {
  issueID: number;
  projectID: string;
  referencedIssues?: readonly ReferencedIssue[];
  toolNames: readonly string[];
}): PiGatePolicy {
  const authorizedActions = input.toolNames.map((name) => authorizedReadAction(
    actionTypeForTool(name),
    input.projectID,
    input.issueID
  ));
  const references = input.toolNames.includes("issue_read") ? input.referencedIssues ?? [] : [];
  for (const ref of references) authorizedActions.push({ action_type: "issue.read", issue_id: ref.id, project_id: ref.projectID });
  const scopes: PiAuthorizationScope[] = [
    { project_id: input.projectID },
    ...references.filter((ref) => ref.projectID !== input.projectID).map((ref) => ({ project_id: ref.projectID, issue_ids: [ref.id] }))
  ];
  return {
    allowedActions: authorizedActions.map((action) => action.action_type).filter(isString),
    authorizedActions,
    enforceAuthorizedReadScope: true,
    mode: "delegated",
    // Repository and Session reads are project-scoped and do not naturally
    // carry issue_id. Exact issue reads remain restricted below by their
    // authorized action envelope.
    ...(scopes.length > 1 ? { scopes } : { scope: { project_id: input.projectID } })
  };
}

function authorizedReadAction(actionType: string, projectID: string, issueID: number): PiAuthorizedAction {
  if (actionType === "skill.optional.call") return { action_type: actionType, project_id: projectID, issue_id: issueID,
    payload: { skill_id: "jev-assist", capability_id: "jev-assist:tool:jev_classify_report" } };
  return issueBoundAction(actionType)
    ? { action_type: actionType, issue_id: issueID, project_id: projectID }
    : { action_type: actionType, project_id: projectID };
}

function issueBoundAction(actionType: string): boolean {
  return actionType === "issue.read";
}

function actionTypeForTool(name: string): string {
  if (name === "jev_classify_report") return "skill.optional.call";
  if (name.startsWith("issue_")) return name.replace("issue_", "issue.");
  if (name.startsWith("session_")) return name.replace("session_", "session.");
  if (name.startsWith("repo_")) return name.replace("repo_", "repo.");
  if (name.startsWith("memory_")) return name.replace("memory_", "memory.");
  if (name === "project_status") return "project.status";
  return `sdk.${name}`;
}

function isString(value: string | undefined): value is string {
  return typeof value === "string";
}
