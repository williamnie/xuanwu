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
