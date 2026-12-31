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
  expect(calls.filter(([name]) => name === "AckUnknown" || name === "CorrectSession")).toEqual([
    ["AckUnknown", "action:A108", "v108", "req-fixed", "folded"],
    ["AckUnknown", "action:A108", "v108", "req-fixed", "handled"],
    ["CorrectSession", "card:session-9", "v9", "req-fixed", "undo"],
  ]);
});

function makePetHarness({ stateOverrides = {}, callImpl, storage } = {}) {
  const calls = [];
  const store = storage ?? new Map();
  const localStorage = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const makeNode = (tagName = "div") => {
    const node = {
      tagName,
      children: [],
      className: "",
      textContent: "",
      value: "",
      title: "",
      hidden: false,
      disabled: false,
      open: false,
      dataset: {},
      classList: {
        set: new Set(),
        add(...names) { names.forEach(n => this.set.add(n)); },
        remove(...names) { names.forEach(n => this.set.delete(n)); },
        toggle(name, force) {
          const on = force ?? !this.set.has(name);
          if (on) this.set.add(name); else this.set.delete(name);
          return on;
        },
        contains(name) { return this.set.has(name); },
      },
      setAttribute() {},
      removeAttribute() {},
      append(...kids) { this.children.push(...kids); },
      replaceChildren(...kids) { this.children = [...kids]; },
      querySelector() { return null; },
      all() {
        return [this, ...this.children.flatMap(k => (k && typeof k === "object" && typeof k.all === "function") ? k.all() : [])];
      },
    };
    return node;
  };
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, makeNode("div"));
    return elements.get(id);
  };
  const state = {
    name: "玄武",
    items: new Map(),
    conn: { state: "online", message: "" },
    status: { waiting: 0, running: 0, subjects_version: "sv-1" },
    noticeLog: [],
    todayTodos: [],
    todayTicket: 1,
    historyOpen: true,
    unknownActions: [],
    sessionCorrections: [],
    dismissed: new Set(),
    errors: new Map(),
    sessions: new Map(),
    shownSaid: new Set(),
    attachments: [],
    cursor: null,
    snoozeMenu: null,
    correctMenu: null,
    busy: false,
    quiet: false,
    collapsed: false,
    dockOpen: false,
    toolsOpen: false,
    skinOpen: false,
    quietOpen: false,
    roaming: true,
    hovering: false,
    approaching: false,
    returning: false,
    shouldReturn: false,
    ...stateOverrides,
  };
  let idSeq = 0;
  let feedLoads = 0;
  let renderCount = 0;
  const bubbleNodes = [];
  const go = {
    call: async (name, ...args) => {
      calls.push([name, ...args]);
      if (callImpl) return await callImpl(name, ...args);
      return "{}";
    },
  };
  const fn = new Function(
    "state", "document", "$", "go", "localStorage", "newMessageId", "onBubble", "onLoadFeed", "onRender",
    `
    const demo = false;
    let noticeTimer = 0, thinkingTimer = 0, drag = null, bubbleHover = false;
    const SKINS = [{ id: "turtle-cyber", name: "玄武机甲龟", desc: "", src: "" }];
    const makeTopBar = (_t, title) => { const n = document.createElement("div"); n.textContent = title || ""; return n; };
    const fillPanel = (_el, nodes) => { onBubble(nodes); return { dataset: {}, scrollTop: 0, querySelector() { return null; } }; };
    const renderMarkdown = (el, text) => { el.textContent = text; };
    const renderUrgent = () => {}, renderErrorBar = () => {}, renderAttachments = () => {}, renderQuietPop = () => {};
    const updatePose = () => {}, renderSkinPop = () => {}, syncRoamPause = () => {}, queueRegions = () => {}, paintMentions = () => {};
    const scheduleCollapse = () => {}, scheduleReplyAutoClose = () => {}, returnFromMessage = () => {}, canReturn = () => false;
    const quietLabel = () => "", historyTime = () => "", doneNoteEl = () => document.createElement("div");
    const sessionInfo = () => null, sessionTalk = () => "", sessionActions = () => [], directReplyTarget = () => "";
    const rejectChip = () => document.createElement("button"), defaultChoiceId = () => "", decideCard = () => {};
    const collapseAll = () => {}, reportError = (k, l, e) => { state.errors.set(k, { detail: String(e), message: l + "：" + String(e) }); };
    const loadFeed = async () => { onLoadFeed(); };
    ${between("const isSkill =", "let dismissSaveTimer =")}
    const dismiss = () => {}, undismiss = () => {}, normalizeHost = () => "", localCodexThreadId = () => "";
    ${between("const isCountdown =", "function applySkin(")}
    const render = () => { onRender(); };
    ${between("function renderBubble(", "function fillPanel(")}
    ${between("function makeChip(", "function flashNotice(")}
    ${between("async function panelAction(", "function openWeb(")}
    return { renderBubble, renderFn: ${between("function render() {", "const CARD_IDLE_MS =").replace(/^function render\(\)/, "function()")}, state, calls: null };
  `,
  );
  const api = fn(
    state,
    { createElement: makeNode },
    $,
    go,
    localStorage,
    () => `req-${++idSeq}`,
    (nodes) => { bubbleNodes.length = 0; bubbleNodes.push(...nodes); },
    () => { feedLoads++; },
    () => { renderCount++; },
  );
  const allButtons = () => bubbleNodes.flatMap(n => (n && typeof n.all === "function") ? n.all() : []).filter(n => n.tagName === "button");
  const allText = () => bubbleNodes.map(n => n?.textContent ?? "").join("\n");
  return { ...api, state, calls, store, $, allButtons, allText, get feedLoads() { return feedLoads; }, get renderCount() { return renderCount; } };
}

