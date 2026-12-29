import { expect, test } from "bun:test";
import { realpath } from "node:fs/promises";
import { useTempDirs } from "../testing/harness.ts";
import type { SessionMessageInput } from "../providers/types.ts";
import { NativeSessionContinuationExecutor, type ExternalSessionProvider } from "./sessionContinuationExecutor.ts";

const directory = useTempDirs("xw-direct-resume-");
test("工作台新开的 Codex 原地续聊，沿用模型和审批限制，其他客户端占用时不抢写", async () => {
  const cwd = await realpath(await directory()), session_id = crypto.randomUUID();
  const input = { cwd, agent: "codex" as const, session_id, message_id: crypto.randomUUID(), text: "再看看" };
  let holder: "terminal" | null = null, desktop = 0;
  const sent: SessionMessageInput[] = [];
  const provider = {
    id: "codex", readSession: async () => ({ cwd }),
    sendSessionMessage: async (request: SessionMessageInput) => {
      sent.push(request);
      request.onEvent?.({ type: "done", provider: "codex" });
      return { turn_id: "answered" };
    },
  } as unknown as ExternalSessionProvider;
  const executor = new NativeSessionContinuationExecutor({
    stateDir: cwd, providers: () => ({ codex: provider }), resolveAllowedPath: realpath,
    nativeChat: target => target.session_id === session_id ? { model: "test-original" } : undefined,
    verifyCodex: async () => false, writerHolder: async () => holder, queueSupported: async () => true,
    startDesktop: async () => { desktop++; return null; },
  });
  expect(await executor.send(input, () => {})).toMatchObject({ status: "completed" });
  expect(sent).toMatchObject([{ prompt: input.text, sessionId: session_id, model: "test-original", approvalPolicy: "on-request", sandbox: "workspace-write" }]);
  expect(desktop).toBe(0);
  holder = "terminal";
  expect(await executor.inspect(input)).toMatchObject({ can_reply: false, held_by: "terminal" });
});

test("自建 Codex 续接沿用首轮思考和 Fast，显式覆盖生效，换模型不挟带原来的档位", async () => {
  const cwd = await realpath(await directory()), session_id = crypto.randomUUID();
  const sent: SessionMessageInput[] = [];
  const provider = {
    id: "codex", readSession: async () => ({ cwd }),
    listModels: async () => ({ data: [
      { model: "original", supportedReasoningEfforts: [{ reasoningEffort: "high" }, { reasoningEffort: "low" }], additionalSpeedTiers: ["fast"], serviceTiers: [] },
      { model: "different", supportedReasoningEfforts: [{ reasoningEffort: "low" }], additionalSpeedTiers: [], serviceTiers: [] },
    ] }),
    sendSessionMessage: async (request: SessionMessageInput) => {
      sent.push(request);
      request.onEvent?.({ type: "done", provider: "codex" });
      return { turn_id: "answered" };
    },
  } as unknown as ExternalSessionProvider;
  const executor = new NativeSessionContinuationExecutor({
    stateDir: cwd, providers: () => ({ codex: provider }), resolveAllowedPath: realpath,
    nativeChat: () => ({ model: "original", effort: "high", speed: "fast" }),
    verifyCodex: async () => false, writerHolder: async () => null,
  });
  for (const settings of [undefined, { effort: "low", speed: "standard" }, { model: "different" }] as const) {
    const result = await executor.send({ cwd, agent: "codex", session_id, message_id: crypto.randomUUID(), text: "继续", settings }, () => {});
    expect(result.status).toBe("completed");
  }
  expect(sent[0]).toMatchObject({ model: "original", reasoningEffort: "high", serviceTier: "priority" });
  expect(sent[1]).toMatchObject({ model: "original", reasoningEffort: "low", serviceTier: "default" });
  expect(sent[2].model).toBe("different");
  expect(sent[2].reasoningEffort).toBeUndefined();
  expect(sent[2].serviceTier).toBeUndefined();
});
