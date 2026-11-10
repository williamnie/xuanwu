import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceEventLine } from "../sourceEvent.ts";
import type { TriageModel, TriageModelRequest } from "../triageRunner.ts";
import type { SegmentLabel } from "./labelSheet.ts";
import { scoreReplay } from "./replayMetrics.ts";
import { createFakeTriageModel, runReplay, type ReplayRunOptions } from "./replayRun.ts";

// 全部为构造数据，不含任何真实会话、联系人或私人导出。
const BASE = Date.parse("2026-10-30T09:00:00.000Z");
const SELF = "u-self";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function stateDir(): string {
  const root = mkdtempSync(join(tmpdir(), "xuanwu-inbox-replay-"));
  roots.push(root);
  return join(root, "state");
}

function line(id: string, sec: number, chat: string, sender: string, text: string, type: "direct" | "group" = "direct"): SourceEventLine {
  const isSelf = sender === SELF;
  return {
    type: "event", id, occurred_at: new Date(BASE + sec * 1000).toISOString(), chat: { key: chat, type, label: `${chat}-label` },
    thread_key: "", sender: { key: sender, name: isSelf ? "me" : `${sender}-name` }, is_self: isSelf, text, truncated: false,
    reply_target: type === "direct" ? { conversation_id: chat, open_id: `${chat}-peer` } : { conversation_id: chat }, hints: {}, url: null
  };
}

const EVENTS: SourceEventLine[] = [
  line("a1", 0, "chat-a", "u-alice", "周五前能给反馈吗？"),
  line("g1", 10, "chat-g", "u-bob", "大家早", "group"),
  line("a2", 40, "chat-a", "u-alice", "还有，下周的会你能来吗？"),
  line("a3", 70, "chat-a", SELF, "我看下"),
  line("a4", 1000, "chat-a", "u-alice", "好的"),
  line("b1", 2000, "chat-b", "u-carol", "登录页白屏了")
];

const LABELS: SegmentLabel[] = [
  { segment_id: "s1", conclusion: "reply_draft", event_ids: ["a1", "a2"], project: "", note: "" },
  { segment_id: "s2", conclusion: "ignore", event_ids: ["a4"], project: "", note: "chitchat" },
  { segment_id: "s3", conclusion: "triage_issue", event_ids: ["b1"], project: "Web App", note: "" },
  { segment_id: "s4", conclusion: "ignore", event_ids: ["g1"], project: "", note: "" }
];

/** Fake model plus: "白屏" becomes an issue for project web. */
function projectAwareModel(calls: TriageModelRequest[] = []): TriageModel {
  const fake = createFakeTriageModel();
  return async (request) => {
    calls.push(request);
    const refs = [...request.userPrompt.matchAll(/^\[(e\d+)\] /gm)].map((match) => match[1]!);
    if (request.userPrompt.includes("白屏")) {
      return {
        output: {
          summary: "issue",
          decisions: [{
            event_refs: refs, conclusion: "triage_issue", reason: "故障", risk: "low", confidence: 0.8,
            issue: { title: "登录页白屏", body: "排查", project_id: "web", project_confidence: 0.9 }
          }]
        },
        inputTokens: 100, outputTokens: 10
      };
    }
    return fake(request);
  };
}

function options(extra: Partial<ReplayRunOptions>): ReplayRunOptions {
  return {
    stateDir: stateDir(), quietSec: 60, maxWaitSec: 300, model: projectAwareModel(), modelLabel: "fake",
    selfIds: [SELF], projects: [{ id: "web", name: "Web App" }], ...extra
  };
}

