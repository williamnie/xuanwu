import { t } from "./i18n.ts";
import type { State } from "./state.ts";

export interface ContextStatus {
  state: "idle" | "preparing" | "rebuilding";
  since?: number;
  generation: number;
  predicted?: number;
  actual?: number;
  limit?: number;
}

/** 仅在整理或重建影响当前对话时输出阶段与耗时，空闲或未测用量不伪造数字。 */
export function contextStatusText(s: State, now: number): string {
  const ctx = (s as State & { contextStatus?: ContextStatus }).contextStatus;
  if (!ctx || ctx.state === "idle") return "";
  const elapsed = typeof ctx.since === "number" && ctx.since > 0
    ? Math.max(1, Math.floor((now - ctx.since) / 1000))
    : null;
  if (ctx.state === "preparing") {
    return elapsed !== null ? t("contextPreparing", String(elapsed)) : t("contextPreparingShort");
  }
  return elapsed !== null ? t("contextRebuilding", String(elapsed)) : t("contextRebuildingShort");
}
