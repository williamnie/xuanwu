/**
 * Personal Agent 体验设计第 4 节：上手进度（docs/design/personal-agent-experience.md）。
 *
 * 存 `app_preferences` 的 `pi.onboarding`（JSON）。Pi 和首页都读它：
 * - 6 步：tools（装好要用的命令行工具）、know（认识你和你的项目）、messages（接上消息）、contact（有事怎么找你）、boundaries（我会怎么做事）、report（第一次汇报）；
 * - 每步 pending / done / skipped，任何一步都可以之后接着做；
 * - dismissed：用户在首屏点了"稍后"，首页不再自动弹出，但仍可从入口继续。
 * - know_card：第 2 步 Pi 整理好的汇总卡（缓存，用户收下前可以重新整理）；authorized_dirs：用户同意 Pi 读的额外目录。
 */
import type { RunnerDatabase } from "../../db/database.ts";

export const ONBOARDING_KEY = "pi.onboarding";
export const ONBOARDING_STEPS = ["tools", "know", "messages", "contact", "boundaries", "report"] as const;
export type OnboardingStep = typeof ONBOARDING_STEPS[number];
export type OnboardingStepStatus = "pending" | "done" | "skipped";

export type KnowProject = {
  name: string;
  path: string;
  /** 已在玄武里的项目 id；空表示还没加入 */
  project_id: string;
  line: string;
  /** Codex / Claude 记忆里提到它的条数 */
  mentions: number;
  source: "xuanwu" | "codex" | "memory" | "folder";
};

export type KnowCard = {
  about: string[];
  habits: string[];
  projects: KnowProject[];
  counts: { codex: number; claude_code: number };
  model: string;
  notes: string[];
  created_at: string;
};

export type ProfileBatch = { total: number; done: number; failed: number; running: boolean; started_at: string; finished_at: string };

export type OnboardingState = {
  steps: Record<OnboardingStep, { status: OnboardingStepStatus; at: string }>;
  dismissed: boolean;
  started_at: string;
  completed_at: string;
  know_card: KnowCard | null;
  authorized_dirs: string[];
  profiles: ProfileBatch | null;
};

export function isOnboardingStep(value: string): value is OnboardingStep {
  return (ONBOARDING_STEPS as readonly string[]).includes(value);
}

function emptyState(): OnboardingState {
  const steps = Object.fromEntries(ONBOARDING_STEPS.map((step) => [step, { status: "pending", at: "" }])) as OnboardingState["steps"];
  return { steps, dismissed: false, started_at: "", completed_at: "", know_card: null, authorized_dirs: [], profiles: null };
}

export function readOnboardingState(db: RunnerDatabase): OnboardingState {
  const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(ONBOARDING_KEY);
  const state = emptyState();
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row?.value || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch { /* 坏数据按没开始处理 */ }
  const steps = raw.steps && typeof raw.steps === "object" ? raw.steps as Record<string, { status?: unknown; at?: unknown }> : {};
  for (const step of ONBOARDING_STEPS) {
    const status = steps[step]?.status;
    if (status === "done" || status === "skipped") state.steps[step] = { status, at: typeof steps[step]?.at === "string" ? steps[step].at as string : "" };
  }
  state.dismissed = raw.dismissed === true;
  state.started_at = typeof raw.started_at === "string" ? raw.started_at : "";
  state.completed_at = typeof raw.completed_at === "string" ? raw.completed_at : "";
  // tools 这一步是 2026-12-17 加的：之前就做完上手的人不用再补。
  if (state.completed_at && !steps.tools) state.steps.tools = { status: "skipped", at: state.completed_at };
  state.know_card = raw.know_card && typeof raw.know_card === "object" ? raw.know_card as KnowCard : null;
  state.authorized_dirs = Array.isArray(raw.authorized_dirs) ? raw.authorized_dirs.filter((dir): dir is string => typeof dir === "string") : [];
  state.profiles = raw.profiles && typeof raw.profiles === "object" ? raw.profiles as ProfileBatch : null;
  return state;
}

export function writeOnboardingState(db: RunnerDatabase, state: OnboardingState, now = new Date()): OnboardingState {
  db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [ONBOARDING_KEY, JSON.stringify(state), now.toISOString()]
  );
  return state;
}

export function updateOnboardingState(db: RunnerDatabase, change: (state: OnboardingState) => void, now = new Date()): OnboardingState {
  return db.transaction(() => {
    const state = readOnboardingState(db);
    change(state);
    if (!state.started_at) state.started_at = now.toISOString();
    if (!state.completed_at && ONBOARDING_STEPS.every((step) => state.steps[step].status !== "pending")) state.completed_at = now.toISOString();
    return writeOnboardingState(db, state, now);
  }).immediate();
}

export function setOnboardingStep(db: RunnerDatabase, step: OnboardingStep, status: OnboardingStepStatus, now = new Date()): OnboardingState {
  return updateOnboardingState(db, (state) => { state.steps[step] = { status, at: status === "pending" ? "" : now.toISOString() }; }, now);
}

/** 首页要不要自动打开上手：没完成、没点过"稍后"。 */
export function onboardingPhase(state: OnboardingState): "new" | "active" | "dismissed" | "done" {
  if (state.completed_at) return "done";
  if (state.dismissed) return "dismissed";
  return state.started_at ? "active" : "new";
}

/** 当前该做的一步：第一个还没处理的。全部处理过时为空。 */
export function currentOnboardingStep(state: OnboardingState): OnboardingStep | "" {
  return ONBOARDING_STEPS.find((step) => state.steps[step].status === "pending") ?? "";
}
