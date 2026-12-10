/**
 * 每日模型预算与用量（pi/runtime/modelBudget.ts）。
 *
 * | GET /api/pi/budget | `{ day, daily_usd, spent_usd, blocked, prices, fallback_price }` |
 * | PUT /api/pi/budget | 保存 `{ daily_usd?, prices? }`；prices 键为 provider/model，值为 `{ input, cached, output }`（美元 / 百万 token） |
 * | GET /api/pi/model-usage?days=7 | 最近几天按天、按来源汇总的调用次数、token 和估算花费 |
 *
 * 只有用户能写：托管执行者（`x-xuanwu-managed-execution: 1`）写入一律 403。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import { ModelBudgetValidationError, budgetStatus, saveBudgetSettings } from "../../pi/runtime/modelBudget.ts";
import { dayKey } from "../../usage/helpers.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export function registerPiBudgetRoutes(router: Router, context: { database: RunnerDatabase }): void {
  router.get("/api/pi/budget", () => json(budgetStatus(context.database)));
  router.put("/api/pi/budget", async (request) => {
    if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") throw new HttpError(403, bt("b.http.pi.piModelPolicyApi.1"));
    const body = await parseJsonBody(request);
    try {
      const settings = saveBudgetSettings(context.database, body);
      createPiActionEvent(context.database, {
        action_id: `model-budget:${crypto.randomUUID()}`, actor: "user", error: "", event_type: "model_budget_updated",
        payload_json: JSON.stringify(settings), reason: "model budget updated", result_json: JSON.stringify({ status: "succeeded" })
      });
    } catch (error) {
      if (error instanceof ModelBudgetValidationError) throw new HttpError(400, error.message);
      throw error;
    }
    return json(budgetStatus(context.database));
  });
  router.get("/api/pi/model-usage", (request) => {
    const days = Math.min(31, Math.max(1, Math.floor(Number(new URL(request.url).searchParams.get("days")) || 7)));
    return json(modelUsageReport(context.database, days));
  });
}

export function modelUsageReport(db: RunnerDatabase, days: number, now = new Date()) {
  const since = dayKey(new Date(now.getTime() - (days - 1) * 86_400_000));
  const rows = db.sqlite.query<Record<string, number | string>, [string]>(`
    select day, source, provider || '/' || model as model, count(*) as calls,
      sum(input_tokens) as input_tokens, sum(cache_read_tokens) as cache_read_tokens, sum(cache_write_tokens) as cache_write_tokens,
      sum(output_tokens) as output_tokens, round(sum(cost_usd), 4) as cost_usd
    from pi_model_usage where day >= ? group by day, source, model order by day desc, cost_usd desc`).all(since);
  const totals = new Map<string, { day: string; calls: number; cost_usd: number }>();
  for (const row of rows) {
    const total = totals.get(String(row.day)) ?? { day: String(row.day), calls: 0, cost_usd: 0 };
    total.calls += Number(row.calls);
    total.cost_usd = Math.round((total.cost_usd + Number(row.cost_usd)) * 10_000) / 10_000;
    totals.set(total.day, total);
  }
  return { days, since, totals: [...totals.values()], rows, budget: budgetStatus(db, now) };
}
