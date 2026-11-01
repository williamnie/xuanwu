import { describe, expect, test } from "bun:test";
import type { SourceEventLine } from "../sourceEvent.ts";
import type { SegmentLabel } from "./labelSheet.ts";
import {
  NO_DECISION, NOT_TRIAGED, projectCanonicalizer, REPLAY_PREDICTIONS_VERSION, renderReplayReport, scoreReplay,
  type ReplayDecision, type ReplayPredictions
} from "./replayMetrics.ts";

// 全部为构造数据。
const BASE = Date.parse("2026-10-30T09:00:00.000Z");
const at = (sec: number) => new Date(BASE + sec * 1000).toISOString();

function event(id: string, sec: number, chat: string, sender: string, isSelf = false): SourceEventLine {
  return {
    type: "event", id, occurred_at: at(sec), chat: { key: chat, type: "direct", label: chat }, thread_key: "",
    sender: { key: sender, name: sender }, is_self: isSelf, text: `text ${id}`, truncated: false, reply_target: null, hints: {}, url: null
  };
}

function decision(conclusion: ReplayDecision["conclusion"], ids: string[], sec: number, extra: Partial<ReplayDecision> = {}): ReplayDecision {
  return {
    conclusion, event_ids: ids, project_id: "", project_confirmation_required: false, reply_target_self: false,
    created_at: at(sec), status: "active", ...extra
  };
}

function label(segment: string, conclusion: SegmentLabel["conclusion"], ids: string[], project = "", note = ""): SegmentLabel {
  return { segment_id: segment, conclusion, event_ids: ids, project, note };
}

function predictions(decisions: ReplayDecision[], triage: string[], usage: ReplayPredictions["usage"] = null): ReplayPredictions {
  return { version: REPLAY_PREDICTIONS_VERSION, variant: "v", params: {}, triage_event_ids: triage, decisions, usage, notes: [] };
}

// chat-a: a1 a2 (one segment), self s1, then a3 an hour later (second segment). chat-b: b1. chat-g: g1 (not triaged).
const EVENTS = [
  event("a1", 0, "chat-a", "alice"),
  event("a2", 30, "chat-a", "alice"),
  event("s1", 60, "chat-a", "me", true),
  event("a3", 3600, "chat-a", "alice"),
  event("b1", 100, "chat-b", "bob"),
  event("g1", 200, "chat-g", "carol")
];
const TRIAGE = ["a1", "a2", "a3", "b1"];
const LABELS = [
  label("seg-a1", "reply_draft", ["a1", "a2"]),
  label("seg-a2", "triage_issue", ["a3"], "Web App"),
  label("seg-b1", "ignore", ["b1"], "", "self_handled"),
  label("seg-g1", "ignore", ["g1"])
];

