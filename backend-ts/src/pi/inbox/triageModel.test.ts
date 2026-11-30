import { expect, spyOn, test } from "bun:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { buildTriageJob } from "./inboxScheduler.ts";
import { createPiTriageModel } from "./triageModel.ts";
import { runInboxTriage } from "./triageRunner.ts";
import { listTriageModelCalls } from "../brain/brainCallLog.ts";

const openDatabase = useTestDatabase("xuanwu-triage-usage-");

test("分拣记录的输入包含缓存读写，输出单独计数", async () => {
  const db = await openDatabase();
  const now = new Date("2026-11-10T02:00:00Z");
  const event = ingestInboxEvent(db, {
    type: "event", id: "usage-test", occurred_at: now.toISOString(),
    chat: { key: "chat", type: "direct", label: "测试会话" }, thread_key: "",
    sender: { key: "sender", name: "测试用户" }, is_self: false, text: "今天的测试报告已归档。",
    truncated: false, reply_target: {}, hints: {}, url: ""
  }, { source: "test-im", selfIds: [], now });
  if (event.status !== "stored") throw new Error(event.status);
  const job = buildTriageJob(db, getInboxChat(db, event.inboxChatId)!, now);
  const output = { summary: "测试报告已归档", decisions: [
    { event_refs: [`e${event.eventId}`], conclusion: "ignore", reason: "信息通知", risk: "low", confidence: 1 }
  ] };
  const previousPackageDir = process.env.PI_PACKAGE_DIR;
  const complete = spyOn(ModelRuntime.prototype, "completeSimple").mockImplementation(async (model) => ({
    role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: now.getTime(),
    stopReason: "stop", content: [{ type: "text", text: JSON.stringify(output) }],
    usage: { input: 3, cacheRead: 1024, cacheWrite: 128, cacheWrite1h: 64, output: 341, totalTokens: 1496,
      cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 } }
  }));
  try {
    const model = createPiTriageModel(db, { pick: () => ({ model_provider: "openai", model_id: "gpt-4o" }) });
    const result = await runInboxTriage(db, job, new AbortController().signal, { model });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(getInboxTriageRun(db, result.runId!)).toMatchObject({ status: "applied", input_tokens: 1155, output_tokens: 341 });
    expect(listTriageModelCalls(db, result.runId!)).toMatchObject([{ attempt: 1, stop_reason: "stop", status: "ok" }]);
  } finally {
    complete.mockRestore();
    if (previousPackageDir === undefined) delete process.env.PI_PACKAGE_DIR;
    else process.env.PI_PACKAGE_DIR = previousPackageDir;
  }
});
