// 省钱路由：后台会话换便宜档模型、封顶思考档、共用固定缓存键；主人对话不动。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { getPiSupervisor, updatePiSupervisor, type PiAgent } from "../../db/repositories/pi.ts";
import { saveModelPolicy } from "./modelPolicy.ts";
import { BRAIN_BACKGROUND_SOURCE, capThinking, installStableCacheKey, runtimeAgentFor, runtimeCacheKey, withCacheKey } from "./costRouting.ts";

const tempRoots: string[] = [];
afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

async function database(): Promise<{ db: RunnerDatabase; agent: PiAgent }> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-cost-routing-"));
  tempRoots.push(root);
  const db = await openDatabase({ stateDir: join(root, "state") });
  ensureDefaultPiAgent(db);
  updatePiSupervisor(db, { model_provider: "openai", model_id: "big", thinking_level: "xhigh" });
  return { db, agent: getPiSupervisor(db)! };
}

describe("runtimeAgentFor", () => {
  test("主人对话：模型和思考档原样", async () => {
    const { db, agent } = await database();
    saveModelPolicy(db, { chat: { provider: "openai", model: "big" }, triage: { provider: "openai", model: "cheap" } });
    const routed = runtimeAgentFor(db, { agent, promptProfile: "chat", source: "runner_chat" });
    expect([routed.model_id, routed.thinking_level]).toEqual(["big", "xhigh"]);
  });

  test("后台管事回合：还是对话模型，思考档最多 medium", async () => {
    const { db, agent } = await database();
    saveModelPolicy(db, { chat: { provider: "openai", model: "big" }, triage: { provider: "openai", model: "cheap" } });
    const routed = runtimeAgentFor(db, { agent, promptProfile: "chat", source: BRAIN_BACKGROUND_SOURCE });
    expect([routed.model_id, routed.thinking_level]).toEqual(["big", "medium"]);
  });

  test("内部任务：换便宜档并按任务封顶", async () => {
    const { db, agent } = await database();
    saveModelPolicy(db, { chat: { provider: "openai", model: "big" }, triage: { provider: "anthropic", model: "cheap" } });
    const acceptance = runtimeAgentFor(db, { agent, promptProfile: "acceptance" });
    expect([acceptance.model_provider, acceptance.model_id, acceptance.thinking_level]).toEqual(["anthropic", "cheap", "medium"]);
    expect(runtimeAgentFor(db, { agent, promptProfile: "recovery" }).thinking_level).toBe("low");
    expect(runtimeAgentFor(db, { agent, promptProfile: "memory_reflection" }).thinking_level).toBe("low");
  });

  test("没设便宜档：回落到对话模型，只封顶思考档", async () => {
    const { db, agent } = await database();
    const routed = runtimeAgentFor(db, { agent, promptProfile: "recovery" });
    expect([routed.model_provider, routed.model_id, routed.thinking_level]).toEqual(["openai", "big", "low"]);
  });
});

describe("capThinking", () => {
  test("低于上限的不抬高；认不出的按 medium 算", async () => {
    const { agent } = await database();
    expect(capThinking({ ...agent, thinking_level: "minimal" }, "medium").thinking_level).toBe("minimal");
    expect(capThinking({ ...agent, thinking_level: "bogus" }, "low").thinking_level).toBe("low");
    expect(capThinking({ ...agent, thinking_level: "bogus" }, "high").thinking_level).toBe("bogus");
  });
});

describe("缓存键", () => {
  test("同一类会话共用一个键", () => {
    expect(runtimeCacheKey({ promptProfile: "chat" })).toBe("xuanwu-chat");
    expect(runtimeCacheKey({ promptProfile: "chat", source: BRAIN_BACKGROUND_SOURCE })).toBe("xuanwu-main");
    expect(runtimeCacheKey({ promptProfile: "acceptance" })).toBe("xuanwu-acceptance");
  });

  test("只替换已带 prompt_cache_key 的请求", () => {
    expect(withCacheKey({ prompt_cache_key: "session-uuid", input: [] }, "k")).toEqual({ prompt_cache_key: "k", input: [] });
    expect(withCacheKey({ prompt_cache_key: undefined, input: [] }, "k")).toEqual({ prompt_cache_key: undefined, input: [] });
    expect(withCacheKey({ messages: [] }, "k")).toEqual({ messages: [] });
  });

  test("包装后的运行时先跑原有的 onPayload，再换键", async () => {
    let seen: Record<string, unknown> | undefined;
    const runtime = {
      streamSimple: async (_model: unknown, _context: unknown, options?: { onPayload?: (p: unknown, m: unknown) => unknown }) => {
        seen = await options!.onPayload!({ prompt_cache_key: "session-uuid", tag: "raw" }, {}) as Record<string, unknown>;
      }
    };
    installStableCacheKey(runtime as never, "xuanwu-main");
    await (runtime.streamSimple as (m: unknown, c: unknown, o: unknown) => Promise<void>)({}, {}, {
      onPayload: (params: Record<string, unknown>) => ({ ...params, tag: "extension" })
    });
    expect(seen).toEqual({ prompt_cache_key: "xuanwu-main", tag: "extension" });
  });
});

describe("长缓存", () => {
  test("OpenAI 系接口要 24 小时缓存，其他不改；调用方指定的优先", async () => {
    const { preferredCacheRetention } = await import("./costRouting.ts");
    expect(preferredCacheRetention({ api: "openai-responses" })).toBe("long");
    expect(preferredCacheRetention({ api: "openai-codex-responses" })).toBe("long");
    expect(preferredCacheRetention({ api: "anthropic-messages" })).toBeUndefined();
    let seen: Record<string, unknown> | undefined;
    const runtime = { streamSimple: (_m: unknown, _c: unknown, options?: Record<string, unknown>) => { seen = options; } };
    installStableCacheKey(runtime as never, "xuanwu-chat");
    (runtime.streamSimple as (m: unknown, c: unknown, o?: unknown) => void)({ api: "openai-responses" }, {});
    expect(seen?.cacheRetention).toBe("long");
    (runtime.streamSimple as (m: unknown, c: unknown, o?: unknown) => void)({ api: "openai-responses" }, {}, { cacheRetention: "none" });
    expect(seen?.cacheRetention).toBe("none");
  });
});
