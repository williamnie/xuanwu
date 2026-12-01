/**
 * TD-8 A3：按用途分模型。
 *
 * | GET /api/pi/model-policy | `{ policy, stored, resolved }`：policy 为生效策略（chat 缺失时取 Supervisor 的模型），resolved 为各用途实际用的模型及来源 |
 * | PUT /api/pi/model-policy | 保存 `{ chat, triage, memory, brief, notification }`，chat 必填，其余可 null（回落到 chat） |
 *
 * 只有用户能写：托管执行者（`x-xuanwu-managed-execution: 1`）写入一律 403。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import {
  MODEL_PURPOSES,
  ModelPolicyValidationError,
  effectiveModelPolicy,
  resolveModelFor,
  saveModelPolicy,
  storedModelPolicy
} from "../../pi/runtime/modelPolicy.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export function registerPiModelPolicyRoutes(router: Router, context: { database: RunnerDatabase }): void {
  router.get("/api/pi/model-policy", () => json(modelPolicyView(context.database)));
  router.put("/api/pi/model-policy", async (request) => {
    if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") throw new HttpError(403, bt("b.http.pi.piModelPolicyApi.1"));
    const body = await parseJsonBody(request);
    try {
      const policy = saveModelPolicy(context.database, body);
      createPiActionEvent(context.database, {
        action_id: `model-policy:${crypto.randomUUID()}`,
        actor: "user",
        error: "",
        event_type: "model_policy_updated",
        payload_json: JSON.stringify({ policy }),
        reason: "model policy updated",
        result_json: JSON.stringify({ status: "succeeded" })
      });
    } catch (error) {
      if (error instanceof ModelPolicyValidationError) throw new HttpError(400, error.message);
      throw error;
    }
    return json(modelPolicyView(context.database));
  });
}

export function modelPolicyView(db: RunnerDatabase) {
  return {
    policy: effectiveModelPolicy(db),
    stored: storedModelPolicy(db),
    resolved: Object.fromEntries(MODEL_PURPOSES.map((purpose) => [purpose, resolveModelFor(db, purpose)]))
  };
}
