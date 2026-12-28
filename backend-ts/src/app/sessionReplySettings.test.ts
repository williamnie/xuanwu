import { expect, test } from "bun:test";
import type { ExecutorProvider } from "../providers/types.ts";
import { effortsFor, replyModels, settingsProblem } from "./sessionReplySettings.ts";

const row = (id: string, displayName: string) => ({ id, model: id, displayName, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] });
const agy = (listModels: () => Promise<unknown>) => ({ listModels }) as unknown as ExecutorProvider;

test("agy 的模型名里已经带着思考强度：照它自己的名字列，不另外给强度和速度", async () => {
  const models = await replyModels(agy(async () => [row("gemini-4-neon-low", "Gemini Neon (Low)"), row("claude-opus-5-5-high", "Claude Opus 5.5 (High)")]), "antigravity");
  expect(models).toEqual([{ id: "gemini-4-neon-low", name: "Gemini Neon (Low)", efforts: [] }, { id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)", efforts: [] }]);
  expect(effortsFor("antigravity")).toEqual([]);
  expect(settingsProblem("antigravity", { model: "gemini-4-neon-low" }, models)).toBeUndefined();
  expect(settingsProblem("antigravity", { model: "gemini-4-neon-low", effort: "high" }, models)).toContain("思考强度");
  expect(settingsProblem("antigravity", { speed: "fast" }, models)).toContain("Codex");
  expect(settingsProblem("antigravity", { model: "gemini-2-retired" }, models)).toContain("模型");
});

test("agy 刚起来时模型还没取到，过一会儿再问就有，不会空上一分钟", async () => {
  let ready = false;
  const provider = agy(async () => { if (!ready) throw new Error("还没起来"); return [row("gemini-4-neon-low", "Gemini Neon (Low)")]; });
  const now = Date.now, start = now();
  try {
    expect(await replyModels(provider, "antigravity")).toEqual([]);
    ready = true;
    Date.now = () => start + 15_000;
    expect(await replyModels(provider, "antigravity")).toHaveLength(1);
  } finally { Date.now = now; }
});
