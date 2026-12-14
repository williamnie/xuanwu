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
// @ts-expect-error Plain-JS optional skill package has no TypeScript declaration.
import { classifyPace, handleRpc } from "../../../../skills/jev-assist/scripts/server.mjs";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { createInboxScheduler, type InboxTriageJob } from "./inboxScheduler.ts";
import {
  createInboxPacer, createJevPaceClassifier, decidePace, JEV_PACE_TOOL_NAME, PACE_SETTLE_SEC, paceInput, parseJevPaceOutput,
  type PaceClassifier, type PaceVerdict
} from "./triagePacing.ts";
import { createInboxTriageHandler, type TriageModel } from "./triageRunner.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

// 全部为构造数据，不含任何真实会话、联系人或私人导出。
const trackDatabase = useDatabaseCleanup();
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
const originalBackend = process.env.XUANWU_SECRET_BACKEND;
afterEach(() => {
  if (originalBackend === undefined) delete process.env.XUANWU_SECRET_BACKEND; else process.env.XUANWU_SECRET_BACKEND = originalBackend;
});

function clock(start = 0) {
  let sec = start;
  return { now: () => new Date(BASE + sec * 1000), set: (value: number) => { sec = value; } };
}
const iso = (sec: number) => new Date(BASE + sec * 1000).toISOString();

function line(id: string, sec: number, sender: string, text: string, isSelf = false): SourceEventLine {
  return {
    type: "event", id, occurred_at: iso(sec), chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: isSelf, text,
    truncated: false, reply_target: { chat: "chat-a", open_id: "chat-a-route" }, hints: {}, url: null
  };
}

function ingest(db: RunnerDatabase, event: SourceEventLine, nowSec: number) {
  const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: new Date(BASE + nowSec * 1000), quietSec: 90, maxWaitSec: 240 });
  if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
  return result;
}

async function withDb(run: (db: RunnerDatabase) => void | Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-triage-pacing-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}

function observed(kind: "chitchat" | "notification" | "request" | "other", completeness: "complete" | "more_coming" | "unclear", p = 0.95, urgentP = 0.02): PaceVerdict {
  return { status: "observed", model: "jev-1.14.0", kind, kindP: p, completeness, completeP: completeness === "complete" ? p : 1 - p, urgentP };
}

function fakeClassifier(...verdicts: PaceVerdict[]): PaceClassifier & { inputs: string[] } {
  const inputs: string[] = [];
  const classifier = (async (input) => {
    inputs.push(input.body);
    return verdicts[Math.min(inputs.length - 1, verdicts.length - 1)]!;
  }) as PaceClassifier & { inputs: string[] };
  classifier.inputs = inputs;
  return classifier;
}

