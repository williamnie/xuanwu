// 每日模型预算闸门：记账、到线拦截、只通知一次、调高预算即恢复。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { modelUsageReport } from "../../http/pi/piBudgetApi.ts";
import { setAppPushActive } from "../../app/appPushRecipients.ts";
import {
  FALLBACK_PRICE, ModelBudgetExceededError, ModelBudgetValidationError, assertWithinBudget, budgetStatus, estimateCostUsd,
  installModelBudget, readBudgetSettings, recordModelUsage, saveBudgetSettings
} from "./modelBudget.ts";

const tempRoots: string[] = [];
afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

async function database(): Promise<RunnerDatabase> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-model-budget-"));
  tempRoots.push(root);
  const db = await openDatabase({ stateDir: join(root, "state") });
  // 主人的手机 App：玄武主动找人只走 App（contactDelivery）。
  db.sqlite.run("insert into app_devices(id,name,token_hash,created_at,scope,push_token) values('d1','phone','h1','2026-01-01T00:00:00Z','app','fcm-token')");
  setAppPushActive(db, true);
  return db;
}

function notices(db: RunnerDatabase): string[] {
  return db.sqlite.query<{ text: string }, []>("select text from app_messages").all().map((row) => row.text);
}

const cheap = { input: 0.1, cached: 0.01, output: 0.4 };

describe("花费估算", () => {
  test("未命中缓存和写缓存按全价输入，命中按缓存价", () => {
    expect(estimateCostUsd({ input: 2, cached: 0.2, output: 10 }, { input: 1_000, cacheWrite: 999_000, cacheRead: 1_000_000, output: 100_000 }))
      .toBeCloseTo(2 + 0.2 + 1, 6);
  });

  test("配了价格的模型按配置，没配的按兜底价", async () => {
    const db = await database();
    saveBudgetSettings(db, { daily_usd: 5, prices: { "openai/luna": cheap } });
    const configured = recordModelUsage(db, { source: "xuanwu-chat", provider: "openai", model: "luna", usage: { input: 1_000_000 } });
    const fallback = recordModelUsage(db, { source: "xuanwu-chat", provider: "openai", model: "sol", usage: { input: 1_000_000 } });
    expect([configured, fallback]).toEqual([0.1, FALLBACK_PRICE.input]);
  });
});

