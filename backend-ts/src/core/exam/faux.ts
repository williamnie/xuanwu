import { type FauxResponseStep, fauxProvider } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { type Brain, brainOf } from "../model.ts";

/** 照剧本念的假模型，不花钱。给单元测试用。 */
export async function fauxBrain(steps: FauxResponseStep[] = [], provider = "xuanwu-faux"): Promise<{ brain: Brain; add(...more: FauxResponseStep[]): void; left(): number }> {
  const faux = fauxProvider({ provider, models: [{ id: "faux", contextWindow: 200_000 }] });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: "/dev/null", refreshOnCreate: false });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey(provider, "none");
  faux.setResponses(steps);
  return { brain: brainOf(runtime, faux.getModel(), "low"), add: (...more) => faux.appendResponses(more), left: () => faux.getPendingResponseCount() };
}
