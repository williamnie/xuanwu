import { type FauxResponseStep, type FauxResponseFactory, fauxProvider, getCurrentTools, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { type Brain, brainOf } from "../model.ts";

/** 照剧本念的假模型，不花钱。给单元测试用。 */
export async function fauxBrain(steps: FauxResponseStep[] = [], provider = "xuanwu-faux"): Promise<{ brain: Brain; add(...more: FauxResponseStep[]): void; left(): number }> {
  const faux = fauxProvider({ provider, models: [{ id: "faux", contextWindow: 200_000 }] });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: "/dev/null", refreshOnCreate: false });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey(provider, "none");
  // 剧本只写要办的事。模型没拿到声明时，和真实调用一样先查目录，等下一步再按原参数尝试一次。
  // 不改可用工具、不伪造发现结果。查不到、已撤销或无权使用仍由 SDK 与关口拒绝。
  const todo = [...steps];
  const after = new Map<string, Awaited<ReturnType<FauxResponseFactory>>>();
  const respond: FauxResponseFactory = async (context, options, state, model) => {
    const last = context.messages.findLast(m => m.role === "toolResult" || m.role === "assistant");
    if (last?.role === "toolResult" && after.has(last.toolCallId)) {
      const ready = after.get(last.toolCallId)!;
      after.delete(last.toolCallId);
      return ready;
    }
    const step = todo.shift();
    if (!step) throw Error("No more faux responses queued");
    const result = typeof step === "function" ? await step(context,options,state,model) : step;
    if (result.stopReason !== "toolUse") return result;
    const shown = new Set(getCurrentTools(context.messages).map(t => t.name));
    const missing = [...new Set(result.content.flatMap(c => c.type === "toolCall" && !shown.has(c.name) ? [c.name] : []))];
    if (!missing.length || !shown.has("tool_search")) return result;
    const calls = missing.map(query => fauxToolCall("tool_search", { query, limit: 1 }));
    after.set(calls.at(-1)!.id, result);
    faux.appendResponses([respond]);
    return fauxAssistantMessage(calls,{stopReason:"toolUse"});
  };
  faux.setResponses(steps.map(() => respond));
  return { brain: brainOf(runtime, faux.getModel(), "low"), add: (...more) => {
    todo.push(...more); faux.appendResponses(more.map(() => respond));
  }, left: () => faux.getPendingResponseCount() };
}
