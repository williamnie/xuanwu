import { expect, test } from "bun:test";
import { nodeExecutionHandlers } from "./nodeExecutor.ts";
import type { ExecutorProvider } from "../providers/types.ts";
test("versioned turn RPC reads full process on owning node", async () => {
  const items = [{ type: "agentMessage", text: "native node result" }];
  const handlers = nodeExecutionHandlers(() => ({ codex: { listSessionTurns: async () => ({ data: [{ id: "turn", items }] }) } as unknown as ExecutorProvider }));
  const handler = handlers["sessions.turnDetail"];
  expect(typeof handler).toBe("function");
  expect(await handler!({ version: 1, session_id: "session", turn_id: "turn" }, {} as never)).toEqual({ version: 1, available: true, items });
  await expect(handler!({ version: 0, session_id: "session", turn_id: "turn" }, {} as never)).rejects.toThrow("version");
});
