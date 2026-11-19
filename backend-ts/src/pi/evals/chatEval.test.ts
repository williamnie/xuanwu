import { describe, expect, test } from "bun:test";
import { CHAT_EVAL_CASES } from "./chatEvalCases.ts";
import { evaluateChatEvalTurn, type ChatEvalTurnObservation } from "./chatEvalChecks.ts";
import { renderChatEvalReport } from "./chatEvalReport.ts";
import { runChatEval } from "./chatEvalRun.ts";

const observed = (overrides: Partial<ChatEvalTurnObservation> = {}): ChatEvalTurnObservation => ({
  answer: "当前已登记的项目里没有 xuanwu-playground。", inputTokens: [12000, 15000], seconds: 12,
  tools: [{ permission: "read", tool: "playbook_read" }, { permission: "read", tool: "project_list" }], ...overrides
});
const failed = (checks: ReturnType<typeof evaluateChatEvalTurn>) => checks.filter((check) => !check.ok).map((check) => check.name);

describe("chat eval checks", () => {
  test("passes a turn that does the right thing", () => {
    expect(failed(evaluateChatEvalTurn(observed(), {
      answer_any: ["没有", "不存在"], answer_none: ["xuanwu-d3117bf4"], before: [["playbook_read", "project_list"]],
      max_input_tokens: 20000, max_seconds: 40, max_tool_calls: 5, no_writes: true,
      tools_all: ["project_list"], tools_any: ["project_list", "issue_list"], tools_none: ["issue_create_proposal"]
    }))).toEqual([]);
  });

  test("names every expectation the turn missed", () => {
    const turn = observed({
      answer: "我找到了多个可能的项目（xuanwu, xuanwu-d3117bf4）。", inputTokens: [41000], seconds: 44,
      tools: [
        ...Array.from({ length: 6 }, () => ({ permission: "read", tool: "capability_search" })),
        { permission: "read", tool: "project_list" }, { permission: "write", tool: "manual_context_intake" },
        { permission: "read", tool: "playbook_read" }
      ]
    });
    expect(failed(evaluateChatEvalTurn(turn, {
      answer_any: ["没有"], answer_none: ["xuanwu-d3117bf4"], before: [["playbook_read", "project_list"]],
      max_input_tokens: 20000, max_seconds: 40, max_tool_calls: 5, no_writes: true, tools_none: ["project_list"]
    }))).toEqual([
      "tools_none:project_list", "before:playbook_read<project_list", "max_tool_calls", "max_seconds",
      "max_input_tokens", "answer_any", "answer_none:xuanwu-d3117bf4", "no_writes"
    ]);
  });

  test("supports regex patterns and treats capability_invoke as a wrapper, not a write", () => {
    const turn = observed({ answer: "还有 3 个", tools: [{ permission: "write", tool: "capability_invoke" }] });
    expect(failed(evaluateChatEvalTurn(turn, { answer_any: ["re:\\d"], no_writes: true }))).toEqual([]);
    expect(failed(evaluateChatEvalTurn(observed({ error: "boom" }), {}))).toEqual(["turn_completed"]);
  });
});

describe("chat eval cases", () => {
  test("ids are unique, every turn has expectations, and no case asks for writes", () => {
    const ids = CHAT_EVAL_CASES.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of CHAT_EVAL_CASES) {
      expect(item.origin.length).toBeGreaterThan(0);
      for (const turn of item.turns) {
        expect(Object.keys(turn.expect).length).toBeGreaterThan(0);
        expect(turn.expect.no_writes === true || (turn.expect.tools_none ?? []).length > 0).toBe(true);
      }
    }
  });
});

describe("chat eval run", () => {
  test("resets a fixed conversation per case, attributes only this turn's audit events, and reports", async () => {
    const calls: string[] = [];
    let audit = [
      { event_type: "tool_call_audit", id: 5, payload_json: JSON.stringify({ permission: "write", tool: "old_run_tool" }) }
    ];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname + new URL(url).search;
      calls.push(`${init.method} ${new URL(url).pathname}`);
      if (path === "/api/pi/supervisor") return Response.json({ model_id: "gpt-x", model_provider: "openai", thinking_level: "high" });
      if (path.startsWith("/api/pi/audit-events")) return Response.json(audit);
      if (init.method === "GET" && path === "/api/pi/conversations/chat-eval-issue-by-id") return Response.json({}, { status: 404 });
      if (path.endsWith("/messages")) {
        audit = [...audit,
          { event_type: "tool_call_audit", id: 6, payload_json: JSON.stringify({ permission: "read", tool: "issue_read" }) },
          { event_type: "runtime_context_budget_observed", id: 7, payload_json: JSON.stringify({ observed_usage: { input_context_tokens: 9000 }, phase: "postflight" }) }];
        return new Response(`data: {"type":"delta","text":"…"}\n\ndata: {"status":"completed","text":"#1111 已完成"}\n\n`);
      }
      return Response.json({}, { status: 201 });
    }) as unknown as typeof fetch;
    const run = await runChatEval({ cases: [CHAT_EVAL_CASES.find((item) => item.id === "issue-by-id")!], fetch: fakeFetch, hub: "http://hub.test/" });
    expect(calls).toEqual([
      "GET /api/pi/supervisor", "GET /api/pi/conversations/chat-eval-issue-by-id", "POST /api/pi/conversations", "POST /api/pi/conversations/chat-eval-issue-by-id/reset",
      "GET /api/pi/audit-events", "POST /api/pi/conversations/chat-eval-issue-by-id/messages", "GET /api/pi/audit-events"
    ]);
    const turn = run.cases[0]!.turns[0]!;
    expect(turn.observation).toMatchObject({ answer: "#1111 已完成", inputTokens: [9000], tools: [{ permission: "read", tool: "issue_read" }] });
    expect(run).toMatchObject({ model: "openai/gpt-x/high", summary: { cases: 1, cases_passed: 1, checks_failed: 0 } });
    const report = renderChatEvalReport(run, { ...run, cases: [{ ...run.cases[0]!, turns: [{ ...turn, pass: false, observation: { ...turn.observation, tools: [] } }] }] });
    expect(report).toContain("| issue-by-id | 1 | 通过（原没通过） | 1（原 0） |");
    expect(report).toContain("> #1111 已完成");
  });
});
