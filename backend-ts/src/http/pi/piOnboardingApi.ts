/**
 * 上手接口（docs/design/personal-agent-experience.md 第 4 节）。写操作只接受用户：托管执行者 403。
 *
 * | GET  /api/pi/onboarding                   进度、当前一步、模型是否接上、汇总卡、名片批量进度 |
 * | POST /api/pi/onboarding/steps/:step       { status: done / skipped / pending }               |
 * | POST /api/pi/onboarding/dismiss           { dismissed }：首页不再自动打开上手                  |
 * | POST /api/pi/onboarding/know/scan         只读扫描 Codex / Claude，整理汇总卡                  |
 * | POST /api/pi/onboarding/know/accept       { about, habits, add_paths }：收下并批量起草名片     |
 * | POST /api/pi/onboarding/know/folder       { dir }：用户同意后读这个目录下的仓库                |
 * | GET  /api/pi/onboarding/report            第一次汇报                                           |
 * | POST /api/pi/onboarding/say               { text }：对 Pi 说一句                               |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { TriageModelUnavailableError, type TriageModel } from "../../pi/inbox/triageRunner.ts";
import { OnboardingError } from "../../pi/onboarding/onboardingErrors.ts";
import { authorizeFolder } from "../../pi/onboarding/onboardingFolders.ts";
import { acceptKnowCard, buildKnowCard } from "../../pi/onboarding/onboardingKnow.ts";
import { startProfileBatch } from "../../pi/onboarding/onboardingProfiles.ts";
import { firstReport } from "../../pi/onboarding/onboardingReport.ts";
import { onboardingSay } from "../../pi/onboarding/onboardingSay.ts";
import {
  currentOnboardingStep, isOnboardingStep, onboardingPhase, readOnboardingState, setOnboardingStep, updateOnboardingState,
  type OnboardingState
} from "../../pi/onboarding/onboardingState.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";

export type PiOnboardingApiContext = {
  database: RunnerDatabase;
  /** 整理汇总卡、回答"对 Pi 说"用的模型；undefined 表示还没接上模型 */
  model?: () => TriageModel | undefined;
  /** "对 Pi 说"和批量起草项目名片各自的用途；不传时用 model */
  sayModel?: () => TriageModel | undefined;
  profileModel?: () => TriageModel | undefined;
};

export function registerPiOnboardingRoutes(router: Router, context: PiOnboardingApiContext): void {
  const db = context.database;
  const model = () => context.model?.();
  const sayModel = () => (context.sayModel ?? context.model)?.();
  const profileModel = () => (context.profileModel ?? context.model)?.();
  router.get("/api/pi/onboarding", () => json(onboardingView(db, Boolean(model()))));
  router.post("/api/pi/onboarding/steps/:step", async (request) => {
    const actor = requireUser(request);
    const step = segments(request)[4] ?? "";
    if (!isOnboardingStep(step)) throw new HttpError(400, `unknown onboarding step ${step}`);
    const status = cleanString((await body(request)).status);
    if (status !== "done" && status !== "skipped" && status !== "pending") throw new HttpError(400, "status must be done, skipped or pending");
    const state = setOnboardingStep(db, step, status);
    audit(db, actor, "onboarding.step_updated", { step, status });
    return json(onboardingView(db, Boolean(model()), state));
  });
  router.post("/api/pi/onboarding/dismiss", async (request) => {
    const actor = requireUser(request);
    const dismissed = (await body(request)).dismissed !== false;
    const state = updateOnboardingState(db, (draft) => { draft.dismissed = dismissed; });
    audit(db, actor, "onboarding.dismissed", { dismissed });
    return json(onboardingView(db, Boolean(model()), state));
  });
  router.post("/api/pi/onboarding/know/scan", (request) => guarded(async () => {
    const actor = requireUser(request);
    const card = await buildKnowCard(db, { model: model(), signal: request.signal });
    audit(db, actor, "onboarding.know_scanned", { projects: card.projects.length, counts: card.counts, model: card.model, notes: card.notes });
    return json({ card });
  }));
  router.post("/api/pi/onboarding/know/folder", async (request) => guarded(async () => {
    const actor = requireUser(request);
    const dir = authorizeFolder(db, (await body(request)).dir);
    audit(db, actor, "onboarding.folder_authorized", { dir });
    const card = await buildKnowCard(db, { model: model(), signal: request.signal, scan: false });
    return json({ dir, card });
  }));
  router.post("/api/pi/onboarding/know/accept", async (request) => guarded(async () => {
    const actor = requireUser(request);
    const input = await body(request);
    const result = acceptKnowCard(db, { about: input.about, habits: input.habits, addPaths: input.add_paths, actor });
    audit(db, actor, "onboarding.know_accepted", { memories: result.memories.length, created: result.created.map((project) => project.id) });
    startProfileBatch(db, { model: profileModel(), actor });
    return json({ memories: result.memories.length, created: result.created.map((project) => project.id), ...onboardingView(db, Boolean(model())) });
  }));
  router.get("/api/pi/onboarding/report", () => json({ report: firstReport(db) }));
  router.post("/api/pi/onboarding/say", async (request) => guarded(async () => {
    const actor = requireUser(request);
    const result = await onboardingSay(db, { text: (await body(request)).text, actor, model: sayModel(), signal: request.signal });
    audit(db, actor, "onboarding.said", { action: result.action, step: result.step, memory_id: result.memory?.id ?? "" });
    return json(result);
  }));
}

export function onboardingView(db: RunnerDatabase, modelReady: boolean, state: OnboardingState = readOnboardingState(db)) {
  return {
    phase: onboardingPhase(state),
    current_step: currentOnboardingStep(state),
    model_configured: modelReady,
    steps: state.steps,
    dismissed: state.dismissed,
    started_at: state.started_at,
    completed_at: state.completed_at,
    know_card: state.know_card,
    authorized_dirs: state.authorized_dirs,
    profiles: state.profiles
  };
}

async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof OnboardingError) throw new HttpError(error.status, error.message);
    if (error instanceof TriageModelUnavailableError) throw new HttpError(409, `还没接上模型：${error.message}`);
    if (error instanceof HttpError || (error instanceof DOMException && error.name === "AbortError")) throw error;
    throw new HttpError(502, `Pi 这次没答上来：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const parsed = await parseJsonBody(request).catch(() => null) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function segments(request: Request): string[] {
  return new URL(request.url).pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
}

function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") throw new HttpError(403, "托管执行者不能操作上手");
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

function audit(db: RunnerDatabase, actor: string, eventType: string, payload: Record<string, unknown>): void {
  createPiActionEvent(db, {
    action_id: `onboarding:${crypto.randomUUID()}`,
    actor,
    event_type: eventType,
    payload_json: JSON.stringify(payload),
    reason: `onboarding ${eventType}`
  });
}
