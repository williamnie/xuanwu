import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// 直接跑桌宠收消息那一段：话已经摆在按钮上面看过了，点完回到对话里，不再当新消息弹一次。
const source = readFileSync(new URL("web/pet.js", import.meta.url), "utf8");
const intake = source.slice(source.indexOf("function isPendingReply"), source.indexOf("\n}", source.indexOf("function onHubEvent")) + 2);
function pet() {
  const state = { booted: true, items: new Map(), status: {}, shownSaid: new Set() };
  const onEvent = new Function("state", `
    const render = () => {}, maybeApproach = () => {}, nod = () => {}, flashNotice = () => {}, thinkingTimer = 0;
    const isUrgentApproval = () => false, bubbleWorthy = () => false;
    ${intake}
    return onHubEvent;
  `)(state);
  return { state, get: item => onEvent(JSON.stringify({ type: "feed.upsert", item })) };
}
const card = (tone, headline) => ({ type: "card", id: "A1", at: "1", card: { id: "A1", kind: "decide", tone, headline } });
const message = (id, text) => ({ type: "message", id, role: "xuanwu", text, at: "1" });

test("按钮上看过的那句话，回到对话里不再弹；别的话照弹", () => {
  const { state, get } = pet();
  get(card("xuanwu", "要我去测吗？"));
  get(message("c1", "要我去测吗？"));
  expect(state.activeReplyId).toBeUndefined();
  get(message("c2", "测完了"));
  expect(state.activeReplyId).toBe("c2");
});