test("P1-3(a): 桌宠 AckUnknown 成功后同步最新 version，再点「放回核对」使用新版本不报 409，且已收起项折叠收纳", async () => {
  let serverVersion = "v1";
  let serverDisposition = "open";
  const h = makePetHarness({
    stateOverrides: {
      unknownActions: [{ subjectKey: "action:A108", version: "v1", ref: "A108", title: "钉钉发给小林", at: 1700000000000, disposition: "open" }],
    },
    callImpl: async (name, ...args) => {
      if (name === "AckUnknown") {
        const [subjectKey, version, requestId, reason] = args;
        if (version !== serverVersion) {
          return JSON.stringify({ state: "rejected", status: 409, requestId, reason: "核对进度已经变化，请刷新后再看。" });
        }
        serverVersion = serverVersion === "v1" ? "v2" : "v3";
        serverDisposition = reason;
        return JSON.stringify({
          state: "applied",
          requestId,
          subjectKey,
          result: { subjectKey, version: serverVersion, ref: "A108", title: "钉钉发给小林", at: 1700000000000, disposition: serverDisposition },
        });
      }
      if (name === "UnknownActions") {
        return JSON.stringify({
          rows: [{ subjectKey: "action:A108", version: serverVersion, ref: "A108", title: "钉钉发给小林", at: 1700000000000, disposition: serverDisposition }],
        });
      }
      return "{}";
    },
  });

  h.renderBubble("history", {});
  const foldBtn = h.allButtons().find(b => b.textContent === "收起");
  expect(foldBtn).toBeTruthy();
  await foldBtn.onclick();

  // 第一次成功后，行版本必须已更新为 v2，而非滞留在 v1。
  expect(h.state.unknownActions[0].version).toBe("v2");
  expect(h.state.unknownActions[0].disposition).toBe("folded");

  // 重新渲染后点击「放回核对」必须携带 v2，不能触发 409。
  h.renderBubble("history", {});
  const reopenBtn = h.allButtons().find(b => b.textContent === "放回核对");
  expect(reopenBtn).toBeTruthy();
  await reopenBtn.onclick();

  const ackCalls = h.calls.filter(([name]) => name === "AckUnknown");
  expect(ackCalls.map(([, key, ver, , reason]) => [key, ver, reason])).toEqual([
    ["action:A108", "v1", "folded"],
    ["action:A108", "v2", "open"],
  ]);
  expect(h.state.unknownActions[0].version).toBe("v3");
  expect(h.state.unknownActions[0].disposition).toBe("open");
});

