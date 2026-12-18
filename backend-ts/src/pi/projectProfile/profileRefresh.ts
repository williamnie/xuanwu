/**
 * 项目名片低频增量刷新：
 *
 * - 只追踪业务增量信号（项目记忆条数、项目分拣结论数、项目纠错/确认标注数），彻底不包含 git 提交或文件 mtime，
 *   避免代码频繁提交白烧 token；
 * - 每个项目至少间隔 48 小时（每 2 天）才允许刷新一次，且必须达到增量阈值（新增记忆 ≥ 3 条，或有新纠错/标注，
 *   或新增分拣结论 ≥ 5 条）才调模型；
 * - 首次见到某个项目只记基线不起草，避免重启/部署时批量重跑；还没有名片的项目由 onboarding 起草。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { listProjects, type Project } from "../../db/repositories/projects.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { readOnboardingState } from "../onboarding/onboardingState.ts";
import { localRepoPath } from "./profileEvidence.ts";
import { draftProjectProfile } from "./profileDraft.ts";

export const PROFILE_REFRESH_KEY = "pi.profile_refresh";
/** 每项目最少间隔 48 小时（2 天）再刷新一次。 */
export const PROFILE_REFRESH_MIN_AGE_MS = 48 * 60 * 60_000;
/** 触发刷新的业务增量阈值（满足任一即可）。 */
export const PROFILE_REFRESH_MEMORY_DELTA = 3;
export const PROFILE_REFRESH_DECISION_DELTA = 5;
export const PROFILE_REFRESH_ANNOTATION_DELTA = 1;
const PROJECTS_PER_RUN = 2;

export type ProfileSignalCounts = {
  memories: number;
  decisions: number;
  annotations: number;
};

type StoredEntry = {
  counts?: ProfileSignalCounts;
  /** 兼容历史存储格式（旧版只存 fingerprint 字符串） */
  fingerprint?: string;
  at: string;
};
type Stored = Record<string, StoredEntry>;

export function profileSignalCounts(db: RunnerDatabase, project: Project): ProfileSignalCounts {
  return {
    memories: count(db, "select count(*) as n from pi_memory_items where scope='project' and scope_id=? and disabled=0", project.id),
    decisions: count(db, "select count(*) as n from inbox_decisions where project_id=?", project.id),
    annotations: count(db, "select count(*) as n from inbox_triage_annotations where expected_project=?", project.id)
  };
}

export function hasEnoughSignalDelta(previous: ProfileSignalCounts, current: ProfileSignalCounts): boolean {
  return (current.memories - previous.memories) >= PROFILE_REFRESH_MEMORY_DELTA
    || (current.decisions - previous.decisions) >= PROFILE_REFRESH_DECISION_DELTA
    || (current.annotations - previous.annotations) >= PROFILE_REFRESH_ANNOTATION_DELTA;
}

/** 跑一轮：返回这一轮重新起草的项目 id。 */
export async function refreshStaleProfiles(
  db: RunnerDatabase, options: { model?: TriageModel; now?: Date; signal?: AbortSignal } = {}
): Promise<string[]> {
  const now = options.now ?? new Date();
  if (!options.model || readOnboardingState(db).profiles?.running) return [];
  const stored = readStored(db);
  const refreshed: string[] = [];
  let dirty = false;
  for (const project of listProjects(db)) {
    if (!localRepoPath(project)) continue;
    const profile = getProjectProfile(db, project.id);
    if (!profile?.drafted_at) continue;
    const current = profileSignalCounts(db, project);
    const previous = stored[project.id]?.counts;
    if (!previous) {
      stored[project.id] = { counts: current, at: now.toISOString() };
      dirty = true;
      continue;
    }
    if (!hasEnoughSignalDelta(previous, current)) continue;
    if (now.getTime() - Date.parse(profile.drafted_at) < PROFILE_REFRESH_MIN_AGE_MS) continue;
    if (refreshed.length >= PROJECTS_PER_RUN || options.signal?.aborted) break;
    try {
      await draftProjectProfile(db, project, { model: options.model, actor: "pi_profile_refresh", signal: options.signal, now: () => now });
      stored[project.id] = { counts: current, at: now.toISOString() };
      dirty = true;
      refreshed.push(project.id);
    } catch {
      // 起草失败：基线不更新，下一轮再试
    }
  }
  // 没有新基线也没有刷新时不写库，免得每个周期都改一次 app_preferences。
  if (dirty) db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [PROFILE_REFRESH_KEY, JSON.stringify(stored), now.toISOString()]
  );
  return refreshed;
}

function readStored(db: RunnerDatabase): Stored {
  try {
    const parsed = JSON.parse(db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(PROFILE_REFRESH_KEY)?.value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Stored : {};
  } catch { return {}; }
}

function count(db: RunnerDatabase, sql: string, id: string): number {
  return db.sqlite.query<{ n: number }, [string]>(sql).get(id)?.n ?? 0;
}
