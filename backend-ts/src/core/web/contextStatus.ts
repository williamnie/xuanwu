import { button, tag } from "./dom.ts";
import { t } from "./i18n.ts";
import type { State } from "./state.ts";
import { stepWords } from "./steps.ts";

export interface ContextStatus {
  state: "idle" | "preparing" | "rebuilding";
  since?: number;
  work?: "idle" | "queued" | "model" | "tool";
  workSince?: number;
  generation: number;
  predicted?: number;
  actual?: number;
  limit?: number;
}

function elapsedSeconds(since: number | undefined, now: number): number | null {
  return typeof since === "number" && since > 0 ? Math.max(1, Math.floor((now - since) / 1000)) : null;
}

/** 区分排队、整理/重建上下文与模型/工具等待阶段并展示耗时，空闲或未测用量不伪造数字。 */
export function contextStatusText(s: State, now: number): string {
  const ctx = s.contextStatus as ContextStatus | undefined;
  if (!ctx) return "";
  const ctxElapsed = elapsedSeconds(ctx.since, now);
  if (ctx.state === "rebuilding") {
    return ctxElapsed !== null ? t("contextRebuilding", String(ctxElapsed)) : t("contextRebuildingShort");
  }
  const ctxText = ctx.state === "preparing"
    ? (ctxElapsed !== null ? t("contextPreparing", String(ctxElapsed)) : t("contextPreparingShort"))
    : "";
  const workElapsed = elapsedSeconds(ctx.workSince, now);
  let workText = "";
  if (ctx.work === "queued") {
    workText = workElapsed !== null ? t("contextQueued", String(workElapsed)) : t("contextQueuedShort");
  } else if (ctx.work === "model") {
    workText = workElapsed !== null ? t("contextModel", String(workElapsed)) : t("contextModelShort");
  } else if (ctx.work === "tool") {
    if (s.thinking?.doing) {
      const doing = stepWords(s.thinking.doing);
      workText = workElapsed !== null ? t("contextToolNamed", doing, String(workElapsed)) : doing;
    } else {
      workText = workElapsed !== null ? t("contextTool", String(workElapsed)) : t("contextToolShort");
    }
  }
  if (workText && ctxText) return t("contextCombined", workText, ctxText);
  return workText || ctxText;
}

/** 对话尾部状态文案：同步重建优先于普通思考提示，排队和上下文整理在 thinking 为空时也可见。 */
export function chatStatusLine(s: State, now: number): string {
  const ctxLine = contextStatusText(s, now);
  if (s.contextStatus?.state === "rebuilding") return ctxLine;
  if (ctxLine) return ctxLine;
  if (s.thinking?.from === "owner") {
    return s.thinking.doing ? stepWords(s.thinking.doing) : t("thinkingShort");
  }
  return "";
}

/** 超长消息暂存时的紧凑单行操作条，重试和取消均走正常主人发言，不堆叠常驻卡片。 */
export function heldInputBar(
  count: number | undefined,
  onRetry?: () => Promise<unknown>,
  onDiscard?: () => Promise<unknown>,
): HTMLElement | null {
  if (!count || count <= 0 || (!onRetry && !onDiscard)) return null;
  return tag(
    "div",
    "lab-held-bar",
    { role: "status" },
    tag("span", "lab-note", {}, t("heldOversizeNotice", String(count))),
    tag(
      "div",
      "lab-actions",
      {},
      onRetry ? button(t("retryHeldAction"), onRetry, { small: true }) : null,
      onDiscard ? button(t("discardHeldAction"), onDiscard, { small: true }) : null,
    ),
  );
}
