/**
 * 上手第 1 步收下后：一次给所有还没有名片的本机项目起草名片（TD-10 的取证、起草与字段状态机），
 * 不再让用户一个项目一个项目去点。后台逐个跑，进度写进上手进度的 profiles，页面轮询。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { localRepoPath } from "../projectProfile/profileEvidence.ts";
import { draftProjectProfile } from "../projectProfile/profileDraft.ts";
import { readOnboardingState, updateOnboardingState, type ProfileBatch } from "./onboardingState.ts";

let running: Promise<ProfileBatch> | null = null;

/** 需要起草的项目：本机项目里还没起草过名片的。 */
export function projectsNeedingProfile(db: RunnerDatabase): string[] {
  return listProjects(db).filter((project) => localRepoPath(project) && !getProjectProfile(db, project.id)?.drafted_at).map((project) => project.id);
}

/**
 * 开始批量起草；已经在跑时返回同一个任务。返回的 Promise 在全部跑完后 resolve（接口不等它）。
 */
export function startProfileBatch(
  db: RunnerDatabase, options: { model?: TriageModel; actor?: string; now?: () => Date } = {}
): { batch: ProfileBatch; done: Promise<ProfileBatch> } {
  if (running) return { batch: readOnboardingState(db).profiles!, done: running };
  const now = options.now ?? (() => new Date());
  const ids = projectsNeedingProfile(db);
  const batch: ProfileBatch = { total: ids.length, done: 0, failed: 0, running: ids.length > 0, started_at: now().toISOString(), finished_at: ids.length ? "" : now().toISOString() };
  updateOnboardingState(db, (state) => { state.profiles = { ...batch }; }, now());
  const done = (async () => {
    for (const id of ids) {
      const project = listProjects(db).find((item) => item.id === id);
      let failed = !project;
      if (project) {
        try {
          await draftProjectProfile(db, project, { model: options.model, actor: options.actor ?? "pi_onboarding", now });
        } catch {
          failed = true;
        }
      }
      batch.done += 1;
      if (failed) batch.failed += 1;
      updateOnboardingState(db, (state) => { state.profiles = { ...batch }; }, now());
    }
    batch.running = false;
    batch.finished_at = now().toISOString();
    updateOnboardingState(db, (state) => { state.profiles = { ...batch }; }, now());
    return batch;
  })().finally(() => { running = null; });
  if (ids.length) running = done;
  return { batch, done };
}