test("P1-3(b): 桌宠多话题会话纠正撤销只移除匹配 (subjectKey, version) 的那一项，保留同会话其他话题", async () => {
  const serverRows = [
    { subjectKey: "card:agent_session:session:aaa", version: "ver-topic-1", reason: "handled", title: "话题一", at: 1700000002000 },
    { subjectKey: "card:agent_session:session:aaa", version: "ver-topic-2", reason: "notMine", title: "话题二", at: 1700000001000 },
  ];
  const h = makePetHarness({
    stateOverrides: { sessionCorrections: serverRows.map(r => ({ ...r })) },
    callImpl: async (name, ...args) => {
      if (name === "CorrectSession") {
        const [subjectKey, version, requestId] = args;
        const idx = serverRows.findIndex(r => r.subjectKey === subjectKey && r.version === version);
        if (idx >= 0) serverRows.splice(idx, 1);
        return JSON.stringify({ state: "applied", requestId, subjectKey });
      }
      if (name === "SessionCorrections") return JSON.stringify({ rows: serverRows });
      return "{}";
    },
  });

  h.renderBubble("history", {});
  const undoButtons = h.allButtons().filter(b => b.textContent === "撤销");
  expect(undoButtons).toHaveLength(2);
  await undoButtons[0].onclick();

  expect(h.state.sessionCorrections).toHaveLength(1);
  expect(h.state.sessionCorrections[0].version).toBe("ver-topic-2");
  expect(h.state.sessionCorrections[0].title).toBe("话题二");
});

test("P1-3(c): 桌宠网络超时与离线恢复复用原 requestId 查回执而不重发新编号，且多话题互不串扰", async () => {
  const sharedStorage = new Map();
  let failUndo = true;
  let receiptState = "missing";
  const makeH = () => makePetHarness({
    storage: sharedStorage,
    stateOverrides: {
      sessionCorrections: [
        { subjectKey: "card:agent_session:session:bbb", version: "ver-1", reason: "handled", title: "话题 A", at: 1700000002000 },
        { subjectKey: "card:agent_session:session:bbb", version: "ver-2", reason: "unneeded", title: "话题 B", at: 1700000001000 },
      ],
    },
    callImpl: async (name, ...args) => {
      if (name === "CorrectSession" && args[1] === "ver-1" && failUndo) {
        failUndo = false;
        throw new Error("连不上玄武中心：timeout");
      }
      if (name === "CorrectSession") {
        return JSON.stringify({ state: "applied", requestId: args[2], subjectKey: args[0] });
      }
      if (name === "ReviewReceipt") {
        const [requestId] = args;
        return JSON.stringify(receiptState === "missing"
          ? { state: "missing", requestId }
          : { state: "applied", requestId, subjectKey: "card:agent_session:session:bbb" });
      }
      if (name === "CloseUnreceived") {
        return JSON.stringify({ state: "rejected", requestId: args[1], subjectKey: args[0] });
      }
      if (name === "SessionCorrections") {
        return JSON.stringify({ rows: [{ subjectKey: "card:agent_session:session:bbb", version: "ver-2", reason: "unneeded", title: "话题 B", at: 1700000001000 }] });
      }
      return "{}";
    },
  });

  // 1) 话题 A 撤销超时，留下待核对的 requestId；话题 B 仍独立显示「撤销」。
  const h1 = makeH();
  h1.renderBubble("history", {});
  const undoBtns1 = h1.allButtons().filter(b => b.textContent === "撤销");
  expect(undoBtns1).toHaveLength(2);
  await undoBtns1[0].onclick();

  const firstReqId = h1.calls.find(([n]) => n === "CorrectSession")[3];
  expect(firstReqId).toBeTruthy();

  h1.renderBubble("history", {});
  expect(h1.allButtons().some(b => b.textContent === "查这次请求")).toBe(true);
  // 话题 B 仍有独立「撤销」按钮，不会被话题 A 锁住。
  expect(h1.allButtons().filter(b => b.textContent === "撤销")).toHaveLength(1);

  // 2) 模拟桌宠重启/离线重连（新实例读同一份 localStorage）：不重发 CorrectSession，点「查这次请求」查原 requestId！
  const h2 = makeH();
  h2.renderBubble("history", {});
  const checkBtn = h2.allButtons().find(b => b.textContent === "查这次请求");
  expect(checkBtn).toBeTruthy();
  await checkBtn.onclick();
  expect(h2.calls.filter(([n]) => n === "CorrectSession")).toHaveLength(0);
  expect(h2.calls.find(([n]) => n === "ReviewReceipt")).toEqual(["ReviewReceipt", firstReqId]);

  // 查到 missing 后提供「撤回未收到的请求」；若后续查到 applied 则核销。
  h2.renderBubble("history", {});
  expect(h2.allButtons().some(b => b.textContent === "撤回未收到的请求")).toBe(true);
  receiptState = "applied";
  await h2.allButtons().find(b => b.textContent === "查这次请求").onclick();
  expect(h2.state.sessionCorrections.map(r => r.version)).toEqual(["ver-2"]);
});