describe("分拣节奏：Jev 判断要不要等", () => {
  test("说完了的请求 / 通知提前；紧急马上；闲聊在你没说话时跳过大模型；其余照旧等", () => {
    expect(decidePace(observed("request", "complete"), false)).toMatchObject({ settleSec: PACE_SETTLE_SEC, skip: false, reason: "complete" });
    expect(decidePace(observed("notification", "complete"), false)).toMatchObject({ settleSec: PACE_SETTLE_SEC, reason: "complete" });
    expect(decidePace(observed("request", "more_coming", 0.9, 0.95), false)).toMatchObject({ settleSec: 0, reason: "urgent" });
    expect(decidePace(observed("chitchat", "complete"), false)).toMatchObject({ settleSec: PACE_SETTLE_SEC, skip: true, reason: "chitchat" });
    expect(decidePace(observed("chitchat", "complete"), true)).toMatchObject({ skip: false, reason: "chitchat" });
    // 闲聊不靠"紧急"插队；没把握的闲聊不跳过
    expect(decidePace(observed("chitchat", "complete", 0.95, 0.95), false).reason).toBe("chitchat");
    expect(decidePace(observed("chitchat", "complete", 0.85), false)).toMatchObject({ skip: false, reason: "wait" });
    for (const verdict of [observed("request", "more_coming"), observed("request", "unclear"), observed("other", "complete"), observed("request", "complete", 0.7)]) {
      const decision = decidePace(verdict, false);
      expect([decision.settleSec, decision.skip, decision.reason]).toEqual([undefined, false, "wait"]);
    }
    expect(decidePace({ status: "unavailable", reason: "timeout" }, false)).toEqual({ skip: false, reason: "unavailable", unavailable: "timeout", model: undefined });
  });

  test("jev_pace_chat 输出校验", () => {
    const valid = { status: "observed", reason: "observed", model: "jev-1.14.0",
      chat_kind: { choice: "request", confidence: 0.9, probabilities: { chitchat: 0.02, notification: 0.05, request: 0.9, other: 0.03 } },
      completeness: { choice: "complete", confidence: 0.88, probabilities: { complete: 0.88, more_coming: 0.1, unclear: 0.02 } },
      urgency: { choice: "normal", confidence: 0.97, probabilities: { urgent: 0.03, normal: 0.97 } } };
    expect(parseJevPaceOutput(valid)).toEqual({ status: "observed", model: "jev-1.14.0", kind: "request", kindP: 0.9,
      completeness: "complete", completeP: 0.88, urgentP: 0.03 });
    expect(parseJevPaceOutput({ ...valid, completeness: undefined })).toMatchObject({ status: "unavailable", reason: "invalid_response" });
    expect(parseJevPaceOutput({ ...valid, urgency: { choice: "panic", probabilities: { urgent: 1, normal: 0 } } })).toMatchObject({ status: "unavailable" });
    expect(parseJevPaceOutput({ ...valid, model: "gpt-6" })).toMatchObject({ status: "unavailable" });
    expect(parseJevPaceOutput({ status: "unavailable", reason: "http_401" })).toMatchObject({ status: "unavailable", reason: "http_401" });
  });

  test("Jev 输入只含段内他人消息，按顺序，不含本人消息", async () => {
    await withDb(async (db) => {
      const time = clock();
      ingest(db, line("m1", 0, "u-alice", "海哥我刚推送过去三个模版页"), 0);
      ingest(db, line("m2", 3, SELF, "好的我看下", true), 3);
      ingest(db, line("m3", 5, "u-alice", "麻烦有时间上下dev 分支 make-templates"), 5);
      time.set(6);
      const classifier = fakeClassifier(observed("request", "more_coming"));
      const pacer = createInboxPacer(db, { classifier, now: time.now });
      expect(pacer.tick()).toBe(1);
      await pacer.idle();
      expect(classifier.inputs).toEqual(["海哥我刚推送过去三个模版页\n麻烦有时间上下dev 分支 make-templates"]);
      expect(paceInput({ source: "s", chat_type: "group" }, ["a  b", "", "c"])).toEqual({ title: "s group chat, pending messages in order", body: "a b\nc", latest_message: "c" });
    });
  });

  test("说完了的部署请求：10 秒后分拣，不等 90 秒；同一段只问一次 Jev", async () => {
    await withDb(async (db) => {
      const time = clock();
      const jobs: InboxTriageJob[] = [];
      const scheduler = createInboxScheduler(db, { quietSec: 90, maxWaitSec: 240, now: time.now, triage: async (job) => {
        jobs.push(job);
        for (const id of job.pendingEventIds) db.sqlite.run("update external_events set inbox_status='covered' where id=?", [id]);
        return { status: "applied" };
      } });
      const classifier = fakeClassifier(observed("request", "complete"));
      const pacer = createInboxPacer(db, { classifier, now: time.now });
      const a = ingest(db, line("m1", 0, "u-alice", "海哥我刚推送过去三个模版页 麻烦有时间上下dev 分支 make-templates"), 0);
      expect(getInboxChat(db, a.inboxChatId)!.due_at).toBe(iso(90));

      time.set(1);
      pacer.tick();
      await pacer.idle();
      expect(getInboxChat(db, a.inboxChatId)!.due_at).toBe(iso(PACE_SETTLE_SEC));
      expect(pacer.tick()).toBe(0);
      expect(classifier.inputs).toHaveLength(1);
      expect(pacer.decisionFor(a.inboxChatId, a.eventId)).toMatchObject({ reason: "complete", settleSec: PACE_SETTLE_SEC });

      time.set(9);
      expect(scheduler.tick()).toBe(0);
      time.set(10);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(jobs[0]!.pendingEventIds).toEqual([a.eventId]);
    });
  });

  test("紧急：马上分拣（不早于现在）", async () => {
    await withDb(async (db) => {
      const time = clock();
      const a = ingest(db, line("m1", 0, "u-alice", "线上挂了 用户都登录不了 救命"), 0);
      time.set(2);
      const pacer = createInboxPacer(db, { classifier: fakeClassifier(observed("request", "unclear", 0.9, 0.97)), now: time.now });
      pacer.tick();
      await pacer.idle();
      expect(getInboxChat(db, a.inboxChatId)!.due_at).toBe(iso(2));
    });
  });

  test("Jev 判断期间又来了消息、或者你回了话：不提前，新的一段再看一次", async () => {
    await withDb(async (db) => {
      const time = clock();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const inputs: string[] = [];
      const classifier: PaceClassifier = async (input) => { inputs.push(input.body); if (inputs.length === 1) await gate; return observed("request", "complete"); };
      const pacer = createInboxPacer(db, { classifier, now: time.now });
      const a = ingest(db, line("m1", 0, "u-alice", "帮我上下dev"), 0);
      time.set(1);
      pacer.tick();
      const b = ingest(db, line("m2", 2, "u-alice", "[图片消息]"), 2);
      release();
      await pacer.idle();
      expect(getInboxChat(db, a.inboxChatId)!.due_at).toBe(iso(92));

      time.set(3);
      expect(pacer.tick()).toBe(1);
      await pacer.idle();
      expect(inputs).toEqual(["帮我上下dev", "帮我上下dev\n[图片消息]"]);
      expect(getInboxChat(db, a.inboxChatId)!.due_at).toBe(iso(12));
      expect(pacer.decisionFor(a.inboxChatId, b.eventId)?.reason).toBe("complete");

      // 你回了话：会话变了，照旧按静默窗等，也不再为同一段重复问 Jev
      ingest(db, line("m3", 5, SELF, "收到", true), 5);
      time.set(6);
      expect(pacer.tick()).toBe(0);
      expect(getInboxChat(db, a.inboxChatId)!.due_at).toBe(iso(95));
    });
  });

  test("Jev 不可用、出错、还有下文：照旧等静默窗；失败退避中的会话不碰", async () => {
    await withDb(async (db) => {
      const time = clock();
      const a = ingest(db, line("m1", 0, "u-alice", "海哥"), 0);
      time.set(1);
      for (const classifier of [
        fakeClassifier({ status: "unavailable", reason: "timeout" }),
        fakeClassifier(observed("request", "more_coming")),
        (async () => { throw new Error("boom"); }) as PaceClassifier
      ]) {
        const pacer = createInboxPacer(db, { classifier, now: time.now, onError: () => {} });
        pacer.tick();
        await pacer.idle();
        expect(getInboxChat(db, a.inboxChatId)!.due_at).toBe(iso(90));
      }
      db.sqlite.run("update inbox_chats set attempts=1 where id=?", [a.inboxChatId]);
      const classifier = fakeClassifier(observed("request", "complete"));
      expect(createInboxPacer(db, { classifier, now: time.now }).tick()).toBe(0);
      expect(createInboxPacer(db, { classifier, now: time.now, enabled: () => false }).tick()).toBe(0);
    });
  });

  test("说完了的闲聊：分拣不调大模型，整段 ignore，记为 pace 触发并留下判断", async () => {
    await withDb(async (db) => {
      const time = clock();
      const calls: unknown[] = [];
      const model: TriageModel = async (request) => { calls.push(request); throw new Error("must not be called"); };
      const pacer = createInboxPacer(db, { classifier: fakeClassifier(observed("chitchat", "complete", 0.97)), now: time.now });
      const scheduler = createInboxScheduler(db, { quietSec: 90, maxWaitSec: 240, now: time.now,
        triage: createInboxTriageHandler(db, { model, now: time.now, rules: { compiled: "", hash: "" },
          pace: (chatId, lastPendingId) => pacer.decisionFor(chatId, lastPendingId) }) });
      const a = ingest(db, line("m1", 0, "u-alice", "好滴 谢谢海哥[兔飞猛进]"), 0);
      time.set(1);
      pacer.tick();
      await pacer.idle();
      time.set(10);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(calls).toHaveLength(0);
      expect(listInboxDecisions(db, a.inboxChatId).map((decision) => decision.conclusion)).toEqual(["ignore"]);
      const run = db.sqlite.query<{ id: number }, []>("select id from inbox_triage_runs order by id desc limit 1").get()!;
      const record = getInboxTriageRun(db, run.id)!;
      expect(record.trigger).toBe("pace");
      expect(JSON.parse(record.prefilter_json)).toMatchObject({ skip: true, reason: "pace_chitchat", pace: { reason: "chitchat", model: "jev-1.14.0" } });
      expect(record.prefilter_json).not.toContain("谢谢");
    });
  });

  test("你半小时内说过话：闲聊照常交给大模型（\"好的\"可能是在答你）", async () => {
    await withDb(async (db) => {
      const time = clock();
      const calls: unknown[] = [];
      const model: TriageModel = async (request) => {
        calls.push(request);
        return { output: { decisions: [{ event_refs: [`e${a.eventId}`], conclusion: "ignore", reason: "ack", risk: "low", confidence: 0.9 }] }, model: "fake/triage" };
      };
      ingest(db, line("m0", 0, SELF, "今晚上线可以不", true), 0);
      const a = ingest(db, line("m1", 5, "u-alice", "好滴"), 5);
      const pacer = createInboxPacer(db, { classifier: fakeClassifier(observed("chitchat", "complete", 0.97)), now: time.now });
      const scheduler = createInboxScheduler(db, { quietSec: 90, maxWaitSec: 240, now: time.now,
        triage: createInboxTriageHandler(db, { model, now: time.now, rules: { compiled: "", hash: "" },
          pace: (chatId, lastPendingId) => pacer.decisionFor(chatId, lastPendingId) }) });
      time.set(6);
      pacer.tick();
      await pacer.idle();
      time.set(15);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      // 照常调了大模型（假输出不合 schema 时会重试一次，次数不重要）
      expect(calls.length).toBeGreaterThan(0);
    });
  });

  test("运行时分类器调 jev_pace_chat，凭据只进环境变量，审计不含原文", async () => {
    process.env.XUANWU_SECRET_BACKEND = "file";
    await withDb(async (db) => {
      const calls: McpTransportInvokeRequest[] = [];
      const transport = async (request: McpTransportInvokeRequest): Promise<McpTransportInvokeResult> => {
        calls.push(request);
        return { status: "succeeded", durationMs: 1, output: { status: "observed", reason: "observed", model: "jev-1.14.0",
          chat_kind: { choice: "request", confidence: 0.9, probabilities: { chitchat: 0.02, notification: 0.05, request: 0.9, other: 0.03 } },
          completeness: { choice: "complete", confidence: 0.9, probabilities: { complete: 0.9, more_coming: 0.08, unclear: 0.02 } },
          urgency: { choice: "normal", confidence: 0.97, probabilities: { urgent: 0.03, normal: 0.97 } } } };
      };
      const classifier = createJevPaceClassifier(db, { transport });
      const input = { title: "demo-im direct chat", body: "麻烦上下dev", latest_message: "麻烦上下dev" };
      expect(await classifier(input, new AbortController().signal)).toMatchObject({ status: "unavailable", reason: "disabled" });
      expect(calls).toHaveLength(0);
      const credential = "synthetic-jev-credential-for-pacing-tests";
      await saveJevSkillSettings(db, { enabled: true, mode: "shadow", scopes: [], api_key: credential });
      expect(await classifier(input, new AbortController().signal)).toMatchObject({ status: "observed", kind: "request", completeness: "complete" });
      expect(calls[0]!.capability.name).toBe(JEV_PACE_TOOL_NAME);
      expect((calls[0]!.server.transport as { env?: Record<string, string> }).env!.TYPESAFE_API_KEY).toBe(credential);
      expect(JSON.stringify(calls[0]!.input)).not.toContain(credential);
      const audit = db.sqlite.query<{ payload_json: string }, []>(
        "select payload_json from pi_action_events where event_type='optional_skill.called' order by id desc limit 1"
      ).get()!;
      expect(JSON.parse(audit.payload_json)).toMatchObject({ source: "inbox_pace", status: "observed" });
      expect(audit.payload_json).not.toContain("上下dev");
    });
  });

  test("Jev 脚本：jev_pace_chat 一次问三题，返回完整分布", async () => {
    let sent: { questions: Record<string, unknown> } | undefined;
    const answer = (choice: string, keys: string[]) => ({ type: "choice", choice, confidence: 0.9,
      probabilities: Object.fromEntries(keys.map((key) => [key, key === choice ? 0.9 : 0.1 / (keys.length - 1)])) });
    const fetch = async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return Response.json({ model: "jev-1.14.0", answers: {
        chat_kind: answer("request", ["chitchat", "notification", "request", "other"]),
        completeness: answer("complete", ["complete", "more_coming", "unclear"]),
        urgency: answer("normal", ["urgent", "normal"])
      } });
    };
    const result = await classifyPace({ title: "t", body: "麻烦上下dev" }, { key: "k-test", model: "jev-latest", fetch });
    expect(Object.keys(sent!.questions).sort()).toEqual(["chat_kind", "completeness", "urgency"]);
    expect(parseJevPaceOutput(result)).toMatchObject({ status: "observed", kind: "request", completeness: "complete", completeP: 0.9 });
    const listed = await handleRpc({ id: 1, method: "tools/list" }, {});
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toContain(JEV_PACE_TOOL_NAME);
  });
});
