import type { ChatEvalCase } from "./chatEvalCases.ts";
import { evaluateChatEvalTurn, type ChatEvalCheck, type ChatEvalToolCall, type ChatEvalTurnObservation } from "./chatEvalChecks.ts";

/**
 * 对话评测运行：对一个真实 hub（真实模型、真实数据）逐个用例开对话、说话、读审计、判分。
 *
 * - 每个用例固定用对话 `chat-eval-<用例 id>`，开跑前先重置成空历史，所以重复运行不会让对话列表变长。
 * - 只调这几个接口：建对话、重置、发消息、读审计事件、读 supervisor（记下模型）。不调批准、发送、执行。
 *   玄武在回合里仍按授权调用工具，和平时一样过 Action Gate；用例本身只用不改数据的问法。
 */
export type ChatEvalTurnResult = { say: string; observation: ChatEvalTurnObservation; checks: ChatEvalCheck[]; pass: boolean };
export type ChatEvalCaseResult = { id: string; title: string; origin: string; turns: ChatEvalTurnResult[]; pass: boolean };
export type ChatEvalRunResult = {
  schema_version: "xw.chat-eval.v1";
  started_at: string;
  model: string;
  cases: ChatEvalCaseResult[];
  summary: { cases: number; cases_passed: number; turns: number; turns_passed: number; checks: number; checks_failed: number };
};

export type ChatEvalRunOptions = {
  hub: string;
  token?: string;
  cases: ChatEvalCase[];
  fetch?: typeof fetch;
  onTurn?: (caseID: string, index: number, result: ChatEvalTurnResult) => void;
};

type AuditEvent = { id: number; event_type: string; payload_json: string };

export const CHAT_EVAL_CONVERSATION_PREFIX = "chat-eval-";

export async function runChatEval(options: ChatEvalRunOptions): Promise<ChatEvalRunResult> {
  const http = client(options);
  const startedAt = new Date().toISOString();
  const supervisor = await http.json<{ model_provider?: string; model_id?: string; thinking_level?: string }>("/api/pi/supervisor");
  const cases: ChatEvalCaseResult[] = [];
  for (const evalCase of options.cases) {
    const conversationID = `${CHAT_EVAL_CONVERSATION_PREFIX}${evalCase.id}`;
    if (!(await http.exists(`/api/pi/conversations/${encodeURIComponent(conversationID)}`))) {
      await http.send("POST", "/api/pi/conversations", { id: conversationID, title: `[评测] ${evalCase.title}` });
    }
    await http.send("POST", `/api/pi/conversations/${encodeURIComponent(conversationID)}/reset`, {});
    const turns: ChatEvalTurnResult[] = [];
    for (const [index, turn] of evalCase.turns.entries()) {
      const baseline = Math.max(0, ...(await auditEvents(http, conversationID)).map((event) => event.id));
      const started = performance.now();
      let answer = "";
      let error: string | undefined;
      try {
        answer = await http.sse(`/api/pi/conversations/${encodeURIComponent(conversationID)}/messages`, { prompt: turn.say });
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
      const seconds = (performance.now() - started) / 1000;
      const events = (await auditEvents(http, conversationID)).filter((event) => event.id > baseline).sort((a, b) => a.id - b.id);
      const observation: ChatEvalTurnObservation = { answer, error, inputTokens: inputTokens(events), seconds, tools: toolCalls(events) };
      const checks = evaluateChatEvalTurn(observation, turn.expect);
      const result = { checks, observation, pass: checks.every((check) => check.ok), say: turn.say };
      turns.push(result);
      options.onTurn?.(evalCase.id, index, result);
    }
    cases.push({ id: evalCase.id, origin: evalCase.origin, pass: turns.every((turn) => turn.pass), title: evalCase.title, turns });
  }
  const allTurns = cases.flatMap((item) => item.turns);
  const allChecks = allTurns.flatMap((turn) => turn.checks);
  return {
    cases,
    model: [supervisor.model_provider, supervisor.model_id, supervisor.thinking_level].filter(Boolean).join("/"),
    schema_version: "xw.chat-eval.v1",
    started_at: startedAt,
    summary: {
      cases: cases.length,
      cases_passed: cases.filter((item) => item.pass).length,
      checks: allChecks.length,
      checks_failed: allChecks.filter((check) => !check.ok).length,
      turns: allTurns.length,
      turns_passed: allTurns.filter((turn) => turn.pass).length
    }
  };
}

function toolCalls(events: AuditEvent[]): ChatEvalToolCall[] {
  return events.filter((event) => event.event_type === "tool_call_audit").map((event) => {
    const payload = parse(event.payload_json);
    return { permission: String(payload.permission ?? ""), tool: String(payload.tool ?? "") };
  }).filter((call) => call.tool !== "");
}

function inputTokens(events: AuditEvent[]): number[] {
  return events.filter((event) => event.event_type === "runtime_context_budget_observed").map((event) => parse(event.payload_json))
    .filter((payload) => payload.phase === "postflight")
    .map((payload) => Number((payload.observed_usage as Record<string, unknown> | undefined)?.input_context_tokens ?? 0))
    .filter((value) => value > 0);
}

async function auditEvents(http: ReturnType<typeof client>, conversationID: string): Promise<AuditEvent[]> {
  return await http.json<AuditEvent[]>(`/api/pi/audit-events?conversation_id=${encodeURIComponent(conversationID)}&limit=1000`);
}

function parse(value: string): Record<string, unknown> {
  try { return JSON.parse(value) as Record<string, unknown>; } catch { return {}; }
}

function client(options: ChatEvalRunOptions) {
  const doFetch = options.fetch ?? fetch;
  const base = options.hub.replace(/\/+$/, "");
  const headers = { "content-type": "application/json", ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) };
  const request = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const response = await doFetch(`${base}${path}`, { body: body === undefined ? undefined : JSON.stringify(body), headers, method });
    if (!response.ok) throw new Error(`${method} ${path} → ${response.status} ${(await response.text()).slice(0, 200)}`);
    return response;
  };
  return {
    exists: async (path: string): Promise<boolean> => {
      const response = await doFetch(`${base}${path}`, { headers, method: "GET" });
      await response.text();
      if (response.status === 404) return false;
      if (!response.ok) throw new Error(`GET ${path} → ${response.status}`);
      return true;
    },
    json: async <T>(path: string): Promise<T> => await (await request("GET", path)).json() as T,
    send: async (method: string, path: string, body: unknown): Promise<void> => { await (await request(method, path, body)).text(); },
    /** 读完 SSE 流，返回最后一个带 text 的事件里的回复。 */
    sse: async (path: string, body: unknown): Promise<string> => {
      const text = await (await request("POST", path, body)).text();
      let answer = "";
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          const data = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
          if (data.status === "failed") throw new Error(`turn failed: ${String(data.error ?? data.text ?? "").slice(0, 200)}`);
          if (typeof data.text === "string" && data.text.trim()) answer = data.text;
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("turn failed")) throw error;
        }
      }
      return answer;
    }
  };
}
