import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("web/pet.js", import.meta.url), "utf8");
const between = (first, last) => source.slice(source.indexOf(first), source.indexOf(last));

test("S6 / R21: 相同 decisionId 的待决定卡按最新版本去重，不重复弹出同一决定", () => {
  const state = {
    items: new Map([
      ["old", { type: "card", at: "2026-12-31T10:00:00Z", card: { id: "A1", kind: "decide", risk: "high", decisionId: "dec-42", updated_at: "2026-12-31T10:00:00Z", headline: "旧版草稿" } }],
      ["new", { type: "card", at: "2026-12-31T10:05:00Z", card: { id: "A2", kind: "decide", risk: "high", decisionId: "dec-42", updated_at: "2026-12-31T10:05:00Z", headline: "新版草稿" } }],
      ["other", { type: "card", at: "2026-12-31T10:02:00Z", card: { id: "A3", kind: "decide", risk: "low", updated_at: "2026-12-31T10:02:00Z", headline: "另一件事" } }],
    ]),
  };
  const pendingCards = new Function("state", `
    ${between("const isCountdown =", "function urgentCards()")}
    ${between("function bubbleWorthy(", "function recentMessages(")}
    return pendingCards;
  `)(state);
  const cards = pendingCards();
  expect(cards.map(c => c.id)).toEqual(["A2", "A3"]);
});

test("R21: 桌宠提交已过期决定收到 409 冲突时立即刷新信息流同步最新状态", async () => {
  let reloaded = 0;
  const state = { busy: false, errors: new Map(), items: new Map(), dismissed: new Set() };
  const go = { call: async () => { throw new Error("中心返回 HTTP 409：这张卡已经不在了"); } };
  const decideCard = new Function("state", "go", "loadFeed", "reportError", "render", `
    const $ = () => ({ value: "" }), dismiss = () => {}, isSameMatterReply = () => false, clearActiveReply = () => {};
    const nod = () => {}, isUrgentApproval = () => false, urgentCards = () => [], pendingCards = () => [], dismissKey = () => "";
    const showDoneNote = () => {}, flashNotice = () => {};
    ${between("async function decideCard(", "// ---------- 你自己开的会话")}
    return decideCard;
  `)(state, go, async () => { reloaded++; }, () => {}, () => {});
  const ok = await decideCard({ id: "A1", updated_at: "2026-12-31T10:00:00Z", headline: "发送给孟浩" }, "approve");
  expect(ok).toBe(false);
  expect(reloaded).toBe(1);
});

test("R30 & R32: 桌宠历史面板支持未知回执收起/我已处理（无重发）以及会话纠正撤销", async () => {
  const calls = [];
  const chips = new Map();
  const makeNode = () => ({
    children: [], className: "", textContent: "",
    classList: { add() {} },
    append(...kids) { this.children.push(...kids); },
    querySelector() {},
  });
  const state = {
    items: new Map(),
    conn: { state: "online" },
    status: { subjects_version: "sv-1" },
    noticeLog: [],
    todayTodos: [],
    unknownActions: [{ subjectKey: "action:A108", version: "v108", ref: "A108", title: "钉钉发给小林", at: 1700000000000, disposition: "open" }],
    sessionCorrections: [{ subjectKey: "card:session-9", version: "v9", reason: "ignore", title: "调试脚本会话", at: 1700000000000 }],
  };
  const go = { call: async (name, ...args) => { calls.push([name, ...args]); return "{}"; } };
  const draw = new Function("state", "document", "go", "makeChip", "panelAction", "loadFeed", `
    const $ = () => ({ querySelector() {} }), makeTopBar = () => makeNode(), recentMessages = () => [];
    const fillPanel = () => ({ querySelector() {} }), sessionIdOf = () => "", sessionActions = () => [];
    const newMessageId = () => "req-fixed", render = () => {};
    function makeNode() { return { children: [], className: "", textContent: "", classList: { add() {} }, append() {}, querySelector() {} }; }
    ${between("function renderBubble(", "function fillPanel(")}
    return renderBubble;
  `)(
    state,
    { createElement: makeNode },
    go,
    (label) => { const n = makeNode(); n.textContent = label; chips.set(label, n); return n; },
    async (_k, _l, fn) => await fn(),
    async () => {},
  );
  draw("history", {});
  expect(chips.has("收起")).toBe(true);
  expect(chips.has("我已处理")).toBe(true);
  expect(chips.has("重发")).toBe(false);
  expect(chips.has("撤销")).toBe(true);

  await chips.get("收起").onclick();
  await chips.get("我已处理").onclick();
  await chips.get("撤销").onclick();
  expect(calls).toEqual([
    ["AckUnknown", "action:A108", "v108", "req-fixed", "folded"],
    ["AckUnknown", "action:A108", "v108", "req-fixed", "handled"],
    ["CorrectSession", "card:session-9", "v9", "req-fixed", "undo"],
  ]);
});