describe("TD-1 10.3 replay run under a virtual clock", () => {
  test("quiet 60s: one triage per conversation burst, decisions keyed by source event id", async () => {
    const calls: TriageModelRequest[] = [];
    const { predictions } = await runReplay(EVENTS, options({ model: projectAwareModel(calls) }));

    expect(predictions.params).toEqual({ quiet_sec: 60, max_wait_sec: 300, model: "fake" });
    // Group messages are context_only by default and never enter triage; self messages never do.
    expect(predictions.triage_event_ids).toEqual(["a1", "a2", "a4", "b1"]);
    expect(predictions.notes).toEqual([]);
    const summary = predictions.decisions.map((item) => [item.conclusion, item.event_ids, item.created_at]);
    expect(summary).toEqual([
      // last activity is the self message at 70s → due at 130s
      ["reply_draft", ["a1", "a2"], new Date(BASE + 130_000).toISOString()],
      ["ignore", ["a4"], new Date(BASE + 1060_000).toISOString()],
      ["triage_issue", ["b1"], new Date(BASE + 2060_000).toISOString()]
    ]);
    expect(predictions.decisions[2]).toMatchObject({ project_id: "web", project_confirmation_required: false, reply_target_self: false });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.userPrompt).toContain("web：Web App");
    expect(predictions.usage).toMatchObject({ calls: 3, messages: 4 });

    const metrics = scoreReplay(predictions, EVENTS, LABELS, { projects: [{ id: "web", name: "Web App" }] });
    expect(metrics.self_errors).toBe(0);
    expect(metrics.project_errors).toBe(0);
    expect(metrics.duplicates).toBe(0);
    expect(metrics.coverage).toEqual({ covered: 4, total: 4, rate: 1 });
    expect(metrics.accuracy).toEqual({ correct: 3, total: 4, rate: 0.75 });
    expect(metrics.usage?.calls_per_message).toBe(0.75);
    // waits: a1 130, a2 90, a4 60, b1 60
    expect(metrics.wait_sec.mean).toBe(85);
  });

  test("quiet 30s splits the first burst: the second question gets a duplicate reply draft", async () => {
    const { predictions } = await runReplay(EVENTS, options({ quietSec: 30 }));
    const replies = predictions.decisions.filter((item) => item.conclusion === "reply_draft");
    expect(replies.map((item) => item.event_ids)).toEqual([["a1"], ["a2"]]);
    // a1 due at 30s; a2 at 40s; the self message at 70s pushes a2 to 100s
    expect(replies.map((item) => item.created_at)).toEqual([
      new Date(BASE + 30_000).toISOString(), new Date(BASE + 100_000).toISOString()
    ]);
    expect(scoreReplay(predictions, EVENTS, LABELS).duplicates).toBe(1);
  });

  test("max_wait caps a conversation that never goes quiet", async () => {
    const chatty = Array.from({ length: 12 }, (_, index) => line(`c${index}`, index * 50, "chat-c", "u-dave", `第 ${index} 条`));
    const { predictions } = await runReplay(chatty, options({ quietSec: 120, maxWaitSec: 300 }));
    expect(predictions.decisions[0]!.created_at).toBe(new Date(BASE + 300_000).toISOString());
    expect(predictions.decisions.flatMap((item) => item.event_ids)).toHaveLength(12);
  });

  test("a failing model call is retried after the scheduler backoff, in virtual time", async () => {
    let failures = 1;
    const fake = createFakeTriageModel();
    const flaky: TriageModel = async (request) => {
      if (failures-- > 0) throw new Error("upstream 503");
      return fake(request);
    };
    const { predictions } = await runReplay([EVENTS[0]!], options({ model: flaky }));
    // due at 60s, fails, 30s backoff
    expect(predictions.decisions.map((item) => item.created_at)).toEqual([new Date(BASE + 90_000).toISOString()]);
    expect(predictions.usage?.calls).toBe(2);
  });

  test("--group-tier triage lets group messages into triage", async () => {
    const { predictions } = await runReplay(EVENTS, options({ pluginDefaultTiers: { group: "triage" } }));
    expect(predictions.triage_event_ids).toContain("g1");
    expect(predictions.decisions.some((item) => item.event_ids.includes("g1"))).toBe(true);
  });

  test("refuses to replay into a database that already holds events", async () => {
    const dir = stateDir();
    await runReplay([EVENTS[0]!], options({ stateDir: dir }));
    await expect(runReplay([EVENTS[0]!], options({ stateDir: dir }))).rejects.toThrow("replay database is not empty");
  });
});

test("历史纠正只在同会话后续段可见，整段消息和导出标注时间都必须严格更早", async () => {
  const events = [
    line("m1", 0, "A", "a", "通知 1"), line("m2", 600, "A", "a", "通知 2"),
    line("b1", 700, "B", "b", "其他会话"), line("m3", 1200, "A", "a", "通知 3"),
    line("m4", 1800, "A", "a", "通知 4")
  ];
  const labels = [
    { segment_id: "multi", event_ids: ["m1", "m2"], conclusion: "todo" as const, project: "", note: "前两条的纠正" },
    { segment_id: "late", event_ids: ["m3"], conclusion: "remember" as const, project: "", note: "同一时刻不可见",
      updated_at: new Date(BASE + 1800_000).toISOString() }
  ];
  async function prompts(enabled: boolean) {
    const calls: TriageModelRequest[] = [];
    await runReplay(events, options({ model: projectAwareModel(calls), ...(enabled ? { correctionLabels: labels } : {}) }));
    return calls.map(call => call.userPrompt);
  }
  const off = await prompts(false);
  const on = await prompts(true);
  expect(on.slice(0, 3)).toEqual(off.slice(0, 3));
  expect(on[3]).toContain("用户纠正为 todo");
  expect(on[3]).toContain("前两条的纠正");
  expect(on[4]).toContain("前两条的纠正");
  expect(on.join("")).not.toContain("同一时刻不可见");
  expect(off.join("")).not.toContain("前两条的纠正");
});