describe("TD-1 10.3 replay metrics", () => {
  test("a clean run: full coverage, correct segments, waits, usage per message", () => {
    const metrics = scoreReplay(predictions([
      decision("reply_draft", ["a1", "a2"], 150),
      decision("triage_issue", ["a3"], 3720, { project_id: "web" }),
      decision("ignore", ["b1"], 220)
    ], TRIAGE, { calls: 3, input_tokens: 900, output_tokens: 100, messages: 4 }), EVENTS, LABELS, {
      projects: [{ id: "web", name: "Web App" }]
    });
    expect(metrics.self_errors).toBe(0);
    expect(metrics.project_errors).toBe(0);
    expect(metrics.project_checked).toBe(1);
    expect(metrics.duplicates).toBe(0);
    expect(metrics.coverage).toEqual({ covered: 4, total: 4, rate: 1 });
    expect(metrics.others_total).toBe(5);
    // g1 was never triaged (context_only): its prediction is not_triaged, not ignore.
    expect(metrics.accuracy).toEqual({ correct: 3, total: 4, rate: 0.75 });
    expect(metrics.confusion.ignore).toEqual({ ignore: 1, [NOT_TRIAGED]: 1 });
    expect(metrics.self_handled).toEqual({ correct: 1, total: 1 });
    expect(metrics.reply_false_positives).toBe(0);
    expect(metrics.usage).toMatchObject({ calls_per_message: 0.75, tokens_per_message: 250 });
    // waits: a1 150s, a2 120s, b1 120s, a3 120s
    expect(metrics.wait_sec).toEqual({ mean: 127.5, p90: 150, max: 150 });
  });

  test("self errors: non-ignore on the user's own message, or a reply aimed at the user", () => {
    const metrics = scoreReplay(predictions([
      decision("todo", ["s1"], 100),
      decision("ignore", ["s1"], 100),
      decision("reply_draft", ["b1"], 200, { reply_target_self: true })
    ], TRIAGE), EVENTS, []);
    expect(metrics.self_errors).toBe(2);
  });

  test("project errors skip issues waiting for confirmation and accept the project name in labels", () => {
    const projects = [{ id: "web", name: "Web App" }, { id: "api", name: "API" }];
    const score = (extra: Partial<ReplayDecision>) =>
      scoreReplay(predictions([decision("triage_issue", ["a3"], 3700, extra)], TRIAGE), EVENTS, LABELS, { projects }).project_errors;
    expect(score({ project_id: "web" })).toBe(0);
    expect(score({ project_id: "api" })).toBe(1);
    expect(score({ project_id: "api", project_confirmation_required: true })).toBe(0);
    expect(score({ project_id: null })).toBeNull();
    expect(projectCanonicalizer(projects)(" web app ")).toBe("web");
  });

  test("duplicates: two active reply drafts for the same segment count once; superseded ones do not", () => {
    const metrics = scoreReplay(predictions([
      decision("reply_draft", ["a1"], 40),
      decision("reply_draft", ["a2"], 90),
      decision("reply_draft", ["a2"], 95, { status: "superseded" }),
      decision("todo", ["a2"], 95),
      decision("reply_draft", ["a3"], 3700)
    ], TRIAGE), EVENTS, LABELS);
    expect(metrics.duplicates).toBe(1);
  });

  test("uncovered eligible messages lower coverage and predict no_decision; ignore + reply draft is a false positive", () => {
    const metrics = scoreReplay(predictions([decision("reply_draft", ["b1"], 150)], TRIAGE), EVENTS, LABELS);
    expect(metrics.coverage).toEqual({ covered: 1, total: 4, rate: 0.25 });
    expect(metrics.confusion.reply_draft).toEqual({ [NO_DECISION]: 1 });
    expect(metrics.reply_false_positives).toBe(1);
    expect(metrics.self_handled).toEqual({ correct: 0, total: 1 });
  });

  test("a segment's prediction is the strongest conclusion covering it", () => {
    const metrics = scoreReplay(predictions([
      decision("ignore", ["a1"], 100), decision("reply_draft", ["a2"], 100)
    ], TRIAGE), EVENTS, [LABELS[0]!]);
    expect(metrics.accuracy.correct).toBe(1);
  });

  test("the report lists every 10.3 row per variant", () => {
    const metrics = scoreReplay(predictions([decision("ignore", ["a1", "a2", "a3", "b1"], 4000)], TRIAGE), EVENTS, LABELS);
    const markdown = renderReplayReport([metrics, { ...metrics, variant: "zhuque", project_errors: null }]);
    for (const row of ["针对本人的错误结论", "项目归属错误", "重复结论", "覆盖率", "结论准确率", "回复误报", "每条消息模型调用", "每条消息 token", "平均等待（秒）"]) {
      expect(markdown).toContain(`| ${row} |`);
    }
    expect(markdown).toContain("| 指标 | 门禁 | v | zhuque |");
    expect(markdown).toContain("100.0%（4/4）");
    expect(markdown).toContain("### zhuque");
  });
});
