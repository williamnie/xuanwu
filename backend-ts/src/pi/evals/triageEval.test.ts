import { describe, expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { cutTriageDatabase, importTriageSnapshot, rebuildTriagePrompt, type TriageSnapshot } from "./triageEvalData.ts";
import { scoreTriageOutput, summarizeTriageEval, type TriageEvalCase } from "./triageEvalScore.ts";

const open = useTestDatabase("triage-eval-");
const at = (minute: number) => new Date(Date.parse("2026-12-01T02:00:00Z") + minute * 60_000).toISOString();
const memory = (id: string, content: string, minute: number, extra = {}) => ({
  id, scope: "global", scope_id: "runner", kind: "workflow", content, authority: "user_explicit", created_at: at(minute), updated_at: at(minute), ...extra
});
const message = (id: number, minute: number, content: string, self = false) => ({
  id, inbox_chat_id: 1, sender_key: self ? "me" : "u1", actor: self ? "我" : "同事A", content, is_self: self, inbox_status: "covered", occurred_at: at(minute), origin: ""
});

function snapshot(): TriageSnapshot {
  return {
    pulled_at: at(999), rules: "", self: { displayName: "我" }, time_zone: "Asia/Shanghai",
    chats: [{ id: 1, source: "demo-im", chat_key: "c1", thread_key: "", chat_type: "direct", label: "同事A", state: "idle", created_at: at(0), updated_at: at(0) }],
    messages: [message(1, 1, "早"), message(2, 12.2, "分支推好了，你收到没"), message(3, 30, "FUTURE 部署到 Dev 了", true)],
    decisions: [], proposals: [], projects: [], autonomy_rules: [], issues: [],
    memories: [memory("old", "OLD_RULE", 0), memory("late", "FUTURE_RULE", 40), memory("later-confirmed", "CONFIRMED_LATER", 0, { authorized_at: at(50) })],
    skills: [
      { id: "early-skill", granted_at: at(0), params: {} as never, trigger: { summary: "发来分支", chats: [{ id: 1 }], people: [] } as never },
      { id: "late-skill", granted_at: at(60), params: {} as never, trigger: { summary: "发来分支", chats: [{ id: 1 }], people: [] } as never }
    ],
    runs: [{ id: 7, chat_id: 1, created_at: at(12), event_ids: [2], conclusions: ["triage_issue"], model: "m" }]
  };
}

test("a rebuilt prompt only contains what was known at that moment", async () => {
  const db = await open();
  const data = snapshot();
  importTriageSnapshot(db, data);
  cutTriageDatabase(db, data.runs[0]!.created_at, 2);
  const prompt = rebuildTriagePrompt(db, data, data.runs[0]!);
  expect(prompt).toContain("[e2]");
  expect(prompt).toContain("OLD_RULE");
  expect(prompt).toContain("early-skill");
  expect(prompt).not.toContain("FUTURE");
  expect(prompt).not.toContain("late-skill");
  expect(db.sqlite.query("select authority from pi_memory_items where id='later-confirmed'").get()).toEqual({ authority: "source_inferred" });
});

describe("scoring", () => {
  const item: TriageEvalCase = { id: "c", run_id: 7, event_ids: [2], kinds: ["act"], must: ["部署"], why: "" };
  const issue = (title: string, body = "") => ({ decisions: [{ event_refs: ["e2"], conclusion: "triage_issue", reason: "r", issue: { title, body }, risk: "low", confidence: 0.9 }], summary: "" });
  const ignore = { decisions: [{ event_refs: ["e2"], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 0.9 }], summary: "" };

  test("the title decides: mentioning a deploy only to rule it out is wrong", () => {
    expect(scoreTriageOutput(item, issue("部署三个分支到 Dev")).ok).toBe(true);
    expect(scoreTriageOutput(item, issue("核对三个分支", "不据此合并或部署"))).toMatchObject({ ok: false, kind: "act" });
    expect(scoreTriageOutput(item, ignore)).toMatchObject({ ok: false, kind: "none", false_act: false });
  });
  test("acting on a counterexample is a false act; invalid output never passes", () => {
    const negative: TriageEvalCase = { ...item, kinds: ["none", "reply"], must: undefined, negative: true };
    expect(scoreTriageOutput(negative, issue("部署"))).toMatchObject({ ok: false, false_act: true });
    expect(scoreTriageOutput(negative, ignore).ok).toBe(true);
    expect(scoreTriageOutput(item, "不是 JSON")).toMatchObject({ ok: false, kind: "invalid" });
  });
  test("summary counts false acts over counterexamples and agreement over cases", () => {
    const ok = scoreTriageOutput(item, issue("部署")), bad = scoreTriageOutput({ ...item, kinds: ["none"] }, issue("部署"));
    expect(summarizeTriageEval([
      { case_id: "a", negative: false, attempt: 1, verdict: ok }, { case_id: "a", negative: false, attempt: 2, verdict: ok },
      { case_id: "b", negative: true, attempt: 1, verdict: bad }, { case_id: "b", negative: true, attempt: 2, verdict: scoreTriageOutput({ ...item, kinds: ["none"] }, ignore) }
    ])).toEqual({ cases: 2, runs: 4, correct: 0.75, false_act: 0.5, stable: 0.5, invalid: 0 });
  });
});
