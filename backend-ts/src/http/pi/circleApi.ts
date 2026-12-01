/**
 * 圈子接口（docs/design/personal-agent-experience.md 5.3）。写操作只接受用户：托管执行者 403。
 *
 * | GET  /api/circle/projects                        项目、名片（猜的标出来）、最近的事、批量起草进度 |
 * | POST /api/circle/projects/draft-all              一次给所有还没有名片的本机项目起草           |
 * | POST /api/circle/projects/:id/confirm-guesses    "都对"：确认这张名片里所有猜的字段           |
 * | GET  /api/circle/people                          Pi 认识的人                                  |
 * | GET  /api/circle/chats/:id                       消息页右侧：对方、项目、每条结论做到了哪一步  |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getOrEmptyProjectProfile, saveProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { chatCircle } from "../../pi/circle/chatCircle.ts";
import { circlePeople, circleProjects, guessedFields } from "../../pi/circle/circleView.ts";
import type { TriageModel } from "../../pi/inbox/triageRunner.ts";
import { projectsNeedingProfile, startProfileBatch } from "../../pi/onboarding/onboardingProfiles.ts";
import { readOnboardingState } from "../../pi/onboarding/onboardingState.ts";
import { audit } from "../../pi/projectProfile/profileDraft.ts";
import { confirmField } from "../../pi/projectProfile/profileFields.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export function registerCircleRoutes(router: Router, context: { database: RunnerDatabase; model?: () => TriageModel | undefined }): void {
  const db = context.database;
  router.get("/api/circle/projects", () => json({
    projects: circleProjects(db), needing_profile: projectsNeedingProfile(db).length, batch: readOnboardingState(db).profiles
  }));
  router.post("/api/circle/projects/draft-all", (request) => {
    const actor = requireUser(request);
    const { batch } = startProfileBatch(db, { model: context.model?.(), actor });
    return json({ batch });
  });
  router.post("/api/circle/projects/:id/confirm-guesses", (request) => {
    const actor = requireUser(request);
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[4] ?? "");
    if (!getProject(db, id)) throw new HttpError(404, `project ${id} not found`);
    const now = new Date();
    const current = getOrEmptyProjectProfile(db, id);
    const fields = guessedFields(current.fields);
    const next = fields.reduce((acc, field) => confirmField(acc, field, now.toISOString()), current.fields);
    const profile = fields.length ? db.transaction(() => saveProjectProfile(db, id, { fields: next }, now)).immediate() : current;
    if (fields.length) audit(db, actor, "project_profile.guesses_confirmed", id, { fields });
    return json({ profile, confirmed: fields });
  });
  router.get("/api/circle/people", () => json({ people: circlePeople(db) }));
  router.get("/api/circle/chats/:id", (request) => {
    const circle = chatCircle(db, Number(new URL(request.url).pathname.split("/")[4]));
    if (!circle) throw new HttpError(404, "inbox chat not found");
    return json(circle);
  });
}

function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") throw new HttpError(403, bt("b.http.pi.circleApi.1"));
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}