test("P1-3(d): 切换卡片清掉 correctMenu，且 decisionId 不匹配时拒绝提交旧会话菜单", async () => {
  const cardA = {
    id: "agent_session:session:1111111111111111111111111111111111111111111111111111111111111111",
    kind: "decide",
    tone: "wait",
    decisionId: "dec-new",
    updated_at: "2026-12-31T10:05:00Z",
    subject_ref: { type: "agent_session", id: "session:1111111111111111111111111111111111111111111111111111111111111111" },
    headline: "新一轮会话阻塞",
    secondary: [],
  };
  const cardB = {
    id: "agent_session:session:2222222222222222222222222222222222222222222222222222222222222222",
    kind: "decide",
    tone: "wait",
    decisionId: "dec-b",
    updated_at: "2026-12-31T10:06:00Z",
    subject_ref: { type: "agent_session", id: "session:2222222222222222222222222222222222222222222222222222222222222222" },
    headline: "另一张会话卡",
    secondary: [],
  };

  // 1) SnoozeOptions 返回过期 decisionId 时，不能打开纠正菜单。
  const h = makePetHarness({
    stateOverrides: {
      cursor: cardA.id,
      items: new Map([["a", { type: "card", at: cardA.updated_at, card: cardA }]]),
    },
    callImpl: async (name) => {
      if (name === "SnoozeOptions") {
        return JSON.stringify({
          decision: { subjectKey: "card:" + cardA.id, version: "v-old", decisionId: "dec-old" },
          choices: [],
        });
      }
      return "{}";
    },
  });
  h.renderBubble("card", { pending: cardA, cards: [cardA] });
  const openBtn = h.allButtons().find(b => b.textContent === "忽略/处理");
  expect(openBtn).toBeTruthy();
  await openBtn.onclick();
  expect(h.state.correctMenu).toBeNull();
  expect(h.feedLoads).toBeGreaterThan(0);

  // 2) 手动放入过期 correctMenu，渲染卡片时不显示纠正项；切换到 cardB 时 render() 必须清空 correctMenu。
  h.state.correctMenu = {
    cardId: cardA.id,
    updatedAt: "2026-12-31T10:00:00Z",
    data: { decision: { subjectKey: "card:" + cardA.id, version: "v-old", decisionId: "dec-old" } },
    ids: new Map(),
  };
  h.renderBubble("card", { pending: cardA, cards: [cardA] });
  expect(h.allButtons().some(b => b.textContent === "忽略会话")).toBe(false);

  h.state.items = new Map([["b", { type: "card", at: cardB.updated_at, card: cardB }]]);
  h.state.cursor = cardA.id;
  h.state.correctMenu = {
    cardId: cardA.id,
    updatedAt: cardA.updated_at,
    data: { decision: { subjectKey: "card:" + cardA.id, version: "v1", decisionId: "dec-new" } },
    ids: new Map(),
  };
  h.state.historyOpen = false;
  h.renderFn();
  expect(h.state.cursor).toBe(cardB.id);
  expect(h.state.correctMenu).toBeNull();
});

