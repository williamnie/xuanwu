import { expect, spyOn, test } from "bun:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { BRAIN_MODEL_CALL_EVENT, brainModelConfigured, createBrainModel } from "./brainModel.ts";

const openDatabase = useTestDatabase("xuanwu-brain-model-");
const pick = () => ({ model_provider: "openai", model_id: "gpt-4o" });
const request = { systemPrompt: "s", userPrompt: "正文不应进入调用记录", schemaId: "t", schema: {}, attempt: 1 };

function mockComplete(stopReason: "stop" | "error" = "stop") {
  return spyOn(ModelRuntime.prototype, "completeSimple").mockImplementation(async (model) => ({
    role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    stopReason, content: [{ type: "text", text: "{\"ok\":true}" }],
    usage: { input: 10, cacheRead: 5, cacheWrite: 1, cacheWrite1h: 0, output: 7, totalTokens: 23,
      cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 } }
  }) as never);
}

function calls(db: Awaited<ReturnType<typeof openDatabase>>) {
  return listPiActionEvents(db, { eventType: BRAIN_MODEL_CALL_EVENT }).map((event) => JSON.parse(event.payload_json));
}

test("每次调用按用途记一条，不含提示词和输出正文", async () => {
  const db = await openDatabase();
  const complete = mockComplete();
  try {
    const result = await createBrainModel(db, "card_revision", { pick })({ ...request, signal: new AbortController().signal });
    expect(result).toMatchObject({ output: "{\"ok\":true}", model: "openai/gpt-4o", inputTokens: 16, outputTokens: 7 });
    expect(calls(db)).toEqual([expect.objectContaining({
      purpose: "card_revision", model: "openai/gpt-4o", status: "ok", input_tokens: 16, output_tokens: 7
    })]);
    expect(JSON.stringify(listPiActionEvents(db, { eventType: BRAIN_MODEL_CALL_EVENT }))).not.toContain("正文不应进入调用记录");
  } finally { complete.mockRestore(); }
});

test("模型失败时照样抛给调用方，并记一条失败", async () => {
  const db = await openDatabase();
  const complete = mockComplete("error");
  try {
    await expect(createBrainModel(db, "tell", { pick })({ ...request, signal: new AbortController().signal })).rejects.toThrow("stopped: error");
    expect(calls(db)).toEqual([expect.objectContaining({ purpose: "tell", status: "failed" })]);
  } finally { complete.mockRestore(); }
});

test("调用记录写不进去不影响调用结果", async () => {
  const db = await openDatabase();
  db.sqlite.run("drop table pi_action_events");
  const complete = mockComplete();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const result = await createBrainModel(db, "project_profile", { pick })({ ...request, signal: new AbortController().signal });
    expect(result.output).toBe("{\"ok\":true}");
  } finally { complete.mockRestore(); warn.mockRestore(); }
});

test("调用参数可按用途覆盖（会话标题用 minimal、不重试）", async () => {
  const db = await openDatabase();
  const complete = mockComplete();
  try {
    await createBrainModel(db, "session_title", { pick, reasoning: "minimal", maxRetries: 0, maxTokens: 1024, timeoutMs: 20_000 })({
      ...request, signal: new AbortController().signal
    });
    expect(complete.mock.calls[0]?.[2]).toMatchObject({ reasoning: "minimal", maxRetries: 0, maxTokens: 1024, timeoutMs: 20_000, toolChoice: "none" });
  } finally { complete.mockRestore(); }
});

test("会话标题按对话模型档位取模型", async () => {
  const db = await openDatabase();
  db.sqlite.run(`insert into app_preferences (key, value, updated_at) values ('pi.model_policy', ?, '2026-11-10T00:00:00Z')`,
    [JSON.stringify({ chat: { provider: "p-chat", model: "m-chat" }, triage: { provider: "p-tri", model: "m-tri" } })]);
  expect(brainModelConfigured(db, "session_title")).toBe(true);
  expect(brainModelConfigured(db, "inbox_triage")).toBe(true);
  const complete = mockComplete();
  try {
    await createBrainModel(db, "session_title")({ ...request, signal: new AbortController().signal }).catch(() => undefined);
    await createBrainModel(db, "inbox_triage")({ ...request, signal: new AbortController().signal }).catch(() => undefined);
    expect(calls(db).map((call) => [call.purpose, call.model])).toEqual([
      ["session_title", "p-chat/m-chat"], ["inbox_triage", "p-tri/m-tri"]
    ]);
  } finally { complete.mockRestore(); }
});
