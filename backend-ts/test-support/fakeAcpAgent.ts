/**
 * 测试用假 `agy acp`：按 JSON-RPC 行协议模拟 initialize / session/* 与权限回调。
 * `VERIFY` 照真的 agy 1.6.4：账号没验证时只回一句提示，仍报 end_turn，没有用量；`WARN` 是真干完了、话里带 ⚠；`MANAGED` 回自己带的标记。
 * prompt 文本约定：`CMD:<命令>` 触发 execute 工具及权限请求；`EDIT:<路径>` 触发 edit 工具；`HANG` 挂起直到 session/cancel。
 */
type Json = Record<string, any>;

import { existsSync, readFileSync, writeFileSync } from "node:fs";

const statePath = process.env.FAKE_ACP_STATE ?? "";
const sessions = new Map<string, { cwd: string; history: Json[]; title: string; model: string }>(
  statePath && existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : []
);
function persist(): void {
  if (statePath) writeFileSync(statePath, JSON.stringify([...sessions.entries()]));
}
const waitingPermission = new Map<string, (outcome: Json) => void>();
const hanging = new Map<string, () => void>();
let seq = Number(process.env.FAKE_ACP_SEQ_BASE ?? 0) || Math.floor(Math.random() * 1_000_000);
let agentRequestSeq = 0;

function write(message: Json): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function update(sessionId: string, value: Json, record = true): void {
  if (record) {
    sessions.get(sessionId)?.history.push(value);
    persist();
  }
  write({ method: "session/update", params: { sessionId, update: value } });
}

function sessionResult(sessionId: string): Json {
  return {
    sessionId,
    models: {
      availableModels: [
        { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
        { modelId: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" }
      ],
      currentModelId: sessions.get(sessionId)?.model ?? "gemini-4-hydrogen-high"
    },
    configOptions: [{ id: "thought_level", options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] }]
  };
}

async function askPermission(sessionId: string, toolCall: Json): Promise<string> {
  const id = `perm-${++agentRequestSeq}`;
  const outcome = await new Promise<Json>((resolve) => {
    waitingPermission.set(id, resolve);
    write({ id, method: "session/request_permission", params: { sessionId, toolCall, options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" }
    ] } });
  });
  return outcome?.outcome?.optionId ?? "cancelled";
}

async function runTool(sessionId: string, toolCall: Json, output: string): Promise<void> {
  update(sessionId, { sessionUpdate: "tool_call", ...toolCall, status: "in_progress" });
  const choice = await askPermission(sessionId, toolCall);
  const ok = choice === "allow";
  update(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: toolCall.toolCallId,
    status: ok ? "completed" : "failed",
    ...(ok ? { rawOutput: { output: `Command exited with code 0.\n\nCommand output:\n${output}`, exit_code: 0 } } : {})
  });
}

async function prompt(id: number, params: Json): Promise<void> {
  const sessionId = String(params.sessionId);
  const session = sessions.get(sessionId);
  if (!session) {
    write({ id, error: { code: -32602, message: `Session not found: ${sessionId}` } });
    return;
  }
  const text = String(params.prompt?.[0]?.text ?? "");
  session.history.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  persist();
  if (!session.title) {
    session.title = text.slice(0, 40);
    update(sessionId, { sessionUpdate: "session_info_update", title: session.title }, false);
  }
  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
  if (text.includes("HANG")) {
    await new Promise<void>((resolve) => hanging.set(sessionId, resolve));
    write({ id, result: { stopReason: "cancelled" } });
    return;
  }
  const only = text.includes("VERIFY") ? "\n⚠ Verification Required\n" : text.includes("WARN") ? "⚠ 有一条用例没跑" : text.includes("MANAGED") ? `managed=${process.env.XUANWU_MANAGED_EXECUTION ?? ""}` : "";
  if (only) {
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: only } });
    write({ id, result: { stopReason: "end_turn", ...(text.includes("VERIFY") ? {} : { usage: { inputTokens: 1, outputTokens: 1 } }) } });
    return;
  }
  const command = text.match(/CMD:([^\n]+)/)?.[1]?.trim();
  if (command) {
    await runTool(sessionId, { toolCallId: `call-${++seq}`, name: "run_command", kind: "execute", title: command, rawInput: { CommandLine: command } }, "hi");
  }
  const edit = text.match(/EDIT:([^\s]+)/)?.[1];
  if (edit) {
    await runTool(sessionId, { toolCallId: `call-${++seq}`, name: "write_file", kind: "edit", title: edit, rawInput: { Path: edit, Content: "x" }, locations: [{ path: edit }] }, "");
  }
  if (text.includes("SPLIT_OUTCOME")) {
    for (const chunk of ["改好了，测试通过。\n\nRUNNER_OUT", "COME: comp", "leted"]) {
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } });
    }
    write({ id, result: { stopReason: "end_turn" } });
    return;
  }
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "do" } });
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ne" } });
  write({ id, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 40, thoughtTokens: 5, totalTokens: 160 } } });
}

function handle(message: Json): void {
  const { id, method, params = {} } = message;
  if (method === undefined && id !== undefined) {
    waitingPermission.get(String(id))?.(message.result);
    waitingPermission.delete(String(id));
    return;
  }
  switch (method) {
    case "initialize":
      write({ id, result: { protocolVersion: 1, agentInfo: { name: "Fake ACP", version: "9.9.9" }, agentCapabilities: { loadSession: true } } });
      return;
    case "session/new": {
      const sessionId = `fake-${++seq}`;
      sessions.set(sessionId, { cwd: String(params.cwd), history: [], title: "", model: "gemini-4-hydrogen-high" });
      write({ id, result: sessionResult(sessionId) });
      return;
    }
    case "session/resume":
    case "session/load": {
      const session = sessions.get(String(params.sessionId));
      if (!session) {
        write({ id, error: { code: -32602, message: `Session not found: ${params.sessionId}` } });
        return;
      }
      if (method === "session/load") for (const entry of session.history) update(String(params.sessionId), entry, false);
      write({ id, result: sessionResult(String(params.sessionId)) });
      return;
    }
    case "session/set_model": {
      const session = sessions.get(String(params.sessionId));
      if (session) session.model = String(params.modelId);
      write({ id, result: {} });
      return;
    }
    case "session/set_config_option":
      write({ id, result: { configOptions: [] } });
      return;
    case "session/list":
      write({ id, result: { sessions: [...sessions.entries()].filter(([, value]) => value.history.length > 0 && (!params.cwd || value.cwd === params.cwd)).map(([sessionId, value]) => ({
        sessionId, cwd: value.cwd, title: value.title, updatedAt: "2026-11-25T05:40:42Z"
      })) } });
      return;
    case "session/prompt":
      void prompt(id, params);
      return;
    case "session/cancel": {
      hanging.get(String(params.sessionId))?.();
      hanging.delete(String(params.sessionId));
      for (const [key, resolve] of waitingPermission) {
        resolve({ outcome: { outcome: "cancelled" } });
        waitingPermission.delete(key);
      }
      return;
    }
    default:
      if (id !== undefined) write({ id, error: { code: -32601, message: `unknown method ${method}` } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) handle(JSON.parse(line));
    newline = buffer.indexOf("\n");
  }
});
