import { describe, expect, test } from "bun:test";
import { findAutonomyRule, getAutonomyRule } from "../../db/repositories/pi/autonomyRules.ts";
import { getPiMemoryItem, listPiMemoryHistory } from "../../db/repositories/pi/memoryItems.ts";
import { autonomyFixture, SOURCE } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { createPiMemoryTools } from "./memoryTools.ts";

// TD-3 第 8 节：规则 → 记忆单向同步；记忆页的撤销走规则接口；Pi 的记忆工具改不了这类记忆。全部为构造数据。
const setup = autonomyFixture("xuanwu-autonomy-memory-");

describe("autonomy rule ↔ managed memory", () => {
  test("auto writes a managed memory, ask disables it (kept), auto again re-enables the same memory, deny rewrites the text", async () => {
    const f = await setup();
    const proposal = f.inboxProposal();
    expect((await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: { decision: "approve_always" } })).status).toBe(200);
    const rule = findAutonomyRule(f.db, { action_type: "reminder.create", source: SOURCE, scope_kind: "chat", scope_key: String(f.chats["chat-a"]) })!;
    const memory = getPiMemoryItem(f.db, rule.memory_item_id)!;
    expect(memory).toMatchObject({
      id: `autonomy-rule-${rule.id}`, memory_key: `autonomy.rule.${rule.id}`, authority: "user_explicit", kind: "workflow",
      scope: "global", managed_by: "autonomy_rule", source_type: "autonomy_rule", source_id: String(rule.id), disabled: 0, authorized_by: "owner"
    });

    // 记忆页"撤销" = 规则接口改回 ask
    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "ask" } })).status).toBe(200);
    expect(getPiMemoryItem(f.db, memory.id)).toMatchObject({ disabled: 1, content: memory.content });

    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "auto" } })).status).toBe(200);
    expect(getPiMemoryItem(f.db, memory.id)).toMatchObject({ disabled: 0 });
    expect(getAutonomyRule(f.db, rule.id)?.memory_item_id).toBe(memory.id);

    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "deny" } })).status).toBe(200);
    expect(getPiMemoryItem(f.db, memory.id)?.content).toBe("demo-im里『chat-a-label』这个会话引起的建提醒，不要建，也不用问我。");
    expect(listPiMemoryHistory(f.db, memory.id).length).toBeGreaterThanOrEqual(4);
  });

  test("Pi memory tools and the memory page cannot change the rule's memory", async () => {
    const f = await setup();
    await f.call(`/api/pi/action-proposals/${f.inboxProposal().id}/approve`, { method: "POST", json: { decision: "approve_always" } });
    const rule = findAutonomyRule(f.db, { action_type: "reminder.create", source: SOURCE, scope_kind: "chat", scope_key: String(f.chats["chat-a"]) })!;
    const before = getPiMemoryItem(f.db, rule.memory_item_id)!;
    const tool = createPiMemoryTools(f.db, { conversationID: "c1", projectID: "demo-project" }).find((item) => item.name === "memory_remember")!;
    const result = await tool.execute("t", {
      kind: "workflow", memory_key: before.memory_key, scope: "global", content: "钉钉的提醒都要先问我", user_authorized: true
    }, undefined, undefined, {} as never);
    expect((result.details as { rejected?: boolean }).rejected).toBe(true);
    for (const [method, path, json] of [
      ["PATCH", `/api/pi/memory/${before.id}`, { content: "改掉" }],
      ["POST", `/api/pi/memory/${before.id}/disable`, {}]
    ] as const) {
      expect((await f.call(path, { method, json })).status).toBe(400);
    }
    expect(getPiMemoryItem(f.db, before.id)).toEqual(before);
    expect(getAutonomyRule(f.db, rule.id)?.mode).toBe("auto");
  });
});
