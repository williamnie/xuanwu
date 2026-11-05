/**
 * Personal Agent 体验（docs/design/personal-agent-experience.md）的接口：项目名片（TD-10）、上手与圈子。
 * 两者共用"已配置的 Pi 模型"：没配置时传 undefined，各自降级（名片只存确定性字段，上手只列项目）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiTriageModel, piTriageModelConfigured } from "../../pi/inbox/triageModel.ts";
import { registerProjectProfileRoutes } from "../projectProfileApi.ts";
import type { Router } from "../router.ts";
import { registerCircleRoutes } from "./circleApi.ts";
import { registerPiOnboardingRoutes } from "./piOnboardingApi.ts";
import { registerTellRoutes } from "./tellApi.ts";

export function registerPersonalAgentRoutes(router: Router, db: RunnerDatabase): void {
  const model = () => piTriageModelConfigured(db) ? createPiTriageModel(db) : undefined;
  registerProjectProfileRoutes(router, { database: db, model });
  registerPiOnboardingRoutes(router, { database: db, model });
  registerCircleRoutes(router, { database: db, model });
  registerTellRoutes(router, { database: db, model });
}
