import { getProject } from "../../db/repositories/projects.ts";
import { delegatedProjectAuthorization as managerCycleAuthorization } from "../../testing/delegatedProjectAuthorization.ts";
import { expect, test } from "bun:test";
import { useTestDatabase, insertProject } from "../../testing/harness.ts";
import { createPiMemoryItem, listPiActions, getPiMemoryItem } from "../../db/repositories/pi.ts";
import { createPiMemoryTools } from "./memoryTools.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.ts";
import { readInboxAttention } from "../../http/work/commandCenterAttentionDetails.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { decideAppCard } from "../../http/app/appDecisions.ts";
const open = useTestDatabase();
for (const operation of ["update", "forget"] as const) {
  test(`${operation}: real unbound chat authorizes inferred mutations`, async () => {
    const db = await open();
    createPiMemoryItem(db, { id: "m", scope: "global", kind: "decision", content: "old", authority: "advisory" });
    const tools = createPiMemoryTools(db, { source: "runner_chat", authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS) });
    await tools.find(t => t.name === `memory_${operation}`)!.execute("call", { id: "m", content: "new", reason: "test" }, undefined, undefined, {} as never);
    expect(getPiMemoryItem(db, "m")?.revision).toBe(2);
  });
  test(`${operation}: web/mobile generic cards show memory and change, mobile approval applies it`, async () => {
    const db = await open();
    createPiMemoryItem(db, { id: "m", scope: "global", kind: "decision", content: "原来的记忆" + "很长的内容".repeat(100), authority: "user_explicit" });
    const tools = createPiMemoryTools(db, { source: "runner_chat", authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS) });
    await tools.find(t => t.name === `memory_${operation}`)!.execute("call", { id: "m", content: "修改后的记忆", reason: "事实变了" }, undefined, undefined, {} as never);
    const action = listPiActions(db)[0]!;
    expect(action.status).toBe("pending");
    const row = readInboxAttention(db, new Date()).find(r => Array.isArray(r.attention?.source_refs) && r.attention.source_refs.some((ref: { local_id: string }) => ref.local_id === action.id))!;
    expect((row.attention?.details as Record<string, unknown>).title).toContain("记忆");
    expect(row.attention?.summary).toContain("原来的记忆");
    const entry = projectAppFeed(db).page.items.find(i => i.type === "card" && i.card.id === `action:${action.id}`)!;
    if (entry.type !== "card") throw new Error("missing card");
    expect(entry.card.headline).toContain("记忆");
    expect(entry.card.body).toContain("原来的记忆");
    expect(entry.card.body).toContain(operation === "update" ? "修改后的记忆" : "标为过期");
    expect(entry.card.secondary?.some(a => a.decision === "approve_always")).toBe(false);
    await decideAppCard({ database: db }, entry.card.id, { decision: "approve", expected_updated_at: entry.card.updated_at });
    expect(getPiMemoryItem(db, "m")?.revision).toBe(2);
  });
}

for (const authority of ["advisory", "user_explicit"] as const) test(`manager actual policy: ${authority}`, async () => {
  const db = await open();
  insertProject(db, "demo");
  const project = getProject(db, "demo")!;
  createPiMemoryItem(db, { id: "m", scope: "project", scope_id: "demo", kind: "decision", content: "old", authority });
  const tools = createPiMemoryTools(db, { source: "pi_manager_cycle", projectID: "demo", authorization: managerCycleAuthorization(project) });
  await tools.find(t => t.name === "memory_update")!.execute("call", { id: "m", content: "new", reason: "test" }, undefined, undefined, {} as never);
  expect(listPiActions(db)[0]?.status).toBe(authority === "user_explicit" ? "pending" : "completed");
  expect(getPiMemoryItem(db, "m")?.revision).toBe(authority === "user_explicit" ? 1 : 2);
});