test("R47 & P0: 桌宠展示后台阶段状态 state_text 并在超长消息暂存后提供「重试超长消息」入口", async () => {
  const h = makePetHarness({
    stateOverrides: {
      waitingReply: true,
      historyOpen: false,
      status: { waiting: 0, running: 1, state_text: "正在重建上下文 · 4 秒" },
      items: new Map([
        ["m1", { id: "m1", type: "message", role: "xuanwu", at: "2026-12-31T10:00:00Z", text: "这一条太长，这个模型一次装不下。我没有只看半截，整条先收着，还没看，正在倒数的动作也先按住。" }],
      ]),
    },
  });

  h.renderFn();
  expect(h.$("t-status").textContent).toContain("正在重建上下文 · 4 秒");
  expect(h.allText()).toContain("正在重建上下文 · 4 秒");

  // 查看该超长提示回复时提供「重试超长消息」按钮，点击走正常主人发言 Say("重试超长消息")。
  h.state.waitingReply = false;
  h.state.activeReplyId = "m1";
  h.renderBubble("reply", { activeReply: h.state.items.get("m1") });
  const retryBtn = h.allButtons().find(b => b.textContent === "重试超长消息");
  expect(retryBtn).toBeTruthy();
  await retryBtn.onclick();
  expect(h.calls.some(([name, text]) => name === "Say" && text === "重试超长消息")).toBe(true);
});

test("P0: 桌宠在超长消息重试旁提供「取消超长消息」入口（中英文精确命令），仅走主人发言不放行动作，取消后收起入口", async () => {
  const noticeMsg = {
    id: "m-over",
    type: "message",
    role: "xuanwu",
    at: "2026-12-31T10:00:00Z",
    text: "这一条太长，这个模型一次装不下。我没有只看半截，整条先收着，还没看，正在倒数的动作也先按住。",
  };
  const h = makePetHarness({
    stateOverrides: {
      activeReplyId: "m-over",
      items: new Map([["m-over", noticeMsg]]),
    },
  });

  // 1) 中文：回复气泡与历史面板都在重试旁提供「取消超长消息」，点击仅走 Say("取消超长消息")，不触发任何放行。
  h.renderBubble("reply", { activeReply: noticeMsg });
  expect(h.allButtons().some(b => b.textContent === "重试超长消息")).toBe(true);
  const discardBtn = h.allButtons().find(b => b.textContent === "取消超长消息");
  expect(discardBtn).toBeTruthy();
  await discardBtn.onclick();
  expect(h.calls.some(([name, text]) => name === "Say" && text === "取消超长消息")).toBe(true);
  expect(h.calls.some(([name]) => name === "Decide" || name === "Approve" || name === "Cancel")).toBe(false);

  h.renderBubble("history", {});
  expect(h.allButtons().some(b => b.textContent === "重试超长消息")).toBe(true);
  expect(h.allButtons().some(b => b.textContent === "取消超长消息")).toBe(true);

  // 2) 英文环境：使用精确命令 "discard oversized messages" / "retry oversized messages"。
  const hEn = makePetHarness({
    stateOverrides: {
      activeReplyId: "m-over",
      status: { waiting: 0, running: 0, language: "en" },
      items: new Map([["m-over", noticeMsg]]),
    },
  });
  hEn.renderBubble("reply", { activeReply: noticeMsg });
  expect(hEn.allButtons().some(b => b.textContent === "Retry oversized messages")).toBe(true);
  const discardEn = hEn.allButtons().find(b => b.textContent === "Discard oversized messages");
  expect(discardEn).toBeTruthy();
  await discardEn.onclick();
  expect(hEn.calls.some(([name, text]) => name === "Say" && text === "discard oversized messages")).toBe(true);

  // 3) 收到取消确认后，历史面板不再显示暂存超长消息操作。
  h.state.items.set("m-done", {
    id: "m-done",
    type: "message",
    role: "xuanwu",
    at: "2026-12-31T10:01:00Z",
    text: "已取消 1 条超长消息。",
  });
  h.renderBubble("history", {});
  expect(h.allButtons().some(b => b.textContent === "取消超长消息" || b.textContent === "重试超长消息")).toBe(false);
});
