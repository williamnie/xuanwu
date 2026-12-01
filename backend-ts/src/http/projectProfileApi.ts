/**
 * TD-10 第 4 节：项目名片接口。写操作只接受用户（托管执行者 403），并记 pi_action_events（project_profile.*）。
 */
import type { RunnerDatabase } from "../db/database.ts";
import { getOrEmptyProjectProfile, saveProjectProfile } from "../db/repositories/projectProfiles.ts";
import { getProject, type Project } from "../db/repositories/projects.ts";
import type { TriageModel } from "../pi/inbox/triageRunner.ts";
import { listDiscoveredRepos } from "../pi/projectProfile/discoveredRepos.ts";
import { audit, draftProjectProfile } from "../pi/projectProfile/profileDraft.ts";
import { confirmField, editField, isProfileField, resolveSuggestion, type ProfileFieldId } from "../pi/projectProfile/profileFields.ts";
import { cleanString } from "../util/values.ts";
import { HttpError, json, parseJsonBody } from "./errors.ts";
import type { Router } from "./router.ts";
import { bt } from "../i18n/text.ts";

export type ProjectProfileApiContext = {
  database: RunnerDatabase;
  /** 起草用的模型；返回 undefined 表示没有可用模型（只保存确定性字段） */
  model?: () => TriageModel | undefined;
};

export function registerProjectProfileRoutes(router: Router, context: ProjectProfileApiContext): void {
  const db = context.database;
  router.get("/api/project-profiles/discovered-repos", () => json({ repos: listDiscoveredRepos(db) }));
  router.get("/api/projects/:id/profile", (request) => json({ profile: getOrEmptyProjectProfile(db, requireProject(db, request).id) }));
  router.post("/api/projects/:id/profile/draft", async (request) => {
    const actor = requireUser(request);
    const project = requireProject(db, request);
    const result = await draftProjectProfile(db, project, { model: context.model?.(), actor, signal: request.signal });
    return json(result);
  });
  router.put("/api/projects/:id/profile/fields/:field", async (request) => {
    const actor = requireUser(request);
    const { project, field } = requireField(db, request);
    const body = await parseJsonBody(request) as Record<string, unknown> | null;
    if (!body || !("value" in body)) throw new HttpError(400, "value is required");
    return json({ profile: mutate(db, project, field, actor, "project_profile.field_edited", (fields, at) => editField(fields, field, body.value, at)) });
  });
  router.post("/api/projects/:id/profile/fields/:field/confirm", (request) => {
    const actor = requireUser(request);
    const { project, field } = requireField(db, request);
    return json({ profile: mutate(db, project, field, actor, "project_profile.field_confirmed", (fields, at) => confirmField(fields, field, at)) });
  });
  router.post("/api/projects/:id/profile/fields/:field/suggestion", async (request) => {
    const actor = requireUser(request);
    const { project, field } = requireField(db, request);
    const body = await parseJsonBody(request) as Record<string, unknown> | null;
    const action = body?.action;
    if (action !== "accept" && action !== "dismiss") throw new HttpError(400, "action must be accept or dismiss");
    return json({ profile: mutate(db, project, field, actor, `project_profile.suggestion_${action}ed`, (fields, at) => resolveSuggestion(fields, field, action, at)) });
  });
}

function mutate(
  db: RunnerDatabase, project: Project, field: ProfileFieldId, actor: string, event: string,
  change: (fields: ReturnType<typeof getOrEmptyProjectProfile>["fields"], at: string) => ReturnType<typeof getOrEmptyProjectProfile>["fields"]
) {
  const now = new Date();
  const current = getOrEmptyProjectProfile(db, project.id);
  const profile = db.transaction(() => saveProjectProfile(db, project.id, { fields: change(current.fields, now.toISOString()) }, now)).immediate();
  audit(db, actor, event, project.id, { field });
  return profile;
}

export function segments(request: Request): string[] {
  return new URL(request.url).pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
}

function requireProject(db: RunnerDatabase, request: Request): Project {
  const id = segments(request)[2] ?? "";
  const project = getProject(db, id);
  if (!project) throw new HttpError(404, `project ${id} not found`);
  return project;
}

function requireField(db: RunnerDatabase, request: Request): { project: Project; field: ProfileFieldId } {
  const project = requireProject(db, request);
  const field = segments(request)[5] ?? "";
  if (!isProfileField(field)) throw new HttpError(400, `unknown profile field ${field}`);
  return { project, field };
}

function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") throw new HttpError(403, bt("b.http.projectProfileApi.1"));
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}
