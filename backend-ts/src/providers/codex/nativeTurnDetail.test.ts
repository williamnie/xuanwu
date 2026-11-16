import { expect, test } from "bun:test";
import { readNativeTurnDetail } from "./nativeTurnDetail.ts";
test("reads full items across pages without truncating command output", async () => {
  const calls: unknown[] = [];
  const items = [{ type: "agentMessage", text: "done" }, { type: "commandExecution", aggregatedOutput: "x".repeat(12000) }, { type: "fileChange", changes: [{ path: "a", diff: "+new" }] }];
  const result = await readNativeTurnDetail({ listSessionTurns: async (session, input) => {
    calls.push([session, input]);
    return input.cursor ? { data: [{ id: "target", items }] } : { data: [{ id: "other", items: [] }], nextCursor: "older" };
  } }, "session", "target");
  expect(result).toEqual({ available: true, items });
  expect(calls).toEqual([ ["session", { itemsView: "full", limit: 50, sortDirection: "desc" }], ["session", { itemsView: "full", limit: 50, sortDirection: "desc", cursor: "older" }] ]);
});
test("reports missing session, missing turn and unsupported reader", async () => {
  expect(await readNativeTurnDetail({}, "s", "t")).toMatchObject({ available: false, reason: "unsupported" });
  expect(await readNativeTurnDetail({ listSessionTurns: async () => ({ data: [] }) }, "s", "t")).toMatchObject({ available: false, reason: "turn_not_found" });
  expect(await readNativeTurnDetail({ listSessionTurns: async () => { throw new Error("thread not found"); } }, "s", "t")).toMatchObject({ available: false, reason: "session_unavailable" });
});
test("does not loop forever on repeated cursor or claim incomplete items are full", async () => {
  expect(await readNativeTurnDetail({ listSessionTurns: async () => ({ data: [], nextCursor: "same" }) }, "s", "t")).toMatchObject({ available: false, reason: "read_failed" });
  expect(await readNativeTurnDetail({ listSessionTurns: async () => ({ data: [{ id: "t" }] }) }, "s", "t")).toMatchObject({ available: false });
});
