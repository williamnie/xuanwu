import type { RunnerDatabase } from "../../db/database.ts";
import { getProject, type Project } from "../../db/repositories/projects.ts";
import { diagnoseIssueState } from "../../pi/issues/issueStateManager.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { cleanString } from "../../util/values.ts";
import { projectID } from "./piProjectPolicyApi.ts";
import { bt } from "../../i18n/text.ts";

type PiProjectControlContext = { database: RunnerDatabase };

export function registerPiProjectControlRoutes(router: Router, context: PiProjectControlContext): void {
  router.get("/api/projects/:id/pi/issue-state", (request) => issueStateResponse(context, request));
}

function issueStateResponse(context: PiProjectControlContext, request: Request): Response {
  const id = projectID(request);
  requireProject(context.database, id);
  return json(diagnoseIssueState(context.database, issueStateOptions(id, request)));
}

function issueStateOptions(projectIDValue: string, request: Request) {
  const params = new URL(request.url).searchParams;
  const targetIDs = targetIssueIDs(params);
  if (targetIDs.length === 0) return { projectID: projectIDValue };
  return {
    batchTarget: {
      deadline_at: cleanString(params.get("deadline_at")),
      issue_ids: targetIDs,
      label: cleanString(params.get("target_label")) || "batch",
      status: cleanString(params.get("target_status")) || "done"
    },
    projectID: projectIDValue
  };
}

function targetIssueIDs(params: URLSearchParams): number[] {
  return params.getAll("target_issue_ids").flatMap((value) => value.split(","))
    .map((value) => Number(value.trim())).filter((value) => Number.isSafeInteger(value) && value > 0);
}

function requireProject(db: RunnerDatabase, id: string): Project {
  const project = getProject(db, id);
  if (!project) throw new HttpError(404, bt("b.http.pi.piProjectControlApi.2"));
  return project;
}
