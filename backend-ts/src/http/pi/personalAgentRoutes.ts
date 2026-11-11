/**
 * Personal Agent 体验（docs/design/personal-agent-experience.md）的接口：项目名片（TD-10）、上手与圈子。
 * 两者共用"已配置的 Pi 模型"：没配置时传 undefined，各自降级（名片只存确定性字段，上手只列项目）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { brainModelConfigured, createBrainModel, type BrainPurpose } from "../../pi/brain/brainModel.ts";
import { registerProjectProfileRoutes } from "../projectProfileApi.ts";
import type { Router } from "../router.ts";
import { registerCircleRoutes } from "./circleApi.ts";
import { registerPiOnboardingRoutes } from "./piOnboardingApi.ts";
import { registerTellRoutes } from "./tellApi.ts";

export function registerPersonalAgentRoutes(router: Router, db: RunnerDatabase): void {
  // 每组接口按自己的用途取模型（docs/pi-brain-call-inventory.md 表 1.2 第 17–21 行）。
  const modelFor = (purpose: BrainPurpose) => () => brainModelConfigured(db, purpose) ? createBrainModel(db, purpose) : undefined;
  registerProjectProfileRoutes(router, { database: db, model: modelFor("project_profile") });
  registerPiOnboardingRoutes(router, { database: db, model: modelFor("onboarding_know"), sayModel: modelFor("onboarding_say"),
    profileModel: modelFor("project_profile") });
  registerCircleRoutes(router, { database: db, model: modelFor("project_profile") });
  registerTellRoutes(router, { database: db, model: modelFor("tell") });
}
