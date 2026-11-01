import { describe, expect, test } from "bun:test";
import type { SourceEventLine } from "../sourceEvent.ts";
import { scoreReplay } from "./replayMetrics.ts";
import { zhuqueBaselinePredictions, type ZhuqueBaselineInput } from "./zhuqueBaseline.ts";

// 全部为构造数据，结构仿照朱雀导出的 zhuque-tables/*.jsonl，内容是虚构的。
const SELF = "u-self";
const at = (sec: number) => new Date(Date.parse("2026-10-30T09:00:00.000Z") + sec * 1000).toISOString();

function event(id: string, sec: number, chat: string, sender: string): SourceEventLine {
  return {
    type: "event", id, occurred_at: at(sec), chat: { key: chat, type: "direct", label: chat }, thread_key: "",
    sender: { key: sender, name: sender }, is_self: sender === SELF, text: id, truncated: false, reply_target: null, hints: {}, url: null
  };
}

const EVENTS = [
  event("x1", 0, "chat-a", "u-alice"),
  event("x2", 20, "chat-a", "u-alice"),
  event("x3", 30, "chat-a", SELF),
  event("x4", 100, "chat-b", "u-bob"),
  event("x5", 200, "chat-c", "u-carol"),
  event("x6", 300, "chat-d", "u-dan")
];

const INPUT: ZhuqueBaselineInput = {
  sourceEvents: [
    { id: 11, external_id: "x1", batch_id: 1 }, { id: 12, external_id: "x2", batch_id: 1 }, { id: 13, external_id: "x3", batch_id: 2 },
    { id: 14, external_id: "x4", batch_id: 2 }, { id: 15, external_id: "x5", batch_id: 3 }, { id: 16, external_id: "x6", batch_id: 3 },
    { id: 99, external_id: "outside-window", batch_id: 9 }
  ],
  tasks: [
    { id: 1, kind: "reply", assignee: "me", status: "draft", event_ids: "[11]", batch_id: 1, created_at: at(60) },
    { id: 2, kind: "reply", assignee: "me", status: "rejected", event_ids: "[12]", batch_id: 1, created_at: at(61) },
    { id: 3, kind: "work", assignee: "codex", status: "approved", event_ids: "[14]", batch_id: 2, created_at: at(160) },
    { id: 4, kind: "work", assignee: "me", status: "draft", event_ids: "[13]", batch_id: 2, created_at: at(160) },
    { id: 5, kind: "work", assignee: "codex", status: "draft", event_ids: "[99]", batch_id: 9, created_at: at(999) }
  ],
  actions: [
    { id: 1, kind: "task.create", task_id: 1, payload: "{}", status: "pending", created_at: at(60) },
    { id: 2, kind: "message.send", task_id: null, payload: JSON.stringify({ eventId: 15, to: SELF, text: "ok" }), status: "done", created_at: at(230) },
    { id: 3, kind: "user.notify", task_id: 3, payload: JSON.stringify({ text: "n" }), status: "done", created_at: at(160) }
  ],
  batches: [{ id: 1, finished_at: at(60) }, { id: 2, finished_at: at(160) }, { id: 3, finished_at: at(330) }],
  debugEntries: [
    { batch_id: 1, kind: "request", data: "{}" },
    { batch_id: 1, kind: "message", data: JSON.stringify({ role: "assistant", usage: { input: 1000, output: 50 } }) },
    { batch_id: 1, kind: "request", data: "{}" },
    { batch_id: 1, kind: "message", data: { role: "assistant", usage: { input: 1200, output: 30 } } },
    { batch_id: 1, kind: "message", data: { role: "toolResult", usage: { input: 999999 } } },
    { batch_id: 2, kind: "request", data: "{}" },
    { batch_id: 9, kind: "request", data: "{}" }
  ]
};

describe("TD-1 10.3 Zhuque baseline (a)", () => {
  test("tasks and direct sends become conclusions; everything else triaged is an implicit ignore", () => {
    const predictions = zhuqueBaselinePredictions(INPUT, EVENTS);
    const summary = predictions.decisions.map((item) => [item.conclusion, item.event_ids.join(",")]);
    expect(summary).toEqual([
      ["reply_draft", "x1"], ["reply_draft", "x2"], ["triage_issue", "x4"], ["todo", "x3"], ["reply_draft", "x5"], ["ignore", "x6"]
    ]);
    expect(predictions.decisions.find((item) => item.conclusion === "triage_issue")!.project_id).toBeNull();
    expect(predictions.decisions.at(-1)!.created_at).toBe(at(330));
    expect(predictions.triage_event_ids).toEqual(["x1", "x2", "x4", "x5", "x6"]);
    expect(predictions.notes.join("\n")).toContain("1 task/action row(s) reference no replay event");
  });

  test("usage counts requests and assistant tokens of traced batches that hold replay events", () => {
    const predictions = zhuqueBaselinePredictions(INPUT, EVENTS);
    // batches 1 (x1,x2) and 2 (x3,x4) are traced; batch 3 is not; batch 9 is outside the replay.
    expect(predictions.usage).toEqual({ calls: 3, input_tokens: 2200, output_tokens: 80, messages: 4 });
    expect(predictions.notes.join("\n")).toContain("1 Zhuque batch(es) have no debug trace");
  });

  test("scored with the same metrics: self todo and a reply sent to the user are self errors, project is n/a", () => {
    const predictions = zhuqueBaselinePredictions(INPUT, EVENTS);
    const metrics = scoreReplay(predictions, EVENTS, [
      { segment_id: "s1", conclusion: "reply_draft", event_ids: ["x1", "x2"], project: "", note: "" },
      { segment_id: "s2", conclusion: "triage_issue", event_ids: ["x4"], project: "web", note: "" }
    ]);
    expect(metrics.self_errors).toBe(2);
    expect(metrics.project_errors).toBeNull();
    expect(metrics.duplicates).toBe(1);
    expect(metrics.coverage.rate).toBe(1);
    expect(metrics.accuracy).toEqual({ correct: 2, total: 2, rate: 1 });
    expect(metrics.usage?.calls_per_message).toBe(0.75);
  });
});
