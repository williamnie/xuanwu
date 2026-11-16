import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createPiMemoryItem, getPiMemoryItem, listPiActions, listPiMemoryHistory, updatePiMemoryItem } from "../../db/repositories/pi.ts";
import { createPiMemoryTools } from "./memoryTools.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.approveAlwaysMcpAction.ts";

const open = useTestDatabase();
for (const operation of ["update", "forget"] as const) {
  for (const authority of ["advisory", "source_inferred", "evidence_backed", "user_explicit"] as const) {
    test(`${operation} ${authority}: history, ledger and explicit approval`, async () => {
      const db = await open();
      createPiMemoryItem(db, { id: "m", scope: "global", scope_id: "runner", kind: "person_fact",
        source_type: "inbox_triage", content: "旧的内容", authority });
      const tool = createPiMemoryTools(db, { source: "runner_chat" }).find(t => t.name === `memory_${operation}`)!;
      expect(tool).toBeDefined();
      await tool.execute("call", { id: "m", content: "新的内容", reason: "纠正过时事实" }, undefined, undefined, {} as never);
      if (authority === "user_explicit") {
        expect(getPiMemoryItem(db, "m")?.revision).toBe(1);
        const action = listPiActions(db)[0]!;
        expect(action.status).toBe("pending");
        expect(action.rationale).toContain("旧的内容");
        if (operation === "update") expect(action.rationale).toContain("新的内容");
        await expect(resolvePiActionDecision({ database: db }, { actionID: action.id, decision: "approve_always" })).rejects.toThrow();
        expect(getPiMemoryItem(db, "m")?.revision).toBe(1);
        const approved = await resolvePiActionDecision({ database: db }, { actionID: action.id, decision: "approve", actor: "user" });
        expect(approved.status).toBe("completed");
      }
      const item = getPiMemoryItem(db, "m")!;
      expect(item.revision).toBe(2);
      expect(item.authority).toBe(authority);
      if (operation === "update") expect(item.content).toBe("新的内容");
      else expect(Date.parse(item.expires_at)).toBeLessThanOrEqual(Date.now());
      expect(listPiMemoryHistory(db, "m")[1]?.correction.reason).toBe("纠正过时事实");
      const rows = db.sqlite.query("select * from pi_brain_events where origin='memory' and kind=?").all(operation === "update" ? "memory_updated" : "memory_forgotten");
      expect(rows).toHaveLength(1);
    });
  }
  test(`${operation}: managed memory rejected`, async () => {
    const db = await open();
    createPiMemoryItem(db, { id: "m", scope: "global", kind: "decision", content: "managed" });
    db.sqlite.run("update pi_memory_items set managed_by='inbox_autonomy' where id='m'");
    const tool = createPiMemoryTools(db).find(t => t.name === `memory_${operation}`)!;
    expect(tool).toBeDefined();
    const result = await tool.execute("call", { id: "m", content: "new", reason: "test" }, undefined, undefined, {} as never);
    expect(result.details).toMatchObject({ rejected: true });
    expect(getPiMemoryItem(db, "m")?.revision).toBe(1);
    expect(listPiActions(db)).toHaveLength(0);
  });
  test(`${operation}: stale approval cannot overwrite newer memory`, async () => {
    const db = await open();
    createPiMemoryItem(db, { id: "m", scope: "global", kind: "decision", content: "old", authority: "user_explicit" });
    const tool = createPiMemoryTools(db).find(t => t.name === `memory_${operation}`)!;
    expect(tool).toBeDefined();
    await tool.execute("call", { id: "m", content: "new", reason: "test" }, undefined, undefined, {} as never);
    updatePiMemoryItem(db, "m", { content: "newer" });
    const result = await resolvePiActionDecision({ database: db }, { actionID: listPiActions(db)[0]!.id, decision: "approve" });
    expect(result.status).toBe("failed");
    expect(getPiMemoryItem(db, "m")?.content).toBe("newer");
    expect(getPiMemoryItem(db, "m")?.expires_at).toBe("");
  });
}
