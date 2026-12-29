import type { Model } from "../providers/codex/adapter.ts";
import type { ExecutorProvider } from "../providers/types.ts";

export type ReplySettings = { model?: string; effort?: string; speed?: "fast" | "standard" };
export type ReplyExtras = { settings?: ReplySettings; files?: string[] };
export type ReplyModel = { id: string; /** 给人看的名字，没有就用 id。 */ name?: string; efforts?: string[]; fast?: boolean; isDefault?: boolean };
export const modelId = /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,99}$/;
export const effortLevels = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
export const lockedSettings = "这次续聊只能沿用原设置，请在原会话里调整。";

export function settingsProblem(agent: string, settings: ReplySettings, models?: ReplyModel[]) {
  if (!models || !["codex", "claude", "antigravity"].includes(agent)) return lockedSettings;
  const selected = models.find(one => one.id === settings.model);
  if (settings.model && (!modelId.test(settings.model) || settings.model === "codex-default")) return "模型名称不对";
  // agy 只认自己列出来的那些。
  if (settings.model && agent === "antigravity" && models.length && !selected) return "这个模型现在用不了，请重新选";
  if (settings.speed && (agent !== "codex" || !["standard", "fast"].includes(settings.speed))) return "只有 Codex 可以设置速度";
  if (settings.speed === "fast" && selected?.fast === false) return "这个模型不支持 Fast";
  if (settings.effort && (!effortLevels.includes(settings.effort) || !effortsFor(agent, selected).includes(settings.effort))) return "这个模型不支持所选的思考强度";
}

export function effortsFor(agent: string, model?: ReplyModel) {
  // agy 的思考强度已经写在模型里。
  if (agent === "antigravity") return [];
  return model?.efforts ?? (agent === "claude" ? ["low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high", "xhigh"]);
}

type Catalog = {
  retryAt: number;
  last?: { models: ReplyModel[]; expires: number };
  waiting?: Promise<ReplyModel[]>;
};
const cache = new WeakMap<ExecutorProvider, Catalog>();
const usable = (entry: Catalog) => entry.last && Date.now() < entry.last.expires ? entry.last.models : [];

async function fetchModels(provider: ExecutorProvider, agent: string): Promise<ReplyModel[]> {
  try {
    const list = await provider.listModels!();
    if (agent === "antigravity") return (list as Array<{ id: string; displayName: string }>).filter(m => modelId.test(m.id)).slice(0, 100).map(m => ({ id: m.id, name: m.displayName, efforts: [] }));
    return (list as { data: Model[] }).data.filter(m => !m.hidden && modelId.test(m.model) && m.model !== "codex-default").slice(0, 100).map(m => {
      const efforts = m.supportedReasoningEfforts.map(e => e.reasoningEffort).filter(e => effortLevels.includes(e));
      const fast = m.additionalSpeedTiers.includes("fast") || m.serviceTiers.some(t => t.id === "priority" || t.id === "fast");
      return { id: m.model, ...(m.isDefault && { isDefault: true }), ...(efforts.length ? { efforts } : {}), fast };
    });
  } catch { return []; }
}

/** 页面最多等 1.5 秒。原机稍后才报出模型时，下一次打开列表也能立即拿到。 */
export async function replyModels(provider: ExecutorProvider, agent: string): Promise<ReplyModel[]> {
  if (agent === "claude") return ["sonnet", "opus", "haiku"].map(id => ({ id }));
  if (!provider.listModels) return [];
  const now = Date.now(), before = cache.get(provider);
  if (before && now < before.retryAt) return before.waiting ?? usable(before);

  // 卡死超过十秒才允许另查。每次只更新自己的记录，旧请求迟到不会覆盖新名单。
  const entry: Catalog = { retryAt: now + 10_000, last: before?.last };
  cache.set(provider, entry);
  const refresh = fetchModels(provider, agent).then(models => {
    const at = Date.now();
    if (models.length) entry.last = { models, expires: at + 180_000 };
    entry.retryAt = at + (models.length ? 60_000 : 2000);
  });
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); });
  entry.waiting = Promise.race([refresh, timeout]).then(() => {
    clearTimeout(timer);
    entry.waiting = undefined;
    return usable(entry);
  });
  return entry.waiting;
}
