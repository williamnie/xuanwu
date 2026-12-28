import type { Model } from "../providers/codex/adapter.ts";
import type { ExecutorProvider } from "../providers/types.ts";

export type ReplySettings = { model?: string; effort?: string; speed?: "fast" | "standard" };
export type ReplyExtras = { settings?: ReplySettings; files?: string[] };
export type ReplyModel = { id: string; /** 给人看的名字，没有就用 id。 */ name?: string; efforts?: string[]; fast?: boolean };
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

const cache = new WeakMap<ExecutorProvider, { at: number; result: Promise<ReplyModel[]> }>();
/** 原机的可用模型。取不到列表时保留手填入口，不让模型查询挡住普通续聊。 */
export async function replyModels(provider: ExecutorProvider, agent: string): Promise<ReplyModel[]> {
  if (agent === "claude") return ["sonnet", "opus", "haiku"].map(id => ({ id }));
  if (!provider.listModels) return [];
  const before = cache.get(provider);
  if (before && Date.now() - before.at < 60_000) return before.result;
  const entry = { at: Date.now(), result: undefined! as Promise<ReplyModel[]> };
  entry.result = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const list = await Promise.race([provider.listModels!(), new Promise(resolve => { timer = setTimeout(resolve, 1500); })]) as { data: Model[] };
      if (agent === "antigravity") return (list as unknown as Array<{ id: string; displayName: string }>).filter(m => modelId.test(m.id)).slice(0, 100).map(m => ({ id: m.id, name: m.displayName, efforts: [] }));
      return list.data.filter(m => !m.hidden && modelId.test(m.model) && m.model !== "codex-default").slice(0, 100).map(m => {
        const efforts = m.supportedReasoningEfforts.map(e => e.reasoningEffort).filter(e => effortLevels.includes(e));
        const fast = m.additionalSpeedTiers.includes("fast") || m.serviceTiers.some(t => t.id === "priority" || t.id === "fast");
        return { id: m.model, ...(efforts.length ? { efforts } : {}), fast };
      });
    } catch { return []; }
    finally { clearTimeout(timer); }
  })();
  cache.set(provider, entry);
  const list = await entry.result;
  // 刚起来时来不及取到，十秒后再问，不空上一分钟。
  if (!list.length) entry.at = Math.min(entry.at, Date.now() - 50_000);
  return list;
}
