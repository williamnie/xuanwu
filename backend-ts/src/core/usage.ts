import { chinese, fixed } from "./words.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { Brain, Used } from "./model.ts";

export const sourceNames = { main: "主脑", helper: "帮手", sort: "分拣", title: "起名", context: "整理上下文", code: "代码活", legacy: "以前没分" };
export type Source = Exclude<keyof typeof sourceNames, "legacy">;

/** 同一个运行时会同时分拣、查资料或起名。归属跟着这次调用走。 */
export const usageFrom = new AsyncLocalStorage<{ source: Source; job?: string; issueId?: number }>();

// 自填地址的模型也有 cost，四项全是占位的零。
export function hasPrice(cost: Model<Api>["cost"] | undefined): cost is Model<Api>["cost"] {
  return !!cost && [cost.input, cost.cacheRead, cost.cacheWrite, cost.output].some(n => n > 0);
}

/** 代码执行器给的是整次活的用量，不能套单次请求的长上下文阶梯价。 */
function estimate(runtime: Brain["runtime"], used: Used): number | null {
  const { provider, model } = used;
  if (!model || !provider) return null;
  const providers = provider === "codex" ? ["openai-codex", "openai"] : provider === "claude" ? ["anthropic"] : [provider];
  for (const name of providers) {
    const price = runtime.getModel(name, model)?.cost;
    if (!hasPrice(price)) continue;
    return ((used.input + (used.unsplit ?? 0)) * price.input + used.cached * price.cacheRead + (used.cacheWrite ?? 0) * price.cacheWrite + used.output * price.output) / 1_000_000;
  }
  return null;
}

export function entryOf(brain: Brain, used: Used) {
  const source = used.source ?? "main", code = source === "code";
  const cost = code ? estimate(brain.runtime, used) : used.usd;
  const usd = cost != null && Number.isFinite(cost) && cost >= 0 ? cost : null;
  return {
    source, provider: used.provider ?? (code ? null : brain.model.provider), model: used.model ?? (code ? null : brain.model.id),
    machine: used.machine ?? "本机", job: used.job ?? null, issueId: used.issueId ?? null,
    input: used.input, cached: used.cached, cacheWrite: used.cacheWrite ?? 0, output: used.output, calls: used.calls,
    ...(used.unsplit ? { unsplit: used.unsplit } : {}), usd, estimated: code && usd !== null,
  };
}

/** 老流水的 input 已经包含缓存写入，不能再拆，也不能拿现在的价补算。 */
export function usageLine(text: string, amount: number, t = chinese): string {
  const one = JSON.parse(text) as ReturnType<typeof entryOf>;
  if (!one.source) return `${t("以前没分")} · ${amount} token · ${t("没有价格")}`;
  const who = [fixed(t, sourceNames[one.source]), one.job, one.issueId && `Issue #${one.issueId}`, one.machine === "本机" ? t("本机") : one.machine, one.provider, one.model ?? t("模型未知")].filter(Boolean).join(" · ");
  const cost = one.usd === null ? t("没有价格") : (one.estimated ? t("估算 ") : "") + t("{0} 美元", one.usd > 0 && one.usd < 0.0001 ? t("不到 0.0001") : one.usd.toFixed(4));
  if (one.unsplit) return `${who} · ${amount} token${t("（只报了总数{0}）", one.estimated ? t("，按输入价估") : "")}· ${cost}`;
  return `${who} · ${amount} token${t("（新输入 {0}，缓存读 {1}、写 {2}，输出 {3}）", one.input, one.cached, one.cacheWrite, one.output)}· ${cost}`;
}