describe("闸门", () => {
  test("没到线照常放行；到线后拒绝所有调用并只通知一次", async () => {
    const db = await database();
    saveBudgetSettings(db, { daily_usd: 1 });
    assertWithinBudget(db);
    recordModelUsage(db, { source: "brain:inbox_triage", provider: "openai", model: "sol", usage: { output: 40_000 } }); // $0.8
    assertWithinBudget(db);
    expect(notices(db)).toEqual([]);
    recordModelUsage(db, { source: "xuanwu-chat", provider: "openai", model: "sol", usage: { output: 20_000 } }); // 累计 $1.2，过线
    expect(notices(db)).toEqual([expect.stringContaining("$1.00")]);
    expect(() => assertWithinBudget(db)).toThrow(ModelBudgetExceededError);
    expect(() => assertWithinBudget(db)).toThrow(ModelBudgetExceededError);
    expect(notices(db)).toHaveLength(1);
    expect(budgetStatus(db)).toMatchObject({ blocked: true, daily_usd: 1 });
  });

  test("调高预算立刻恢复", async () => {
    const db = await database();
    saveBudgetSettings(db, { daily_usd: 1 });
    recordModelUsage(db, { source: "xuanwu-chat", provider: "openai", model: "sol", usage: { output: 60_000 } });
    expect(() => assertWithinBudget(db)).toThrow(ModelBudgetExceededError);
    saveBudgetSettings(db, { daily_usd: 5 });
    expect(() => assertWithinBudget(db)).not.toThrow();
    expect(readBudgetSettings(db).daily_usd).toBe(5);
  });

  test("昨天的花费不算今天的", async () => {
    const db = await database();
    saveBudgetSettings(db, { daily_usd: 1 });
    recordModelUsage(db, { source: "xuanwu-chat", provider: "openai", model: "sol", usage: { output: 100_000 } }, new Date(Date.now() - 86_400_000));
    expect(() => assertWithinBudget(db)).not.toThrow();
  });

  test("包装后的运行时：超预算时不发请求，正常时调用结束后记账", async () => {
    const db = await database();
    saveBudgetSettings(db, { daily_usd: 1, prices: { "openai/luna": cheap } });
    let sent = 0;
    const runtime = {
      streamSimple: () => {
        sent += 1;
        return { result: async () => ({ provider: "openai", model: "luna", usage: { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } }) };
      }
    };
    installModelBudget(runtime as never, db, "brain:inbox_triage");
    await (runtime.streamSimple as () => { result: () => Promise<unknown> })().result();
    await Bun.sleep(5);
    const report = modelUsageReport(db, 1);
    expect(report.rows).toEqual([expect.objectContaining({ source: "brain:inbox_triage", model: "openai/luna", calls: 1, cost_usd: 0.1 })]);
    recordModelUsage(db, { source: "xuanwu-chat", provider: "openai", model: "sol", usage: { output: 50_000 } });
    expect(() => (runtime.streamSimple as () => unknown)()).toThrow(ModelBudgetExceededError);
    expect(sent).toBe(1);
  });

  test("虚拟模型路由后只按真实模型记一次账", async () => {
    const db = await database();
    saveBudgetSettings(db, { daily_usd: 1, prices: { "openai/luna": cheap } });
    const runtime: { streamSimple: (model: Record<string, string>) => { result: () => Promise<unknown> } } = {
      // 和 SDK 一样：虚拟模型路由到真实模型后，对实例重新调一次 streamSimple。
      streamSimple(model) {
        if (model.api === "pi-virtual") return runtime.streamSimple({ provider: "openai", id: "luna", api: "openai-responses" });
        return { result: async () => ({ provider: "openai", model: "luna", usage: { input: 1_000_000 } }) };
      }
    };
    installModelBudget(runtime as never, db, "xuanwu-chat");
    await runtime.streamSimple({ provider: "router", id: "auto", api: "pi-virtual" }).result();
    await Bun.sleep(5);
    expect(modelUsageReport(db, 1).rows).toEqual([expect.objectContaining({ model: "openai/luna", calls: 1, cost_usd: 0.1 })]);
  });

  test("订阅登录的 provider 不受闸门拦，只记 token 不记钱", async () => {
    const db = await database();
    saveBudgetSettings(db, { daily_usd: 1 });
    recordModelUsage(db, { source: "xuanwu-chat", provider: "openai", model: "sol", usage: { output: 100_000 } });
    const runtime = { streamSimple: (_model: unknown) => ({ result: async () => ({ provider: "openai-codex", model: "gpt", usage: { input: 5_000_000, output: 100_000 } }) }) };
    installModelBudget(runtime as never, db, "xuanwu-chat", { subscriptionProviders: ["openai-codex"] });
    await runtime.streamSimple({ provider: "openai-codex", id: "gpt" }).result();
    await Bun.sleep(5);
    const row = modelUsageReport(db, 1).rows.find((r) => r.model === "openai-codex/gpt");
    expect(row).toMatchObject({ calls: 1, cost_usd: 0 });
    expect(() => runtime.streamSimple({ provider: "openai", id: "sol" })).toThrow(ModelBudgetExceededError);
  });

  test("设置校验", async () => {
    const db = await database();
    expect(() => saveBudgetSettings(db, { daily_usd: 0 })).toThrow(ModelBudgetValidationError);
    expect(() => saveBudgetSettings(db, { prices: { luna: cheap } })).toThrow(ModelBudgetValidationError);
    expect(readBudgetSettings(db).daily_usd).toBe(3.5);
  });
});
