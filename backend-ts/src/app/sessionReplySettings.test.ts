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

function delayed() {
  let send!: (value: unknown) => void;
  const result = new Promise<unknown>(resolve => { send = resolve; });
  return { result, send };
}

test("首查超时不挡住输入，Codex 和 agy 稍后返回的名单能立刻选，并发查询只发一次", async () => {
  const codex = delayed(), gemini = delayed();
  let calls = 0;
  const a = agy(() => { calls++; return codex.result; }), b = agy(() => { calls++; return gemini.result; });
  const started = performance.now();
  const initial = await Promise.all([replyModels(a, "codex"), replyModels(a, "codex"), replyModels(b, "antigravity")]);
  expect(initial).toEqual([[], [], []]);
  expect(performance.now() - started).toBeLessThan(2500);
  expect(calls).toBe(2);
  codex.send({ data: [{ ...row("codex-test", "Test"), additionalSpeedTiers: ["fast"], serviceTiers: [] }] });
  gemini.send([row("gemini-test", "Gemini Test")]);
  await Bun.sleep(0);
  expect(await replyModels(a, "codex")).toMatchObject([{ id: "codex-test", fast: true }]);
  expect(await replyModels(b, "antigravity")).toMatchObject([{ id: "gemini-test", name: "Gemini Test" }]);
  expect(calls).toBe(2);
});

test("模型查询卡死后允许重新拉取，旧查询晚到不能盖掉新名单", async () => {
  const old = delayed(), now = Date.now, start = now();
  let calls = 0;
  const provider = agy(async () => ++calls === 1 ? old.result : [row("new", "新")]);
  try {
    const first = replyModels(provider, "antigravity");
    Date.now = () => start + 65_000;
    expect(await replyModels(provider, "antigravity")).toMatchObject([{ id: "new" }]);
    old.send([row("old", "旧")]);
    await first;
    expect(await replyModels(provider, "antigravity")).toMatchObject([{ id: "new" }]);
    expect(calls).toBe(2);
  } finally { Date.now = now; }
});

test("取模型短暂失败后可以重试，刷新期间保留最近成功的结果，长期取不到要清掉旧名单", async () => {
  const now = Date.now, start = now();
  let calls = 0;
  const provider = agy(async () => {
    if (++calls === 1) throw new Error("连接还没就绪");
    return calls === 2 ? [row("active", "可用")] : [];
  });
  try {
    expect(await replyModels(provider, "antigravity")).toEqual([]);
    expect(await replyModels(provider, "antigravity")).toEqual([]);
    expect(calls).toBe(1);
    Date.now = () => start + 4000;
    expect(await replyModels(provider, "antigravity")).toMatchObject([{ id: "active" }]);
    Date.now = () => start + 65_000;
    expect(await replyModels(provider, "antigravity")).toMatchObject([{ id: "active" }]);
    expect(calls).toBe(3);
    Date.now = () => start + 600_000;
    expect(await replyModels(provider, "antigravity")).toEqual([]);
  } finally { Date.now = now; }
});

test("Codex 只标记实际默认模型，默认模型也能选择它支持的档位", async () => {
  const provider = agy(async () => ({ data: ["one", "two"].map((id, i) => ({
    ...row(id, id), isDefault: i === 1, additionalSpeedTiers: [], serviceTiers: [],
  })) }));
  const models = await replyModels(provider, "codex");
  expect(models.filter(one => one.isDefault).map(one => one.id)).toEqual(["two"]);
});
