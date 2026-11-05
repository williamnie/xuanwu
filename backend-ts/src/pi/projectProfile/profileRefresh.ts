/**
 * 项目介绍在后台跟着变（docs/design/personal-agent-experience.md 5.3"之后在仓库更新、有新消息时后台更新"）。
 *
 * 每个本机项目算一个指纹：最近一次提交、README 修改时间、该项目的记忆条数、该项目会话里的分拣结论数。
 * 指纹变了、且上次起草已超过 12 小时，就重新起草一次。名片的字段状态机不变：你确认或改过的字段只会多一条
 * "Pi 建议"，不会被覆盖。第一次见到某个项目只记下指纹不起草（避免一部署就把所有项目重写一遍）；
 * 还没有名片的项目不在这里起草，由用户在圈子里点"一次写好"。
 */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { listProjects, type Project } from "../../db/repositories/projects.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { readOnboardingState } from "../onboarding/onboardingState.ts";
import { localRepoPath } from "./profileEvidence.ts";
import { draftProjectProfile } from "./profileDraft.ts";

export const PROFILE_REFRESH_KEY = "pi.profile_refresh";
export const PROFILE_REFRESH_MIN_AGE_MS = 12 * 60 * 60_000;
const PROJECTS_PER_RUN = 2;

type Stored = Record<string, { fingerprint: string; at: string }>;

export function profileFingerprint(db: RunnerDatabase, project: Project): string {
  const repo = localRepoPath(project);
  const head = repo && existsSync(join(repo, ".git"))
    ? cleanOutput(spawnSync("git", ["-C", repo, "log", "-1", "--format=%H"], { encoding: "utf8", timeout: 5000 }).stdout)
    : "";
  const readme = ["README.zh-CN.md", "README.md"].map((name) => join(repo, name)).find((path) => repo && existsSync(path));
  const readmeAt = readme ? String(Math.floor(statSync(readme).mtimeMs)) : "";
  const memories = count(db, "select count(*) as n from pi_memory_items where scope='project' and scope_id=? and disabled=0", project.id);
  const decisions = count(db, "select count(*) as n from inbox_decisions where project_id=?", project.id);
  return [head, readmeAt, memories, decisions].join("|");
}

/** 跑一轮：返回这一轮重新起草的项目 id。 */
export async function refreshStaleProfiles(
  db: RunnerDatabase, options: { model?: TriageModel; now?: Date; signal?: AbortSignal } = {}
): Promise<string[]> {
  const now = options.now ?? new Date();
  if (!options.model || readOnboardingState(db).profiles?.running) return [];
  const stored = readStored(db);
  const refreshed: string[] = [];
  for (const project of listProjects(db)) {
    if (!localRepoPath(project)) continue;
    const profile = getProjectProfile(db, project.id);
    if (!profile?.drafted_at) continue;
    const fingerprint = profileFingerprint(db, project);
    const previous = stored[project.id];
    if (!previous) { stored[project.id] = { fingerprint, at: now.toISOString() }; continue; }
    if (previous.fingerprint === fingerprint) continue;
    if (now.getTime() - Date.parse(profile.drafted_at) < PROFILE_REFRESH_MIN_AGE_MS) continue;
    if (refreshed.length >= PROJECTS_PER_RUN || options.signal?.aborted) break;
    try {
      await draftProjectProfile(db, project, { model: options.model, actor: "pi_profile_refresh", signal: options.signal, now: () => now });
      stored[project.id] = { fingerprint, at: now.toISOString() };
      refreshed.push(project.id);
    } catch {
      // 起草失败：指纹不更新，下一轮再试
    }
  }
  db.sqlite.run("insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [PROFILE_REFRESH_KEY, JSON.stringify(stored), now.toISOString()]);
  return refreshed;
}

function readStored(db: RunnerDatabase): Stored {
  try {
    const parsed = JSON.parse(db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(PROFILE_REFRESH_KEY)?.value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Stored : {};
  } catch { return {}; }
}

function count(db: RunnerDatabase, sql: string, id: string): string {
  return String(db.sqlite.query<{ n: number }, [string]>(sql).get(id)?.n ?? 0);
}

function cleanOutput(value: string | null | undefined): string {
  return String(value ?? "").trim();
}
