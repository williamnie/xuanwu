import { expect, test } from "bun:test";
import { useTestDatabase } from "../testing/harness.ts";
import { ensureDefaultPiAgent } from "../db/defaultPiAgent.ts";
import { createPiConversation, listPiActions } from "../db/repositories/pi.ts";
import { getPiSoul, savePiSoul } from "../db/repositories/pi/soul.ts";
import { conversationAuthorization } from "../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../http/pi/piRuntime.piRuntimeModelMetadata.ts";
import { createPiProjectTools } from "../http/pi/piProjectTools.ts";
import { readInboxAttention } from "../http/work/commandCenterApi.attentionDetails.ts";
import { attentionDecisionDetails } from "../http/work/commandCenterApi.attentionDecisionDetails.ts";
import { getPersistedAttention } from "../domain/attention/persistence.ts";
import { projectAppFeed } from "./feedProjection.ts";
import { decideAppCard } from "../http/app/appDecisions.ts";

const open = useTestDatabase();
const before = "# Soul\n保留\n旧偏好\n";
const after = "# Soul\n保留\n新偏好\n";
async function fixture() {
  const db = await open();
  ensureDefaultPiAgent(db);
  savePiSoul(db, { content: before, expected_revision: 0 }, { actor: "user" });
  createPiConversation(db, { id: "soul-card", pi_agent_id: "runner-default", pi_session_id: "soul-card", session_file: "soul.jsonl" });
  const tools = createPiProjectTools(db, undefined, { source: "runner_chat", conversationID: "soul-card",
    authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS) });
  await tools.find(tool => tool.name === "soul_propose")!.execute("soul", { content: after, reason: "记住新偏好" }, undefined, undefined, {} as never);
  const action = listPiActions(db, {}).find(action => action.action_type === "soul.update")!;
  const row = readInboxAttention(db, new Date()).find(row => Array.isArray(row.attention?.source_refs) && row.attention.source_refs.some((ref: { local_id: string }) => ref.local_id === action.id))!;
  const card = () => {
    const item = projectAppFeed(db).page.items.find(item => item.type === "card" && item.card.id === `action:${action.id}`);
    if (!item || item.type !== "card") throw new Error("missing card");
    return item.card;
  };
  return { db, action, row, card };
}

test("web list, approval and mobile project the same original Soul and line changes", async () => {
  const { db, row, card } = await fixture();
  const change = { reason: "记住新偏好", before, after,
    lines: [{ kind: "context", text: "# Soul" }, { kind: "context", text: "保留" },
      { kind: "removed", text: "旧偏好" }, { kind: "added", text: "新偏好" }, { kind: "context", text: "" }] };
  expect((row.attention?.details as Record<string, unknown>)?.soul_change).toEqual(change);
  const attention = getPersistedAttention(db, row.attention_id!)!;
  expect(attentionDecisionDetails(db, attention)[0]?.soul_change).toEqual(change);
  expect(card()).toMatchObject({ soul_change: change });
});

test("a stale proposal keeps the original comparison and cannot overwrite newer Soul", async () => {
  const { db, card } = await fixture();
  savePiSoul(db, { content: "用户后来写的", expected_revision: 1 }, { actor: "user" });
  expect(card()).toMatchObject({ soul_change: { before, after } });
  await expect(decideAppCard({ database: db }, card().id, { decision: "approve", expected_updated_at: card().updated_at }))
    .rejects.toThrow("Soul 已经被你改过");
  expect(getPiSoul(db).content).toBe("用户后来写的");
});

for (const decision of ["approve", "reject"] as const) test(`Soul comparison preserves ${decision} through existing App decision`, async () => {
  const { db, card } = await fixture();
  expect(card()).toHaveProperty("soul_change");
  await decideAppCard({ database: db }, card().id, { decision, expected_updated_at: card().updated_at, ...(decision === "reject" ? { reason: "ignore" as const } : {}) });
  expect(getPiSoul(db).content).toBe(decision === "approve" ? after : before);
});

test("Soul shared fixture satisfies the additive card contract", async () => {
  const { checkAppContract } = await import("./appContract.ts");
  const fixture = await Bun.file(new URL("../../../mobile/contract/fixtures/soul_card.json", import.meta.url)).json();
  expect(checkAppContract("app.card.v1", fixture)).toEqual([]);
});
