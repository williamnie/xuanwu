import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai";
import { openKeys } from "./apiKeys.ts";
import { type KeyAccount, keyBrain } from "./keyBrain.ts";
import { modelFailure } from "./modelFailure.ts";
import { researchPackage } from "./packages/research.ts";

/** 考题：接口出错时，密钥和原文不往下传，但 Pi 要认得出该重试还是该压缩，主人要看得到真原因。 */
const secret = "sk-fake-only-1234567890";
const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const account = (provider: string, model: string): KeyAccount => ({ provider, name: provider, model, apiKey: secret, ...(provider === "custom" ? { baseUrl: "http://127.0.0.1:8765/v1" } : {}) });
async function fails(provider: string, model: string, status: number, message: string, code?: string) {
  const brain = await keyBrain(account(provider, model), model, async () => {
    if (!status) throw new Error("ECONNREFUSED " + secret);
    return Response.json({ error: { message: `${message} ${secret}`, code } }, { status });
  });
  const reply = await brain.runtime.completeSimple(brain.model, { messages: [{ role: "user", content: "在吗", timestamp: Date.now() }] });
  expect(reply.stopReason).toBe("error");
  expect(JSON.stringify(reply)).not.toContain(secret);
  return { retry: isRetryableAssistantError(reply), long: isContextOverflow(reply, brain.model.contextWindow), ...modelFailure(reply.errorMessage!) };
}

test("服务忙、限流、断网，Pi 认得出要重试；鉴权失败不重试", async () => {
  for (const [provider, model] of [["openai", "gpt-4.1-mini"], ["anthropic", "claude-haiku-4-5"], ["custom", "本地"]] as const) {
    for (const [status, why] of [[503, "The server is overloaded"], [429, "Rate limit reached"], [0, ""]] as const) {
      const got = await fails(provider, model, status, why);
      expect([provider, status, got.retry, got.long]).toEqual([provider, status, true, false]);
      expect(got.text).not.toMatch(/fetch|HTTP/);
    }
    expect(await fails(provider, model, 401, "bad key")).toMatchObject({ retry: false, long: false });
  }
});

test("对话太长，Pi 认得出要压缩，不说成模型名不对", async () => {
  const got = await fails("custom", "本地", 400, "the request exceeds the available context size, try increasing it");
  expect(got).toMatchObject({ long: true, retry: false });
  expect(got.text).toContain("太长");
  expect(got.text).not.toMatch(/模型名|[a-z_]/);
});

test("余额用完说余额，不说服务坏了或模型名不对，也不马上重试", async () => {
  for (const [provider, model, status, why, code] of [
    ["openai", "gpt-4.1-mini", 429, "You exceeded your current quota, please check your plan and billing details.", "insufficient_quota"],
    ["anthropic", "claude-haiku-4-5", 400, "Your credit balance is too low to access the Anthropic API."],
    ["openrouter", "openai/gpt-4.1-mini", 402, "Insufficient credits"],
  ] as const) {
    const got = await fails(provider, model, status, why, code);
    expect(got).toMatchObject({ kind: "quota", retry: false });
    expect(got.text).toMatch(/余额.*充值/);
  }
  // Gemini 每分钟限流也说 exceeded your current quota，后面写着多久能再试。
  expect((await fails("google", "gemini-2.5-flash", 429, "You exceeded your current quota. Please retry in 34s.")).text).not.toContain("充值");
});

test("用接口密钥查资料，服务闪断一次会自己再试，活不会直接失败", async () => {
  let calls = 0;
  const brain = await keyBrain(account("custom", "本地"), "本地", async () => {
    if (++calls === 1) return Response.json({ error: { message: "overloaded" } }, { status: 503 });
    return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: "查到了" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const worker = researchPackage({ brain, source: () => ({ id: "假的", search: async () => [] }) }).workers![0];
  const done = await new Promise<[boolean, string]>(yes => { worker.start({ id: "J1", task: "查一下", progress: () => {}, finish: (ok, text) => yes([ok, text]) }); });
  expect(done).toEqual([true, "查到了"]);
  expect(calls).toBe(2);
}, 15_000);

test("存过的模型下架了、有一条认不得，玄武照样开得起来，密钥都还在", () => {
  const home = mkdtempSync(join(tmpdir(), "xw-keys-")), file = join(home, "chatgpt/api-keys.json");
  homes.push(home);
  mkdirSync(join(home, "chatgpt"));
  const strange = { provider: "以后才有的", apiKey: secret + "-b", model: "x" };
  writeFileSync(file, JSON.stringify([{ provider: "openai", name: "OpenAI", model: "gpt-下架了", apiKey: secret }, strange, { provider: "anthropic", name: "Claude", model: "claude-haiku-4-5", apiKey: secret + "-c" }]));
  const keys = openKeys(home);
  expect(keys.view().filter(one => one.configured).map(one => one.provider)).toEqual(["openai", "anthropic"]);
  expect(keys.choices().some(one => one.model === "gpt-下架了")).toBe(false);
  expect(keys.choices()).toContainEqual({ provider: "key:openai", model: "gpt-4.1-mini" });
  keys.search.keep("brave", secret + "-d", undefined, () => {});
  const kept = readFileSync(file, "utf8");
  for (const part of [secret, "-b", "-c", "-d"]) expect(kept).toContain(part);
  expect(JSON.parse(kept)).toContainEqual(strange);
});
