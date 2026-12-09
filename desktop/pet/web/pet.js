// 玄武桌宠页面：收信息流 → 要你定的事一件件冒泡 → 「好」/一句话交给玄武；办完和玄武的回话短暂提示。
// 在普通浏览器里打开（没有 window.mygo）时进入演示模式，用假数据渲染，便于看样子。
"use strict";

const $ = (id) => document.getElementById(id);
const demo = typeof window.mygo === "undefined";
const go = demo ? demoBackend() : {
  call: (method, ...args) => window.mygo.call("Pet." + method, ...args),
  on: (name, fn) => window.mygo.on(name, fn),
};

const state = {
  name: "玄武",
  items: new Map(), // feed item id → item
  status: { waiting: 0, running: 0 },
  conn: { state: "connecting", message: "" },
  quiet: false,
  cursor: null, // 当前气泡显示的卡片 id
  dismissed: new Set(), // 收起过的卡片（id@updated_at），有新的再冒
  panelOpen: false,
  fromList: false, // 从列表点进来的：气泡上给一个回列表的箭头
  booted: false, // 首屏之后出现的新东西才提示
  busy: false,
};

// ---------- 哪些卡片冒泡 ----------
// 日常聊天的回复草稿不冒泡（线上一周 0 采纳，小北自己秒回）；办完后的回报草稿要冒（「要这么回吗」）。
function bubbleWorthy(card) {
  if (card.kind !== "decide") return false;
  if (card.intent === "reply" && !card.id.startsWith("proposal:inbox-completion-reply")) return false;
  return true;
}
function pendingCards() {
  return [...state.items.values()]
    .filter((it) => it.type === "card" && bubbleWorthy(it.card))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((it) => it.card);
}
const dismissKey = (card) => card.id + "@" + card.updated_at;

// 内容还没看完：底部淡出提示可以往下滚。
function markOverflow() {
  const c = document.querySelector("#bubble .content");
  c.classList.toggle("more", c.scrollHeight - c.scrollTop - c.clientHeight > 2);
}
document.querySelector("#bubble .content").addEventListener("scroll", markOverflow);

const isSkill = (card) => card.subject_ref?.type === "skill_candidate";

