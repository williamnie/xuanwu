import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { saveJevSkillSettings } from "../../http/settings/jevSkillSettingsApi.ts";
import type { McpTransportInvokeRequest, McpTransportInvokeResult } from "../mcp/mcpTransport.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { buildTriageJob } from "./inboxScheduler.ts";
import { buildTriageContext } from "./triageContext.ts";
import {
  createJevChatClassifier, DEFAULT_PREFILTER_THRESHOLD, JEV_CHAT_TOOL_NAME, parseInboxPrefilterConfig, parseJevChatOutput,
  prefilterInput, PREFILTER_SKIP_REASON, runTriagePrefilter, type InboxPrefilterClassifier, type InboxPrefilterInput,
  type InboxPrefilterVerdict
} from "./triagePrefilter.ts";
import { runInboxTriage, type TriageModel, type TriageModelRequest } from "./triageRunner.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

// 全部为构造数据，不含任何真实会话、联系人或私人导出。
const trackDatabase = useDatabaseCleanup();
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
const NOW = new Date(BASE + 3600_000);
const clock = () => NOW;
const originalBackend = process.env.XUANWU_SECRET_BACKEND;
afterEach(() => {
  if (originalBackend === undefined) delete process.env.XUANWU_SECRET_BACKEND; else process.env.XUANWU_SECRET_BACKEND = originalBackend;
});

function line(id: string, sec: number, sender: string, text: string, isSelf = false): SourceEventLine {
  return {
    type: "event", id, occurred_at: new Date(BASE + sec * 1000).toISOString(), chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: isSelf, text,
    truncated: false, reply_target: { chat: "chat-a", open_id: "chat-a-route" }, hints: {}, url: `https://im.example.test/msg/${id}`
  };
}

function seed(db: RunnerDatabase) {
  const ids: Record<string, number> = {};
  let chatId = 0;
  for (const event of [
    line("m1", 0, "u-alice", "哈哈早上好"),
    line("m2", 10, SELF, "早", true),
    line("m3", 20, "u-alice", "周末愉快 🎉")
  ]) {
    const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: NOW });
    if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
    ids[event.id] = result.eventId;
    chatId = result.inboxChatId;
  }
  return { ids, chatId };
}

function fakeModel(): TriageModel & { calls: TriageModelRequest[] } {
  const calls: TriageModelRequest[] = [];
  const model = (async (request: TriageModelRequest) => {
    calls.push(request);
    const refs = [...request.userPrompt.matchAll(/\[(e\d+)\]/g)].map((match) => match[1]!);
    return { output: { summary: "寒暄", decisions: [{ event_refs: [...new Set(refs)], conclusion: "ignore", reason: "寒暄", risk: "low", confidence: 0.9 }] }, model: "fake/triage" };
  }) as TriageModel & { calls: TriageModelRequest[] };
  model.calls = calls;
  return model;
}

function fakeClassifier(verdict: InboxPrefilterVerdict | Error | ((input: InboxPrefilterInput, signal: AbortSignal) => Promise<InboxPrefilterVerdict>)) {
  const calls: InboxPrefilterInput[] = [];
  const classifier: InboxPrefilterClassifier & { calls: InboxPrefilterInput[] } = Object.assign(async (input: InboxPrefilterInput, signal: AbortSignal) => {
    calls.push(input);
    if (verdict instanceof Error) throw verdict;
    return typeof verdict === "function" ? verdict(input, signal) : verdict;
  }, { calls });
  return classifier;
}

const chitchat = (p: number): InboxPrefilterVerdict => ({
  status: "observed", model: "jev-test", kind: p >= 0.5 ? "chitchat" : "request",
  probabilities: { chitchat: p, notification: 0, request: 1 - p, other: 0 }
});

