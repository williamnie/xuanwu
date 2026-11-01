// TD-8 L1：pi.model_policy 与 resolveModelFor 的回落规则。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { getPiSupervisor, updatePiSupervisor } from "../../db/repositories/pi.ts";
import { createDefaultRouter } from "../../http/server.ts";
import { MODEL_POLICY_PREFERENCE_KEY, parseModelPolicy, resolveModelFor, saveModelPolicy, storedModelPolicy } from "./modelPolicy.ts";

const tempRoots: string[] = [];
afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

async function database(): Promise<RunnerDatabase> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-model-policy-"));
  tempRoots.push(root);
  const db = await openDatabase({ stateDir: join(root, "state") });
  ensureDefaultPiAgent(db);
  updatePiSupervisor(db, { model_provider: "supervisor-provider", model_id: "supervisor-model" });
  return db;
}

const chat = { provider: "anthropic", model: "chat-model" };

describe("resolveModelFor", () => {
  test("没保存过策略：所有用途回落到 Supervisor 的模型", async () => {
    const db = await database();
    for (const purpose of ["chat", "triage", "memory", "brief", "notification"] as const) {
      expect(resolveModelFor(db, purpose)).toEqual({ provider: "supervisor-provider", model: "supervisor-model", purpose, source: "supervisor" });
    }
  });

  test("用途自己配了用自己的，没配回落到 chat", async () => {
    const db = await database();
    saveModelPolicy(db, { chat, triage: { provider: "openai", model: "small" }, memory: null });
    expect(resolveModelFor(db, "chat")).toEqual({ ...chat, purpose: "chat", source: "purpose" });
    expect(resolveModelFor(db, "triage")).toEqual({ provider: "openai", model: "small", purpose: "triage", source: "purpose" });
    expect(resolveModelFor(db, "memory")).toEqual({ ...chat, purpose: "memory", source: "chat" });
    expect(resolveModelFor(db, "brief")).toEqual({ ...chat, purpose: "brief", source: "chat" });
    expect(resolveModelFor(db, "notification")).toEqual({ ...chat, purpose: "notification", source: "chat" });
  });

  test("连对话模型都没有时返回 null", async () => {
    const db = await database();
    updatePiSupervisor(db, { model_provider: "", model_id: "" });
    expect(resolveModelFor(db, "triage")).toBeNull();
  });

  test("坏数据按未设置处理，不抛错", async () => {
    const db = await database();
    db.sqlite.run("insert into app_preferences (key, value, updated_at) values (?, ?, ?)", [MODEL_POLICY_PREFERENCE_KEY, "{not json", new Date().toISOString()]);
    expect(resolveModelFor(db, "brief")?.source).toBe("supervisor");
    db.sqlite.run("update app_preferences set value=? where key=?", [JSON.stringify({ chat: { provider: "" }, triage: { provider: "x", model: "y" } }), MODEL_POLICY_PREFERENCE_KEY]);
    expect(resolveModelFor(db, "triage")).toMatchObject({ provider: "x", model: "y", source: "purpose" });
    expect(resolveModelFor(db, "memory")?.source).toBe("supervisor");
  });
});

describe("保存与校验", () => {
  test("chat 必填；未知用途、缺字段拒绝", () => {
    expect(() => parseModelPolicy({ triage: chat })).toThrow("chat");
    expect(() => parseModelPolicy({ chat, vision: chat })).toThrow("未知用途");
    expect(() => parseModelPolicy({ chat, triage: { provider: "openai" } })).toThrow("triage.model");
    expect(() => parseModelPolicy([])).toThrow();
    expect(parseModelPolicy({ chat: { provider: " anthropic ", model: " m " } })).toEqual({
      chat: { provider: "anthropic", model: "m" }, triage: null, memory: null, brief: null, notification: null
    });
  });

  test("保存 chat 同步 Supervisor；经 PATCH /api/pi/supervisor 改模型时策略里的 chat 跟上", async () => {
    const db = await database();
    saveModelPolicy(db, { chat, triage: { provider: "openai", model: "small" } });
    expect(getPiSupervisor(db)).toMatchObject({ model_provider: "anthropic", model_id: "chat-model" });

    const router = createDefaultRouter({ database: db });
    const patched = await router.handle(new Request("http://127.0.0.1/api/pi/supervisor", {
      method: "PATCH", body: JSON.stringify({ model_provider: "openai", model_id: "big" })
    }));
    expect(patched.status).toBe(200);
    expect(storedModelPolicy(db)).toMatchObject({ chat: { provider: "openai", model: "big" }, triage: { provider: "openai", model: "small" } });
    expect(resolveModelFor(db, "memory")).toMatchObject({ provider: "openai", model: "big", source: "chat" });
  });
});

describe("/api/pi/model-policy", () => {
  test("GET 返回生效策略与各用途解析结果；PUT 校验、记审计；托管执行者 403", async () => {
    const db = await database();
    const router = createDefaultRouter({ database: db });
    const initial = await (await router.handle(new Request("http://127.0.0.1/api/pi/model-policy"))).json() as any;
    expect(initial.policy.chat).toEqual({ provider: "supervisor-provider", model: "supervisor-model" });
    expect(initial.stored.chat).toBeNull();
    expect(initial.resolved.triage.source).toBe("supervisor");

    const put = (body: unknown, headers: Record<string, string> = {}) => router.handle(new Request("http://127.0.0.1/api/pi/model-policy", {
      method: "PUT", body: JSON.stringify(body), headers
    }));
    expect((await put({ triage: chat })).status).toBe(400);
    expect((await put({ chat }, { "x-xuanwu-managed-execution": "1" })).status).toBe(403);
    const saved = await put({ chat, brief: { provider: "openai", model: "brief-model" } });
    expect(saved.status).toBe(200);
    const body = await saved.json() as any;
    expect(body.resolved.brief).toEqual({ provider: "openai", model: "brief-model", purpose: "brief", source: "purpose" });
    expect(body.resolved.notification).toEqual({ ...chat, purpose: "notification", source: "chat" });
    const audit = db.sqlite.query<{ n: number }, []>("select count(*) n from pi_action_events where event_type='model_policy_updated'").get();
    expect(audit?.n).toBe(1);
  });
});