// 正文里的 Markdown（技能说明、任务描述）：先转义再认几种常见写法，不认识的照原样显示。
function markdown(text) {
  const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const inline = (t) => esc(t)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^#{1,6}\s+(.*)$/))) { close(); out.push(`<h4>${inline(m[1])}</h4>`); }
    else if ((m = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/))) {
      const tag = /^\s*\d/.test(line) ? "ol" : "ul";
      if (list !== tag) { close(); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${inline(m[1].replace(/^\[[ x]\]\s*/, ""))}</li>`);
    } else if (line === "") { close(); }
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return out.join("");
}

// ---------- 渲染 ----------
function render() {
  const cards = pendingCards();
  const pet = $("pet");
  pet.classList.toggle("news", cards.length > 0 && state.conn.state === "online");
  pet.classList.toggle("working", (state.status.running || 0) > 0);
  for (const s of ["away", "error", "connecting"]) pet.classList.toggle(s, state.conn.state === s);
  const badge = $("badge");
  badge.textContent = cards.length > 9 ? "9+" : String(cards.length);
  badge.classList.toggle("hidden", cards.length === 0);

  // 气泡：面板开着时不叠气泡；暂停打扰时只留角标。
  let current = cards.find((c) => c.id === state.cursor);
  if (!current) current = cards.find((c) => !state.dismissed.has(dismissKey(c)));
  const show = !!current && !state.panelOpen && !state.quiet && !state.dismissed.has(dismissKey(current));
  $("bubble").classList.toggle("hidden", !show);
  if (show) renderBubble(current, cards);
  else state.cursor = current && state.panelOpen ? state.cursor : null;

  if (state.panelOpen) renderPanel(cards);
  $("panel").classList.toggle("hidden", !state.panelOpen);
  queueRegions();
}

function renderBubble(card, cards) {
  if (state.cursor !== card.id) {
    state.cursor = card.id;
    $("b-error").classList.add("hidden");
    $("b-input").value = "";
  }
  const index = cards.findIndex((c) => c.id === card.id);
  $("b-label").textContent = card.label || "要你定";
  $("b-source").textContent = card.source ? "· " + card.source : "";
  $("b-pos").textContent = cards.length > 1 ? `${index + 1}/${cards.length}` : "";
  $("b-next").classList.toggle("hidden", cards.length < 2);
  $("b-prev").classList.toggle("hidden", cards.length < 2);
  $("b-back").classList.toggle("hidden", !state.fromList);
  const facts = (card.facts || []).filter((f) => f.key !== "you_replied" && f.value);
  const dl = $("b-facts");
  dl.replaceChildren(...facts.flatMap((f) => {
    const dt = document.createElement("dt"); dt.textContent = f.label;
    const dd = document.createElement("dd"); dd.textContent = f.value;
    return [dt, dd];
  }));
  dl.classList.toggle("hidden", facts.length === 0);
  requestAnimationFrame(markOverflow);
  if (state.cursor !== state.scrolledFor) { state.scrolledFor = state.cursor; document.querySelector("#bubble .content").scrollTop = 0; }
  $("b-headline").textContent = card.headline;
  const isReply = card.intent === "reply";
  const body = (card.body || "").trim();
  $("b-draft").classList.toggle("hidden", !isReply || !body);
  $("b-draft").textContent = isReply ? body : "";
  $("b-body").classList.toggle("hidden", isReply || !body);
  $("b-body").innerHTML = isReply ? "" : markdown(body);
  // 卡片冒出来前你已经在原会话回过了：先问还要不要办，「我处理了」成为默认按钮。
  const replied = (card.facts || []).find((f) => f.key === "you_replied");
  $("b-note").classList.toggle("hidden", !replied);
  $("b-note").textContent = replied ? `你已经回过：「${replied.value}」。这件还要我办吗？` : "";
  const primary = card.primary;
  $("b-primary").classList.toggle("hidden", !primary);
  $("b-primary").textContent = primary ? (replied ? "还要办" : primary.label) : "";
  $("b-primary").classList.toggle("primary", !replied);
  const decisions = new Set((card.secondary || []).map((a) => a.decision));
  $("b-handled").classList.toggle("hidden", !decisions.has("reject"));
  // 按钮文字跟卡片走：技能卡是「不要了」，收件箱的事是「我处理了」。
  $("b-handled").textContent = isSkill(card) ? "不要了" : "我处理了";
  $("b-handled").classList.toggle("primary", !!replied);
  $("b-later").classList.toggle("hidden", card.subject_ref?.type === "agent_session");
  $("b-input").placeholder = isReply ? "改成这样回：…（或「好」直接发）" : isSkill(card) ? "哪里要改？（或「好」直接留下）" : "说点什么：好 / 你去查下 / 先别动";
  for (const id of ["b-primary", "b-handled", "b-later"]) $(id).disabled = state.busy;
}

function renderPanel(cards) {
  $("p-name").textContent = state.name;
  const conn = $("p-conn");
  conn.className = "conn " + state.conn.state;
  conn.textContent = { online: "在线", away: "你离开了，手机照常提醒", connecting: "连接中", error: "没连上" }[state.conn.state] || "";
  $("p-error").textContent = state.conn.state === "error" ? state.conn.message : "";
  $("p-error").classList.toggle("hidden", state.conn.state !== "error" || !state.conn.message);
  const running = state.status.running || 0;
  const parts = [];
  parts.push(cards.length ? `${cards.length} 件等你定` : "没有要你定的事");
  if (running) parts.push(`${running} 件在跑`);
  if (state.quiet) parts.push("已暂停打扰");
  $("p-summary").textContent = parts.join(" · ");
  const list = $("p-list");
  list.replaceChildren();
  if (!cards.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "有事我会冒出来告诉你。";
    list.append(li);
  }
  for (const card of cards) {
    const li = document.createElement("li");
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = card.headline;
    const s = document.createElement("span");
    s.className = "s";
    s.textContent = [card.label, card.source].filter(Boolean).join(" · ");
    li.append(t, s);
    li.onclick = () => {
      state.panelOpen = false;
      state.fromList = true;
      state.cursor = card.id;
      state.dismissed.delete(dismissKey(card));
      render();
    };
    list.append(li);
  }
}

// ---------- 临时提示 ----------
let toastTimer = 0;
function toast(who, text, { done = false, ms = 7000 } = {}) {
  if (state.quiet && !done) return;
  const el = $("toast");
  el.replaceChildren();
  const w = document.createElement("div");
  w.className = "who";
  w.textContent = who;
  const t = document.createElement("div");
  t.className = "txt";
  t.textContent = text;
  el.append(w, t);
  el.classList.toggle("done", done);
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.add("hidden"); queueRegions(); }, ms);
  queueRegions();
}
$("toast").onclick = () => { $("toast").classList.add("hidden"); queueRegions(); };

function nod() {
  const pet = $("pet");
  pet.classList.remove("nod");
  void pet.offsetWidth;
  pet.classList.add("nod");
  setTimeout(() => pet.classList.remove("nod"), 1600);
}

// ---------- 数据 ----------
async function loadFeed() {
  try {
    const page = JSON.parse(await go.call("Feed"));
    state.items = new Map(page.items.map((it) => [it.id, it]));
    state.status = page.status || state.status;
  } catch (err) {
    state.conn = { state: "error", message: errorText(err) };
  }
  render();
}

function onHubEvent(raw) {
  let ev;
  try { ev = JSON.parse(raw); } catch { return; }
  if (ev.type === "status") { state.status = ev.status; render(); return; }
  if (ev.type === "feed.remove") { state.items.delete(ev.id); render(); return; }
  if (ev.type !== "feed.upsert") return;
  const item = ev.item;
  const before = state.items.get(item.id);
  state.items.set(item.id, item);
  if (state.booted && !before) announce(item);
  else if (state.booted && before?.type === "card" && item.type === "card" && before.card.kind !== "delivered" && item.card.kind === "delivered") announce(item);
  render();
}

// 新出现的东西：办完了 / 玄武说的话 / 简报 → 短暂提示；要你定的事由气泡负责。
function announce(item) {
  if (item.type === "message" && item.role === "xuanwu" && item.text) {
    toast(state.name, item.text, { ms: Math.min(20000, 6000 + item.text.length * 60) });
  } else if (item.type === "card" && item.card.kind === "delivered") {
    nod();
    const facts = (item.card.facts || []).map((f) => f.value);
    toast(state.name + " · 办完了", [item.card.headline, item.card.body, ...facts].filter(Boolean).join("\n").slice(0, 400), { done: true, ms: facts.length ? 10000 : 7000 });
  } else if (item.type === "brief") {
    toast(state.name + " · 简报", (item.title || "") + (item.summary ? "\n" + item.summary : ""), { ms: 12000 });
  }
}

const errorText = (err) => (err && (err.message || String(err))) || "出错了";

// ---------- 动作 ----------
const APPROVE_WORDS = /^(好|好的|好啊|行|可以|ok|okay|嗯|同意|去吧|干吧|发吧|就这样)[。.!！~～]*$/i;

async function act(card, fn, okText) {
  state.busy = true;
  render();
  try {
    await fn();
    state.dismissed.add(dismissKey(card));
    state.cursor = null;
    if (okText) toast(state.name, okText, { ms: 3500 });
  } catch (err) {
    $("b-error").textContent = errorText(err);
    $("b-error").classList.remove("hidden");
  } finally {
    state.busy = false;
    render();
  }
}
const current = () => pendingCards().find((c) => c.id === state.cursor);

$("b-primary").onclick = () => {
  const card = current();
  if (!card?.primary) return;
  act(card, () => go.call("Decide", card.id, card.primary.decision, card.updated_at, "", ""), "好，交给我了。");
};
$("b-handled").onclick = () => {
  const card = current();
  if (!card) return;
  if (isSkill(card)) act(card, () => go.call("Decide", card.id, "reject", card.updated_at, "", ""), "好，这个技能不学了。");
  else act(card, () => go.call("Decide", card.id, "reject", card.updated_at, "handled", ""), "知道了，你处理过了。");
};
$("b-later").onclick = () => {
  const card = current();
  if (card) act(card, () => go.call("Decide", card.id, "snooze", card.updated_at, "", ""), "好，过会儿再提醒你。");
};
$("b-web").onclick = () => go.call("OpenWeb", webFragment(current())).catch(() => {});
$("b-close").onclick = () => {
  state.fromList = false;
  const card = current();
  if (card) state.dismissed.add(dismissKey(card));
  state.cursor = null;
  render();
};
function step(delta) {
  const cards = pendingCards();
  if (!cards.length) return;
  const i = Math.max(0, cards.findIndex((c) => c.id === state.cursor));
  const next = cards[(i + delta + cards.length) % cards.length];
  state.dismissed.delete(dismissKey(next));
  state.cursor = next.id;
  render();
}
$("b-next").onclick = () => step(1);
$("b-prev").onclick = () => step(-1);
$("b-back").onclick = () => {
  state.fromList = false;
  state.panelOpen = true;
  render();
};
// 网页看：会话卡直达那条会话，其余到收件箱。
function webFragment(card) {
  if (card?.subject_ref?.type === "agent_session") return "#/runs?externalSessionId=" + encodeURIComponent(card.subject_ref.id);
  return "#/inbox";
}
$("b-form").onsubmit = (e) => {
  e.preventDefault();
  const card = current();
  const text = $("b-input").value.trim();
  if (!card || !text) return;
  if (APPROVE_WORDS.test(text) && card.primary?.decision === "approve") {
    act(card, () => go.call("Decide", card.id, "approve", card.updated_at, "", ""), "好，交给我了。");
  } else if ((card.intent === "reply" || isSkill(card)) && (card.secondary || []).some((a) => a.decision === "request_changes")) {
    act(card, () => go.call("Decide", card.id, "request_changes", card.updated_at, "", text), "我照这个改一下。");
  } else {
    act(card, () => go.call("Say", text, card.id, card.updated_at), "收到，我去办。");
  }
};
$("p-form").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("p-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  try {
    await go.call("Say", text, "", "");
    toast(state.name, "收到。", { ms: 2500 });
  } catch (err) {
    input.value = text;
    toast(state.name, "没发出去：" + errorText(err), { ms: 6000 });
  }
};
$("p-close").onclick = () => { state.panelOpen = false; render(); };
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    state.panelOpen = false;
    const card = current();
    if (card) state.dismissed.add(dismissKey(card));
    render();
  }
});

// ---------- 拖动与点击 ----------
// 原生拖动会吞掉点击，所以自己判断：移动超过 4 像素算拖动，否则算点击。
let drag = null;
$("pet").addEventListener("mousedown", async (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const start = { sx: e.screenX, sy: e.screenY, moved: false, win: null, pending: false, next: null };
  drag = start;
  try { start.win = await go.call("PetPosition"); } catch { start.win = { X: 0, Y: 0 }; }
});
// Linux：交给窗口管理器拖（宠物带 --app-region: drag），页面只分辨是点击还是拖动。
let nativeDrag = false;
go.call("NativeDrag").then((v) => { nativeDrag = !!v; $("pet").classList.toggle("native-drag", nativeDrag); }, () => {});
window.addEventListener("mousemove", (e) => {
  if (!drag) return;
  const dx = e.screenX - drag.sx, dy = e.screenY - drag.sy;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  if (!drag.moved) { drag.moved = true; $("pet").classList.add("dragging"); }
  if (nativeDrag) return;
  if (!drag.win) return;
  drag.next = [drag.win.X + dx, drag.win.Y + dy];
  pump(drag);
});
function pump(d) {
  if (d.pending || !d.next) return;
  const [x, y] = d.next;
  d.next = null;
  d.pending = true;
  go.call("MovePet", Math.round(x), Math.round(y)).then(applyLayout, () => {}).finally(() => { d.pending = false; pump(d); });
}
window.addEventListener("mouseup", () => {
  if (!drag) return;
  const d = drag;
  drag = null;
  $("pet").classList.remove("dragging");
  if (d.moved) { if (!nativeDrag) go.call("SavePosition").catch(() => {}); return; }
  state.panelOpen = !state.panelOpen;
  render();
  if (state.panelOpen) setTimeout(() => $("p-input").focus(), 30);
});

// 拖到屏幕上沿：卡片放到宠物下方；拖到左沿：卡片放到右边。
function applyLayout(l) {
  if (!l) return;
  document.body.classList.toggle("below", !!l.below);
  document.body.classList.toggle("right", !!l.right);
  queueRegions();
}
go.on("layout", applyLayout);
go.call("CurrentLayout").then(applyLayout, () => {});

// ---------- 点击穿透：只有看得见的部分接鼠标 ----------
let regionFrame = 0;
function queueRegions() {
  cancelAnimationFrame(regionFrame);
  regionFrame = requestAnimationFrame(() => {
    const rects = [];
    for (const id of ["pet", "bubble", "panel", "toast"]) {
      const el = $(id);
      if (el.classList.contains("hidden")) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.height) rects.push({ X: Math.floor(r.left) - 2, Y: Math.floor(r.top) - 2, Width: Math.ceil(r.width) + 4, Height: Math.ceil(r.height) + 10 });
    }
    go.call("SetRegions", rects).catch(() => {});
  });
}
new ResizeObserver(queueRegions).observe($("stage"));

// ---------- 启动 ----------
go.on("hub", onHubEvent);
go.on("conn", (c) => {
  const was = state.conn.state;
  state.conn = c;
  if (c.state === "online" && was !== "online") loadFeed(); // 重连后补一次全量，避免漏掉断开期间的变化
  else render();
});
go.on("quiet", (q) => { state.quiet = q; render(); });
go.on("focusInput", () => {
  if ($("bubble").classList.contains("hidden")) {
    state.panelOpen = true;
    render();
    setTimeout(() => $("p-input").focus(), 30);
  } else {
    $("b-input").focus();
  }
});

(async () => {
  try { state.conn = await go.call("Connection"); } catch {}
  try { state.quiet = await go.call("IsQuiet"); } catch {}
  try {
    const meta = JSON.parse(await go.call("Meta"));
    if (meta.assistant_name) state.name = meta.assistant_name;
  } catch {}
  await loadFeed();
  state.booted = true;
  render();
})();

// ---------- 演示模式（浏览器直接打开 index.html） ----------
function demoBackend() {
  const now = Date.now();
  const iso = (m) => new Date(now - m * 60000).toISOString();
  const feed = {
    contract: "app.v1",
    status: { waiting: 2, running: 1 },
    items: [
      { type: "card", id: "proposal:demo-1", at: iso(3), card: {
        schema: "app.card.v1", id: "proposal:demo-1", kind: "decide", tone: "wait", label: "要你定 · 任务", intent: "task",
        subject_ref: { type: "action_proposal", id: "demo-1" }, headline: "把 AI Ad Maker 新提交部署到 DEV",
        source: "晓菲 · 钉钉", body: "晓菲在单聊里请你把 ef8e6a2 合到 dev 并部署。我来合并部署，弄完回她。",
        risk: "low", primary: { label: "同意", decision: "approve" },
        secondary: [{ label: "改一下", decision: "request_changes" }, { label: "不用", decision: "reject" }], updated_at: iso(3) } },
      { type: "card", id: "proposal:inbox-completion-reply:issue:1", at: iso(1), card: {
        schema: "app.card.v1", id: "proposal:inbox-completion-reply:issue:1", kind: "decide", tone: "wait", label: "要你定 · 回复", intent: "reply",
        subject_ref: { type: "action_proposal", id: "x" }, headline: "告诉孟浩 #1257 已经做完", source: "孟浩 · 钉钉",
        body: "你推的 b9b7abe 已部署到 Dev，三个模板页都能打开；工作台在 Dev 暂不可用，可能要等后端更新。", risk: "low",
        primary: { label: "发送", decision: "approve" }, secondary: [{ label: "改一下", decision: "request_changes" }, { label: "不用", decision: "reject" }], updated_at: iso(1) } },
    ],
  };
  const listeners = {};
  setTimeout(() => listeners.conn?.({ state: "online", message: "" }), 300);
  return {
    on: (name, fn) => { listeners[name] = fn; },
    call: async (method, ...args) => {
      if (method === "Feed") return JSON.stringify(feed);
      if (method === "Meta") return JSON.stringify({ assistant_name: "玄武" });
      if (method === "Connection") return { state: "online", message: "" };
      if (method === "IsQuiet") return false;
      if (method === "PetPosition") return { X: 0, Y: 0 };
      if (method === "NativeDrag") return false;
      if (method === "MovePet" || method === "CurrentLayout") return { below: false, right: false };
      if (method === "Decide") { feed.items = feed.items.filter((it) => it.card?.id !== args[0]); listeners.hub?.(JSON.stringify({ type: "feed.remove", id: args[0] })); return null; }
      return null;
    },
  };
}