async function withDb(run: (db: RunnerDatabase, root: string) => void | Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-triage-prefilter-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try { await run(db, root); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}

async function triage(db: RunnerDatabase, chatId: number, model: TriageModel, prefilter?: Parameters<typeof runInboxTriage>[3]["prefilter"]) {
  const job = buildTriageJob(db, getInboxChat(db, chatId)!, NOW);
  const result = await runInboxTriage(db, job, new AbortController().signal, { model, now: clock, rules: { compiled: "", hash: "" }, prefilter });
  return { job, result, run: getInboxTriageRun(db, result.runId!)! };
}

function eventStatus(db: RunnerDatabase, id: number): string {
  return db.sqlite.query<{ inbox_status: string }, [number]>("select inbox_status from external_events where id=?").get(id)!.inbox_status;
}

describe("TD-1 第 9 节 Jev 预分类", () => {
  test("off（默认）：不调用分类器，照常分拣，prefilter_json 保持空", async () => {
    await withDb(async (db) => {
      const { chatId } = seed(db);
      const model = fakeModel();
      const classifier = fakeClassifier(chitchat(0.99));
      const { result, run } = await triage(db, chatId, model, { mode: "off", classifier });
      expect(result.status).toBe("applied");
      expect(classifier.calls).toHaveLength(0);
      expect(model.calls).toHaveLength(1);
      expect(run.prefilter_json).toBe("{}");
      expect(run.status).toBe("applied");
    });
  });

  test("shadow：只标注，即使高概率闲聊也照常调用分拣模型", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seed(db);
      const model = fakeModel();
      const classifier = fakeClassifier(chitchat(0.99));
      const { run } = await triage(db, chatId, model, { mode: "shadow", classifier });
      expect(classifier.calls).toHaveLength(1);
      expect(model.calls).toHaveLength(1);
      expect(run.status).toBe("applied");
      const prefilter = JSON.parse(run.prefilter_json);
      expect(prefilter).toMatchObject({ mode: "shadow", status: "observed", skip: false, kind: "chitchat", chitchat: 0.99, model: "jev-test", message_count: 2 });
      expect(prefilter.input_sha256).toMatch(/^[0-9a-f]{64}$/);
      // prefilter_json 不含消息原文
      expect(run.prefilter_json).not.toContain("早上好");
      expect(eventStatus(db, ids.m1!)).toBe("covered");
    });
  });

  test("skip：闲聊概率达到阈值时整段写 ignore（prefilter_chitchat），不调用分拣模型，run 记 skipped", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seed(db);
      const model = fakeModel();
      const classifier = fakeClassifier(chitchat(0.95));
      const { result, run } = await triage(db, chatId, model, { mode: "skip", threshold: 0.9, classifier });
      expect(result.status).toBe("applied");
      expect(model.calls).toHaveLength(0);
      expect(run.status).toBe("skipped");
      expect(run.model).toBe("");
      expect(JSON.parse(run.prefilter_json)).toMatchObject({ mode: "skip", status: "observed", skip: true, chitchat: 0.95 });
      const decisions = listInboxDecisions(db, chatId);
      expect(decisions).toHaveLength(1);
      expect(decisions[0]).toMatchObject({ conclusion: "ignore", reason: PREFILTER_SKIP_REASON, proposal_id: "" });
      expect([...decisions[0]!.event_ids].sort()).toEqual([ids.m1!, ids.m3!].sort());
      expect(eventStatus(db, ids.m1!)).toBe("covered");
      expect(eventStatus(db, ids.m3!)).toBe("covered");
      expect(eventStatus(db, ids.m2!)).toBe("context");
      expect(getInboxChat(db, chatId)!.cursor_event_id).toBeGreaterThanOrEqual(ids.m3!);
    });
  });

  test("skip：低于阈值、或判为通知 / 请求时不跳过", async () => {
    await withDb(async (db) => {
      const { chatId } = seed(db);
      const model = fakeModel();
      const { run } = await triage(db, chatId, model, { mode: "skip", threshold: 0.9, classifier: fakeClassifier(chitchat(0.85)) });
      expect(model.calls).toHaveLength(1);
      expect(run.status).toBe("applied");
      expect(JSON.parse(run.prefilter_json)).toMatchObject({ skip: false, status: "observed", chitchat: 0.85 });
    });
    await withDb(async (db) => {
      const { chatId } = seed(db);
      const model = fakeModel();
      const notice: InboxPrefilterVerdict = { status: "observed", model: "jev-test", kind: "notification",
        probabilities: { chitchat: 0.2, notification: 0.8, request: 0, other: 0 } };
      const { run } = await triage(db, chatId, model, { mode: "skip", threshold: 0.5, classifier: fakeClassifier(notice) });
      expect(model.calls).toHaveLength(1);
      expect(JSON.parse(run.prefilter_json)).toMatchObject({ skip: false, kind: "notification" });
    });
  });

  test("出错一律放行：抛错、不可用、响应非法都照常分拣", async () => {
    const cases: { classifier: InboxPrefilterClassifier; status: string; reason: string }[] = [
      { classifier: fakeClassifier(new Error("network down")), status: "error", reason: "classifier_error" },
      { classifier: fakeClassifier({ status: "unavailable", reason: "credential_missing" }), status: "unavailable", reason: "credential_missing" },
      { classifier: fakeClassifier({ status: "unavailable", reason: "Bad Reason With Spaces" }), status: "unavailable", reason: "unavailable" },
      { classifier: fakeClassifier({ status: "observed", model: "jev-test", kind: "chitchat", probabilities: {} }), status: "unavailable", reason: "invalid_response" },
      { classifier: fakeClassifier({ status: "observed", model: "jev-test", kind: "smalltalk" as never, probabilities: { chitchat: 1 } }), status: "unavailable", reason: "invalid_response" }
    ];
    for (const item of cases) {
      await withDb(async (db) => {
        const { chatId } = seed(db);
        const model = fakeModel();
        const { result, run } = await triage(db, chatId, model, { mode: "skip", classifier: item.classifier });
        expect(result.status).toBe("applied");
        expect(model.calls).toHaveLength(1);
        expect(run.status).toBe("applied");
        expect(JSON.parse(run.prefilter_json)).toMatchObject({ mode: "skip", status: item.status, skip: false, reason: item.reason });
      });
    }
  });

  test("没有注入分类器时 shadow / skip 退化为不调用、照常分拣", async () => {
    await withDb(async (db) => {
      const { chatId } = seed(db);
      const model = fakeModel();
      const { run } = await triage(db, chatId, model, { mode: "skip" });
      expect(model.calls).toHaveLength(1);
      expect(JSON.parse(run.prefilter_json)).toMatchObject({ mode: "skip", status: "off", skip: false, reason: "no_classifier" });
    });
  });

  test("中断：预分类期间被取消时 run 记 failed 并向上抛出", async () => {
    await withDb(async (db) => {
      const { chatId } = seed(db);
      const controller = new AbortController();
      const classifier = fakeClassifier(async (_input, signal) => {
        controller.abort(new Error("shutdown"));
        signal.throwIfAborted();
        return chitchat(0.99);
      });
      const job = buildTriageJob(db, getInboxChat(db, chatId)!, NOW);
      const model = fakeModel();
      await expect(runInboxTriage(db, job, controller.signal, { model, now: clock, rules: { compiled: "", hash: "" }, prefilter: { mode: "skip", classifier } }))
        .rejects.toThrow("shutdown");
      expect(model.calls).toHaveLength(0);
      const run = db.sqlite.query<{ status: string; error: string }, []>("select status, error from inbox_triage_runs").get()!;
      expect(run.status).toBe("failed");
      expect(run.error).toContain("interrupted");
    });
  });

  test("Jev 输入只含段内他人消息，脱敏且在上限内", async () => {
    await withDb(async (db) => {
      seed(db);
      ingestInboxEvent(db, line("m4", 30, "u-alice", `${"长".repeat(13000)} api_key=sk-${"a".repeat(40)}`), { source: SOURCE, selfIds: [SELF], now: NOW });
      const chat = getInboxChat(db, 1)!;
      const job = buildTriageJob(db, chat, NOW);
      const context = buildTriageContext(db, job, { rules: "", now: NOW });
      const input = prefilterInput(chat, context.segment);
      expect(input.body).not.toContain("早\n");
      expect(input.body.length).toBeLessThanOrEqual(12000);
      expect(input.latest_message!.length).toBeLessThanOrEqual(4000);
      expect(input.title).toBe("demo-im direct chat segment");
      expect(JSON.stringify(input)).not.toContain(`sk-${"a".repeat(40)}`);
      const short = prefilterInput(chat, context.segment.filter((item) => item.event_id !== context.segment.at(-1)!.event_id));
      expect(short.body.split("\n")).toEqual(["哈哈早上好", "周末愉快 🎉"]);

      const empty = await runTriagePrefilter(chat, context.segment.filter((item) => !item.to_triage), { mode: "skip", classifier: fakeClassifier(chitchat(1)) }, new AbortController().signal);
      expect(empty).toMatchObject({ status: "off", skip: false, reason: "empty_segment" });
    });
  });

  test("配置解析：非法值回落到 off / 默认阈值", () => {
    expect(parseInboxPrefilterConfig(undefined)).toEqual({ mode: "off", threshold: DEFAULT_PREFILTER_THRESHOLD });
    expect(parseInboxPrefilterConfig({ mode: "skip", threshold: 0.75 })).toEqual({ mode: "skip", threshold: 0.75 });
    expect(parseInboxPrefilterConfig({ mode: "auto", threshold: 2 })).toEqual({ mode: "off", threshold: DEFAULT_PREFILTER_THRESHOLD });
    expect(parseInboxPrefilterConfig({ mode: "shadow", threshold: 0.1 })).toEqual({ mode: "shadow", threshold: DEFAULT_PREFILTER_THRESHOLD });
  });

  test("jev_classify_chat 输出校验", () => {
    const valid = { status: "observed", reason: "observed", model: "jev-1.13.0",
      chat_kind: { choice: "chitchat", confidence: 0.97, probabilities: { chitchat: 0.97, notification: 0.01, request: 0.01, other: 0.01 } } };
    expect(parseJevChatOutput(valid)).toEqual({ status: "observed", model: "jev-1.13.0", kind: "chitchat",
      probabilities: { chitchat: 0.97, notification: 0.01, request: 0.01, other: 0.01 } });
    expect(parseJevChatOutput({ ...valid, model: "gpt-4" }, "jev-latest")).toMatchObject({ status: "unavailable", reason: "invalid_response" });
    expect(parseJevChatOutput({ ...valid, chat_kind: { ...valid.chat_kind, choice: "spam" } })).toMatchObject({ status: "unavailable" });
    expect(parseJevChatOutput({ ...valid, chat_kind: { choice: "chitchat", probabilities: { chitchat: 2 } } })).toMatchObject({ status: "unavailable" });
    expect(parseJevChatOutput({ status: "unavailable", reason: "http_401" })).toMatchObject({ status: "unavailable", reason: "http_401" });
  });

  test("运行时分类器复用 Jev 配置与凭据：未启用时不调用服务；启用后调用宿主专用工具，凭据只进环境变量", async () => {
    process.env.XUANWU_SECRET_BACKEND = "file";
    await withDb(async (db) => {
      const calls: McpTransportInvokeRequest[] = [];
      const transport = async (request: McpTransportInvokeRequest): Promise<McpTransportInvokeResult> => {
        calls.push(request);
        return { status: "succeeded", durationMs: 1, output: { status: "observed", reason: "observed", model: "jev-1.13.0",
          chat_kind: { choice: "chitchat", confidence: 0.96, probabilities: { chitchat: 0.96, notification: 0.02, request: 0.01, other: 0.01 } } } };
      };
      const classifier = createJevChatClassifier(db, { transport });
      const input = { title: "demo-im direct chat segment", body: "哈哈早上好", latest_message: "哈哈早上好" };
      expect(await classifier(input, new AbortController().signal)).toMatchObject({ status: "unavailable", reason: "disabled" });
      expect(calls).toHaveLength(0);

      const credential = "synthetic-jev-credential-for-inbox-tests";
      await saveJevSkillSettings(db, { enabled: true, mode: "shadow", scopes: [], api_key: credential });
      const verdict = await classifier(input, new AbortController().signal);
      expect(verdict).toEqual({ status: "observed", model: "jev-1.13.0", kind: "chitchat",
        probabilities: { chitchat: 0.96, notification: 0.02, request: 0.01, other: 0.01 } });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.capability.name).toBe(JEV_CHAT_TOOL_NAME);
      expect(calls[0]!.server.tools.map((tool) => tool.name)).toEqual([JEV_CHAT_TOOL_NAME]);
      expect((calls[0]!.server.transport as { env?: Record<string, string> }).env!.TYPESAFE_API_KEY).toBe(credential);
      expect(JSON.stringify(calls[0]!.input)).not.toContain(credential);
      const audit = db.sqlite.query<{ payload_json: string }, []>(
        "select payload_json from pi_action_events where event_type='optional_skill.called' order by id desc limit 1"
      ).get()!;
      expect(JSON.parse(audit.payload_json)).toMatchObject({ source: "inbox_prefilter", status: "observed" });
      expect(audit.payload_json).not.toContain("早上好");

      const failing = createJevChatClassifier(db, { transport: async () => ({ status: "timeout", durationMs: 1, output: {} }) as McpTransportInvokeResult });
      expect(await failing(input, new AbortController().signal)).toMatchObject({ status: "unavailable", reason: "timeout" });
    });
  });
});
