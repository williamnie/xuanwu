import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { createPiConversation, getPiAction, listPiActions } from "../../db/repositories/pi.ts";
import { getPiSoul, savePiSoul, listPiSoulHistory } from "../../db/repositories/pi/soul.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.piRuntimeModelMetadata.ts";
import { createPiProjectTools } from "../../http/pi/piProjectTools.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.approveAlwaysMcpAction.ts";
import { createPiRuntimeToolKit } from "./piRuntimeTools.ts";
import { listBuiltinAssistantTools } from "./builtinToolRegistry.ts";
import { classifyPiActionRisk, gatePiActionEnvelope } from "../actions/actionGate.ts";
import { decideAppCard } from "../../http/app/appDecisions.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";

const openFixture = useTestDatabase();
const content = "# Soul\n## 做事偏好\n- 先列结论";
async function fixture() {
  const db = await openFixture();
  ensureDefaultPiAgent(db);
  createPiConversation(db, { id: "soul-chat", pi_agent_id: "runner-default", pi_session_id: "soul-chat", session_file: "soul.jsonl" });
  const context = { source: "runner_chat", conversationID: "soul-chat",
    authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS) };
  const propose = async () => {
    const tool = createPiProjectTools(db, undefined, context).find(tool => tool.name === "soul_propose");
    expect(tool).toBeDefined();
    await tool!.execute("soul", { content, reason: "记住用户做事偏好" }, undefined, undefined, {} as never);
    return listPiActions(db, {}).find(action => action.action_type === "soul.update")!;
  };
  return { db, context, propose };
}

test("Soul proposal creates a pending card and saves only after approval, once", async () => {
  const { db, propose } = await fixture();
  const before = getPiSoul(db);
  const pending = await propose();
  expect(pending).toMatchObject({ status: "pending", requires_confirmation: 1, risk_level: "medium" });
  expect(JSON.parse(pending.payload_json)).toMatchObject({ content, expected_revision: before.revision });
  expect(getPiSoul(db)).toEqual(before);
  const card = projectAppFeed(db).page.items.find(item => item.type === "card" && item.card.id === `action:${pending.id}`);
  expect(card?.type).toBe("card");
  expect(card?.type === "card" && card.card.secondary.some(button => button.decision === "approve_always")).toBe(false);
  const approved = await resolvePiActionDecision({ database: db }, { actionID: pending.id, decision: "approve", actor: "user" });
  expect(approved.status).toBe("completed");
  expect(getPiSoul(db)).toMatchObject({ content, revision: before.revision + 1, updated_by: "pi_proposal" });
  await resolvePiActionDecision({ database: db }, { actionID: pending.id, decision: "approve", actor: "user" });
  expect(listPiSoulHistory(db)).toHaveLength(1);
});

test("Soul proposal fails on revision conflict without overwriting user content", async () => {
  const { db, propose } = await fixture();
  const pending = await propose();
  const saved = savePiSoul(db, { content: "用户新写的 Soul", expected_revision: 0 }, { actor: "user" });
  const card = projectAppFeed(db).page.items.find(item => item.type === "card" && item.card.id === `action:${pending.id}`);
  if (!card || card.type !== "card") throw new Error("missing approval card");
  await expect(decideAppCard({ database: db }, card.card.id, {
    decision: "approve", expected_updated_at: card.card.updated_at
  })).rejects.toThrow("Soul 已经被你改过，这次提议作废");
  const failed = getPiAction(db, pending.id)!;
  expect(failed.status).toBe("failed");
  expect(JSON.parse(failed.result_json).error).toBe("Soul 已经被你改过，这次提议作废");
  expect(getPiSoul(db)).toEqual(saved);
});

test("Soul proposals reject approve_always and rejection preserves Soul", async () => {
  const { db, propose } = await fixture();
  const before = getPiSoul(db);
  const pending = await propose();
  await expect(resolvePiActionDecision({ database: db }, { actionID: pending.id, decision: "approve_always", actor: "user" })).rejects.toThrow();
  expect(listPiActions(db, {})[0]!.status).toBe("pending");
  await resolvePiActionDecision({ database: db }, { actionID: pending.id, decision: "reject", actor: "user" });
  expect(getPiSoul(db)).toEqual(before);
});

test("Soul always requires confirmation even under autonomous exact authorization and risk overrides", () => {
  expect(classifyPiActionRisk("soul.update").gate).toBe("confirm");
  for (const mode of ["attended", "manual", "delegated", "autonomous"] as const) {
    expect(gatePiActionEnvelope({ action_type: "soul.update", source: "runner_chat", payload: {},
      risk_level: "low", requires_confirmation: false }, {
      mode, allowedActions: ["soul.update"], authorizedActions: [{ action_type: "soul.update" }], scope: { runner_resource: "soul" }
    }).decision).toBe("ask");
  }
});

test("Soul tool is available only in conversation profiles", async () => {
  const { db, context } = await fixture();
  // 不常驻：对话里经 capability_search 找到、capability_invoke 调用；其他场景根本不注册。
  expect(listBuiltinAssistantTools().find(tool => tool.name === "soul_propose")?.metadata?.xuanwu_runtime).toMatchObject({ profiles: [] });
  const chat = createPiRuntimeToolKit(db, undefined, context, { promptProfile: "chat" });
  expect(chat.tools).not.toContain("soul_propose");
  const search = chat.customTools.find(tool => tool.name === "capability_search")!;
  const found = await search.execute("search-soul", { query: "soul_propose" }, undefined, undefined, undefined as never);
  expect(JSON.stringify(found.details)).toContain("runner-builtin:soul_propose");
  for (const promptProfile of ["inbox_review", "proactive", "manager_cycle", "acceptance", "recovery"] as const) {
    const kit = createPiRuntimeToolKit(db, undefined, context, { promptProfile });
    expect(kit.tools).not.toContain("soul_propose");
    expect(kit.customTools.map(tool => tool.name)).not.toContain("soul_propose");
  }
});
