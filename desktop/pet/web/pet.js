// 玄武桌宠（为玄武专属设计的悬浮交互）：
// - 无事安静待机；有「要你定」的事自动弹出毛玻璃提问气泡（一键快捷回复 + 下方直接可回一句）；
// - 平时点宠物只弹出极简圆药丸输入框，绝不莫名其妙弹旧消息或假问候；
// - 发话后只展示这一轮的实时流式回复，想翻旧对话点「记录」再看。
"use strict";

const $ = (id) => document.getElementById(id);
const demo = typeof window.mygo === "undefined";
const go = demo ? demoBackend() : {
  call: (method, ...args) => window.mygo.call("Pet." + method, ...args),
  on: (name, fn) => window.mygo.on(name, fn),
};

const SKINS = [
  { id: "turtle-cyber", name: "玄武机甲龟", desc: "黑曜石机甲壳 + 发光墨青笑眼面罩", src: "pets/turtle-cyber.png" },
  { id: "turtle-pixel", name: "像素小龟", desc: "复古粗黑像素描边，亮青高对比度", src: "pets/turtle-pixel.png" },
  { id: "turtle-chibi", name: "贴纸小龟", desc: "圆润立体厚涂贴纸风，大眼萌系", src: "pets/turtle-chibi.png" },
  { id: "cat-pixel", name: "像素玄猫", desc: "黑曜石小黑猫，发光墨青大眼守护", src: "pets/cat-pixel.png" },
  { id: "terminal-bot", name: "迷你终端", desc: "暖白复古小电视，发光青色颜文字", src: "pets/terminal-bot.png" },
  { id: "spirit-ghost", name: "耳机幽灵", desc: "高明度纯白悬浮小灵，深色壁纸最亮眼", src: "pets/spirit-ghost.png" },
];

const state = {
  name: "玄武",
  host: "",
  skin: SKINS[0].id,
  previewSkin: null,
  roaming: true,
  hovering: false,
  roamPausedSent: null,
  approaching: false,
  items: new Map(),
  status: { waiting: 0, running: 0 },
  conn: { state: "connecting", message: "" },
  quiet: false,

  // 界面状态（干净互斥，绝不乱弹旧消息）
  dockOpen: false,       // 底部输入胶囊是否打开
  toolsOpen: false,      // 轻量状态/设置条（记录 / 巡游 / 换宠 / 网页）
  skinOpen: false,       // 换宠浮层
  historyOpen: false,    // 用户主动点了「记录」查看历史

  cursor: null,          // 当前聚焦的待定卡片 id
  switchOpenFor: null,   // 哪个待定卡展开了「换个会话」
  sessions: new Map(),   // 会话卡对应的会话详情（原文、能否直接续聊）：id → { key, loading, data, error }
  rawOpenFor: null,      // 哪张会话卡展开了原文
  askXuanwuFor: null,    // 哪张会话卡改成「问玄武」（默认直接回原会话）
  dismissed: new Set(),  // 手动收起过的卡片（id@updated_at）

  // 仅限本次会话里主动触发的回复 / 通知，不回显启动前的陈旧聊天
  lastPrompt: "",
  waitingReply: false,
  activeReplyId: null,   // 本次新收到的玄武回复 id
  notice: null,          // 临时提示（办完了 / 已执行）
  errors: new Map(),
  booted: false,
  busy: false,
  attachments: [],
  attachmentMessage: "",
};

let noticeTimer = 0;

const isSkill = (card) => card.subject_ref?.type === "skill_candidate";
// 后端对收件箱提案（inbox:/proposal:）、动作（action:）、待办（todo:）和工程卡（work:，非审核）的 reject 要求传 reason。
const rejectNeedsReason = (card) => !isSkill(card) && !card.review_kind && (
  card.id.startsWith("inbox:")
  || card.id.startsWith("proposal:")
  || card.id.startsWith("action:")
  || card.id.startsWith("todo:")
  || card.id.startsWith("work:")
);
const sessionIdOf = (card) => (card?.subject_ref?.type === "agent_session" ? String(card.subject_ref.id || "") : "");
const agentOf = (card) => sessionIdOf(card).split(":")[0] || "会话";
const isSwitchChoice = (c) => typeof c?.id === "string" && c.id.startsWith("continue:");
const dismissKey = (card) => card.id + "@" + card.updated_at;

function normalizeHost(name) {
  return String(name || "").trim().toLowerCase().replace(/\.local\.?$/, "");
}

// 如果卡片是本机上的 Codex 外部会话，返回其 threadId，方便直接用 codex:// 在 Codex App 中打开。
function localCodexThreadId(card) {
  if (card?.subject_ref?.type !== "agent_session") return "";
  const id = String(card.subject_ref.id || "");
  if (!id.toLowerCase().startsWith("codex:")) return "";
  const threadId = id.slice(id.indexOf(":") + 1).trim();
  if (!threadId || !state.host) return "";
  const parts = String(card.source || "").split(" · ").map((s) => s.trim()).filter(Boolean);
  const machine = parts.length ? parts[parts.length - 1] : "";
  if (!machine || normalizeHost(machine) !== normalizeHost(state.host)) return "";
  return threadId;
}

// 加急授权卡：续聊进你会话后 agent 弹的原生授权，或玄武任务里 agent 的权限请求。到点 agent 自动拒绝。
const isUrgentApproval = (card) => card?.kind === "decide" && (card.intent === "session_approval" || card.subject_ref?.type === "run");

function urgentCards() {
  const now = Date.now();
  return [...state.items.values()]
    .filter((it) => it.type === "card" && isUrgentApproval(it.card) && !state.dismissed.has(dismissKey(it.card)))
    .map((it) => it.card)
    .filter((card) => !card.expires_at || Date.parse(card.expires_at) > now)
    // 最快作废的排最前；没有期限的排后面。
    .sort((a, b) => (a.expires_at || "9").localeCompare(b.expires_at || "9"));
}

function bubbleWorthy(card) {
  if (card.kind !== "decide") return false;
  if (isUrgentApproval(card)) return false;
  if (card.intent === "reply" && !card.id.startsWith("proposal:inbox-completion-reply")) return false;
  return true;
}

function pendingCards() {
  return [...state.items.values()]
    .filter((it) => it.type === "card" && bubbleWorthy(it.card))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((it) => it.card);
}

function recentMessages(limit = 12) {
  return [...state.items.values()]
    .filter((it) => it.type === "message" && (it.text || "").trim())
    .sort((a, b) => (a.at || "").localeCompare(b.at || ""))
    .slice(-limit);
}

// 当前应当弹出显示的待定卡片（未被手动收起）
function visiblePendingCard(cards = pendingCards()) {
  if (!cards.length) return null;
  const cur = cards.find((c) => c.id === state.cursor && !state.dismissed.has(dismissKey(c)));
  if (cur) return cur;
  return cards.find((c) => !state.dismissed.has(dismissKey(c))) || null;
}

// ---------- 皮肤与巡游 ----------
function applySkin(id, { bounce = false } = {}) {
  const skin = SKINS.find((s) => s.id === id) || SKINS[0];
  state.skin = skin.id;
  $("pet").dataset.skin = skin.id;
  updatePose();
  renderSkinPop();
  if (bounce) nod();
}

function updatePreviewCard() {
  const box = $("skin-pop");
  if (!box || box.classList.contains("hidden")) return;
  const s = SKINS.find((x) => x.id === (state.previewSkin || state.skin)) || SKINS[0];
  const img = box.querySelector(".skin-stage img");
  if (img) { img.src = s.src; img.alt = s.name; }
  const title = box.querySelector(".skin-title");
  if (title) title.textContent = s.name;
  const desc = box.querySelector(".skin-desc");
  if (desc) desc.textContent = s.desc;
  const badge = box.querySelector(".skin-badge");
  if (badge) badge.textContent = s.id === state.skin ? "● 当前形象" : "点一下立刻换上";
}

function renderSkinPop() {
  const box = $("skin-pop");
  if (!box) return;
  box.classList.toggle("hidden", !state.skinOpen);
  if (!state.skinOpen) { state.previewSkin = null; return; }

  const preview = document.createElement("div");
  preview.className = "skin-preview";
  const stage = document.createElement("div");
  stage.className = "skin-stage";
  stage.append(document.createElement("img"));
  const info = document.createElement("div");
  info.className = "skin-info";
  for (const cls of ["skin-title", "skin-desc", "skin-badge"]) {
    const d = document.createElement("div");
    d.className = cls;
    info.append(d);
  }
  preview.append(stage, info);

  const grid = document.createElement("div");
  grid.className = "skin-grid";
  grid.onmouseleave = () => { state.previewSkin = null; updatePreviewCard(); };
  grid.append(...SKINS.map((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "skin-option" + (s.id === state.skin ? " selected" : "");
    const img = document.createElement("img");
    img.src = s.src;
    img.alt = s.name;
    const label = document.createElement("span");
    label.textContent = s.name;
    b.append(img, label);
    b.onmouseenter = () => { state.previewSkin = s.id; updatePreviewCard(); };
    b.onclick = async () => {
      applySkin(s.id, { bounce: true });
      await panelAction("skin", "切换形象失败", () => go.call("SetSkin", s.id));
    };
    return b;
  }));

  box.replaceChildren(preview, grid);
  updatePreviewCard();
}

function updatePose() {
  const pet = $("pet");
  const skin = SKINS.find(s => s.id === state.skin) || SKINS[0];
  const working = (state.status.running || 0) > 0 || state.waitingReply;
  const resting = !working && !state.approaching && !pet.classList.contains("walking")
    && !state.dockOpen && !state.hovering && $("bubble").classList.contains("hidden") && $("urgent").classList.contains("hidden");
  pet.dataset.pose = resting ? "rest" : working ? "work" : "awake";
  // 道具只随真实任务状态出现；走路和免打扰时给宠物本体留出空间。
  let activity = "";
  if (state.conn.state === "online" && !state.quiet && !state.approaching && !pet.classList.contains("walking")) {
    const mode = $("bubble").dataset.mode;
    if (mode === "card" || !$("urgent").classList.contains("hidden")) activity = "decision";
    else if (mode === "notice" && state.notice?.completed) activity = "finished";
    else if (state.status.running >= 3) activity = "rush";
    else if (working) activity = "reading";
  }
  pet.dataset.activity = activity;
  const hasRest = skin.id.startsWith("turtle-") || skin.id === "terminal-bot";
  const src = resting && hasRest ? skin.src.replace(".png", "-rest.png") : skin.src;
  const img = $("pet-img");
  if (img.getAttribute("src") !== src) img.src = src;
  img.alt = skin.name;
}

function canApproach() {
  return !demo && !state.quiet && !state.dockOpen && !state.skinOpen && !drag && !state.hovering
    && state.conn.state === "online";
}

async function approachForMessage() {
  if (state.approaching || !canApproach() || !$("bubble").classList.contains("hidden")) return;
  state.approaching = true;
  const pet = $("pet");
  try {
    state.roamPausedSent = true;
    await go.call("SetRoamPaused", true);
    const start = performance.now();
    while (canApproach() && performance.now() - start < 4800) {
      const secondsLeft = 2.8 - (performance.now() - start) / 1000;
      const step = await go.call("StepTowardCursor", secondsLeft);
      if (step.arrived) break;
      pet.classList.add("approaching");
      pet.classList.toggle("approach-left", step.left);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  } catch {
    // 桌面环境无法定位鼠标时，仍在原处显示消息。
  } finally {
    state.approaching = false;
    pet.classList.remove("approaching", "approach-left");
    render();
  }
}

function syncRoamPause() {
  const bubbleVisible = !$("bubble").classList.contains("hidden");
  const paused = state.approaching || state.dockOpen || bubbleVisible || !$("error-bar").classList.contains("hidden") || state.skinOpen || !!drag || state.hovering;
  if (state.roamPausedSent === paused) return;
  state.roamPausedSent = paused;
  go.call("SetRoamPaused", paused).catch(() => {});
}

// ---------- Markdown ----------
function markdown(text) {
  const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const inline = (t) => esc(t)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(text || "").split("\n")) {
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
  pet.classList.toggle("news", (cards.length > 0 || urgentCards().length > 0) && state.conn.state === "online");
  pet.classList.toggle("working", (state.status.running || 0) > 0 || state.waitingReply);
  for (const s of ["away", "error", "connecting"]) pet.classList.toggle(s, state.conn.state === s);

  const badge = $("badge");
  badge.textContent = cards.length > 9 ? "9+" : String(cards.length);
  badge.classList.toggle("hidden", cards.length === 0);

  const pending = state.quiet ? null : visiblePendingCard(cards);
  if (pending && state.cursor !== pending.id) {
    state.cursor = pending.id;
    state.switchOpenFor = null;
  }

  const activeReply = state.activeReplyId ? state.items.get(state.activeReplyId) : null;

  // 决定气泡显示什么（严格按优先级，没有新事时彻底安静）：
  // 1. 正在思考 / 本轮刚收到的回复
  // 2. 用户主动点了「记录」
  // 3. 临时完成提示（办完了 / 已处理）
  // 4. 待你拍板的卡片（玄武主动来问你）
  let mode = "none";
  if (state.waitingReply) mode = "thinking";
  else if (state.historyOpen) mode = "history";
  else if (activeReply?.type === "message" && activeReply.text) mode = "reply";
  else if (state.notice) mode = "notice";
  else if (pending) mode = "card";

  // 加急授权单独弹出并占住气泡的位置（窗口装不下两块）；答完气泡再回来。
  const urgent = urgentCards();
  renderUrgent(urgent);
  if (urgent.length && mode !== "thinking") mode = "none";

  if (state.approaching && canApproach()) mode = "none";
  const bubble = $("bubble");
  bubble.dataset.mode = mode;
  bubble.classList.toggle("hidden", mode === "none");
  if (mode !== "none") renderBubble(mode, { pending, cards, activeReply });
  renderErrorBar(cards);

  // 有待定卡冒泡或刚展开对话时，输入胶囊同步就绪（不需要再多点一次编辑按钮）
  const showDock = state.dockOpen || mode === "card" || mode === "thinking" || mode === "reply" || mode === "history";
  $("dock").classList.toggle("hidden", !showDock);
  $("tools-bar").classList.toggle("hidden", !showDock || !state.toolsOpen);
  $("i-menu").classList.toggle("active", state.toolsOpen || state.skinOpen);

  // 轻量状态文字
  const connLabel = { online: "在线", away: "离开了", connecting: "连接中", error: "没连上" }[state.conn.state] || "";
  const statusParts = [state.name + " · " + connLabel];
  if (cards.length) statusParts.push(`${cards.length} 待定`);
  if (state.status.running) statusParts.push(`${state.status.running} 在跑`);
  $("t-status").textContent = statusParts.join(" · ");
  $("t-history").classList.toggle("active", state.historyOpen);
  $("t-roam").textContent = state.roaming ? "巡游中" : "巡游";
  $("t-roam").classList.toggle("active", state.roaming);
  $("t-skin").classList.toggle("active", state.skinOpen);

  // 输入框提示贴合当前语境
  const input = $("i-text");
  if (state.attachments.length) input.placeholder = "让玄武怎么处理附件？";
  else if (mode === "card" && pending) {
    input.placeholder = directReplyTarget(pending)
      ? `直接回 ${agentOf(pending)}，它接着干…`
      : pending.intent === "reply"
        ? "改草稿，或说「好」直接发…"
        : sessionIdOf(pending) ? `跟${state.name}说这件事…` : "直接回一句，或点上面选项…";
  } else {
    input.placeholder = `跟${state.name}说点什么…`;
  }
  $("i-send").disabled = state.busy || (!input.value.trim() && !state.attachments.length);
  renderAttachments();

  updatePose();
  renderSkinPop();
  syncRoamPause();
  queueRegions();
}

function renderBubble(mode, { pending, cards, activeReply }) {
  const el = $("bubble");
  const nodes = [];

  if (mode === "thinking") {
    nodes.push(makeTopBar("ask", state.name, "正在处理", { onClose: collapseAll }));
    if (state.lastPrompt) {
      const q = document.createElement("h3");
      q.className = "b-title";
      q.textContent = state.lastPrompt;
      nodes.push(q);
    }
    const th = document.createElement("div");
    th.className = "b-thinking";
    th.textContent = "正在思考…";
    nodes.push(th);
    el.replaceChildren(...nodes);
    return;
  }

  if (mode === "reply") {
    nodes.push(makeTopBar("ok", state.name, "", {
      onClose: () => {
        state.activeReplyId = null;
        if (!visiblePendingCard()) state.dockOpen = false;
        render();
      },
    }));
    if (state.lastPrompt) {
      const q = document.createElement("h3");
      q.className = "b-title";
      q.textContent = state.lastPrompt;
      nodes.push(q);
    }
    const body = document.createElement("div");
    body.className = "b-body";
    body.innerHTML = markdown(activeReply.text);
    nodes.push(body);
    el.replaceChildren(...nodes);
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    return;
  }

  if (mode === "history") {
    nodes.push(makeTopBar("ok", "最近对话", "", {
      onClose: () => { state.historyOpen = false; render(); },
    }));
    const msgs = recentMessages(10);
    if (!msgs.length) {
      const empty = document.createElement("div");
      empty.className = "b-meta";
      empty.textContent = "还没有对话记录。";
      nodes.push(empty);
    } else {
      const list = document.createElement("div");
      list.className = "hist";
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        const item = document.createElement("div");
        item.className = "hist-item";
        if (m.role === "user") {
          const q = document.createElement("div");
          q.className = "hist-q";
          q.textContent = m.text;
          item.append(q);
          if (msgs[i + 1]?.role === "xuanwu") {
            const a = document.createElement("div");
            a.className = "hist-a";
            a.innerHTML = markdown(msgs[++i].text);
            item.append(a);
          }
        } else {
          const a = document.createElement("div");
          a.className = "hist-a";
          a.innerHTML = markdown(m.text);
          item.append(a);
        }
        list.append(item);
      }
      nodes.push(list);
    }
    el.replaceChildren(...nodes);
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    return;
  }

  if (mode === "notice") {
    nodes.push(makeTopBar(state.notice.ok === false ? "err" : "ok", state.notice.title, "", {
      onClose: () => { state.notice = null; render(); },
    }));
    if (state.notice.body) {
      const body = document.createElement("div");
      body.className = "b-body";
      body.innerHTML = markdown(state.notice.body);
      nodes.push(body);
    }
    el.replaceChildren(...nodes);
    return;
  }

  // mode === "card"：待你拍板的事（一键快捷回复）
  const idx = cards.findIndex((c) => c.id === pending.id);
  nodes.push(makeTopBar("ask", pending.label || "要你定", pending.source || "", {
    nav: cards.length > 1 ? { index: idx, total: cards.length } : null,
    onClose: () => {
      state.dismissed.add(dismissKey(pending));
      state.cursor = null;
      state.dockOpen = false;
      state.toolsOpen = false;
      state.skinOpen = false;
      render();
    },
  }));

  const title = document.createElement("h3");
  title.className = "b-title";
  title.textContent = pending.headline;
  nodes.push(title);

  const replied = (pending.facts || []).find((f) => f.key === "you_replied");
  if (replied) {
    const note = document.createElement("div");
    note.className = "b-note";
    note.textContent = `你已经回过：「${replied.value}」。这件还要我办吗？`;
    nodes.push(note);
  }

  const bodyText = (pending.body || "").trim();
  if (bodyText) {
    if (pending.intent === "reply") {
      const draft = document.createElement("div");
      draft.className = "b-draft";
      draft.textContent = bodyText;
      nodes.push(draft);
    } else {
      const body = document.createElement("div");
      body.className = "b-body";
      body.innerHTML = markdown(bodyText);
      nodes.push(body);
    }
  }

  const session = sessionIdOf(pending) ? sessionInfo(pending) : null;
  if (session) {
    const raw = lastAgentText(session);
    if (raw && state.rawOpenFor === pending.id) {
      const box = document.createElement("div");
      box.className = "b-body b-raw";
      box.innerHTML = markdown(raw);
      nodes.push(box);
    }
    const cont = session.data?.continuation;
    if (cont?.can_reply === false) {
      const note = document.createElement("div");
      note.className = "b-meta";
      note.textContent = `没法直接回${agentOf(pending)}：${cont.reason || "中心没说原因"}。下面说的话交给${state.name}。`;
      nodes.push(note);
    }
  }

  const metaParts = [
    ...(pending.evidence || []).filter((e) => e?.text).map((e) => `${e.label ? e.label + "：" : ""}${e.text}`),
    ...(pending.facts || []).filter((f) => f.key !== "you_replied" && f.value).map((f) => `${f.label}：${f.value}`),
  ];
  if (metaParts.length) {
    const meta = document.createElement("div");
    meta.className = "b-meta";
    meta.textContent = metaParts.join(" · ");
    nodes.push(meta);
  }

  const chips = document.createElement("div");
  chips.className = "chips";
  const choices = Array.isArray(pending.choices) ? pending.choices : [];

  if (choices.length) {
    const mainChoices = choices.filter((c) => !isSwitchChoice(c));
    const switchChoices = choices.filter((c) => isSwitchChoice(c));
    const defId = pending.default_choice || mainChoices[0]?.id;
    for (const c of mainChoices) {
      const btn = makeChip(c.label, { primary: c.id === defId, detail: c.detail });
      btn.onclick = () => decideCard(pending, pending.primary?.decision || "approve", { choiceId: c.id, okTitle: c.label });
      chips.append(btn);
    }
    if (switchChoices.length) {
      const toggle = makeChip(state.switchOpenFor === pending.id ? "收起 ▴" : "换个会话 ▾");
      toggle.onclick = () => {
        state.switchOpenFor = state.switchOpenFor === pending.id ? null : pending.id;
        render();
      };
      chips.append(toggle);
    }
    nodes.push(chips);

    if (switchChoices.length && state.switchOpenFor === pending.id) {
      const sw = document.createElement("div");
      sw.className = "switch-list";
      for (const c of switchChoices) {
        const btn = makeChip(c.label);
        btn.onclick = () => decideCard(pending, pending.primary?.decision || "approve", { choiceId: c.id, okTitle: c.label });
        sw.append(btn);
      }
      nodes.push(sw);
    }
  } else {
    const localCodexId = localCodexThreadId(pending);
    if (localCodexId) {
      const btn = makeChip("在 Codex 中打开", { primary: true });
      btn.onclick = () => panelAction("open", "打开会话失败", () =>
        go.call("OpenCodexSession", localCodexId).catch(() => go.call("OpenWeb", webFragment(pending))));
      chips.append(btn);
      if (pending.primary_navigation) {
        const webBtn = makeChip("网页看");
        webBtn.onclick = () => openWeb(pending);
        chips.append(webBtn);
      }
    } else if (pending.primary_navigation) {
      const btn = makeChip(pending.primary_navigation.label || "进去看看", { primary: true });
      btn.onclick = () => openWeb(pending);
      chips.append(btn);
    }
    if (pending.primary) {
      const label = replied ? "还要办" : pending.primary.label;
      const btn = makeChip(label, { primary: !replied && !pending.primary_navigation && !localCodexId });
      btn.onclick = () => decideCard(pending, pending.primary.decision, { okTitle: label });
      chips.append(btn);
    }
    for (const action of (pending.secondary || [])) {
      if (action.decision === "request_changes") continue;
      if (action.decision === "reject") {
        const label = isSkill(pending) ? "不要了" : (action.label || "不用");
        const btn = makeChip(label, { primary: !!replied });
        btn.onclick = () => {
          // 桌宠气泡走一键直接关闭：已回复过的传 handled，其余传 ignore，避免后端报「请选择不用的原因」。
          const reason = rejectNeedsReason(pending) ? (replied ? "handled" : "ignore") : "";
          decideCard(pending, "reject", { reason, okTitle: label });
        };
        chips.append(btn);
      } else if (action.decision === "snooze") {
        const label = action.label || "稍后";
        const btn = makeChip(label);
        btn.onclick = () => decideCard(pending, "snooze", { okTitle: "稍后再提醒你" });
        chips.append(btn);
      } else if (action.decision === "approve" || action.decision === "approve_always") {
        const label = action.label || "知道了";
        const btn = makeChip(label);
        btn.onclick = () => decideCard(pending, action.decision, { okTitle: label });
        chips.append(btn);
      }
    }
    if (session) {
      if (lastAgentText(session)) {
        const open = state.rawOpenFor === pending.id;
        const btn = makeChip(open ? "收起原文" : "看原文");
        btn.onclick = () => { state.rawOpenFor = open ? null : pending.id; render(); };
        chips.append(btn);
      }
      if (session.data?.continuation?.can_reply !== false) {
        const asking = state.askXuanwuFor === pending.id;
        const btn = makeChip(asking ? `改回直接回 ${agentOf(pending)}` : `改问${state.name}`);
        btn.onclick = () => { state.askXuanwuFor = asking ? null : pending.id; render(); setTimeout(() => $("i-text").focus(), 20); };
        chips.append(btn);
      }
    }
    if (chips.childElementCount) nodes.push(chips);
  }

  if (chips.childElementCount) {
    const hint = document.createElement("div");
    hint.className = "b-meta";
    hint.textContent = "也可在下方直接回复";
    nodes.push(hint);
  }
  el.replaceChildren(...nodes);
}

// ---------- 加急授权 ----------
let urgentTimer = 0;
const countdown = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function renderUrgent(cards) {
  const el = $("urgent");
  clearInterval(urgentTimer);
  urgentTimer = 0;
  const card = cards[0];
  el.classList.toggle("hidden", !card);
  if (!card) return;
  const nodes = [];
  const top = makeTopBar("err", card.label || "要你授权", cards.length > 1 ? `还有 ${cards.length - 1} 条` : "");
  if (card.expires_at) {
    const left = document.createElement("span");
    left.className = "u-left";
    const tick = () => {
      const ms = Date.parse(card.expires_at) - Date.now();
      left.textContent = ms > 0 ? `${countdown(ms)} 后自动拒绝` : "已过期";
      left.classList.toggle("soon", ms < 60_000);
      if (ms <= 0) { clearInterval(urgentTimer); urgentTimer = 0; render(); }
    };
    tick();
    urgentTimer = setInterval(tick, 1000);
    top.append(left);
  }
  nodes.push(top);
  const title = document.createElement("h3");
  title.className = "b-title";
  title.textContent = card.headline;
  nodes.push(title);
  if (card.body) {
    const what = document.createElement("pre");
    what.className = "u-what";
    what.textContent = card.body;
    nodes.push(what);
  }
  if (card.source) {
    const src = document.createElement("div");
    src.className = "b-meta";
    src.textContent = card.source;
    nodes.push(src);
  }
  const chips = document.createElement("div");
  chips.className = "chips u-actions";
  const choices = Array.isArray(card.choices) ? card.choices : [];
  if (choices.length) {
    const defId = card.default_choice || choices[0]?.id;
    for (const c of choices) {
      const btn = makeChip(c.label, { primary: c.id === defId, detail: c.detail });
      if (c.risk === "high") btn.classList.add("risky");
      btn.onclick = () => decideCard(card, card.primary?.decision || "approve", { choiceId: c.id, okTitle: c.label });
      chips.append(btn);
    }
  } else if (card.primary) {
    const btn = makeChip(card.primary.label, { primary: true });
    btn.onclick = () => decideCard(card, card.primary.decision, { okTitle: card.primary.label });
    chips.append(btn);
  }
  for (const action of (card.secondary || [])) {
    if (action.decision !== "reject") continue;
    const btn = makeChip(action.label || "拒绝");
    btn.classList.add("deny");
    btn.onclick = () => decideCard(card, "reject", { okTitle: action.label || "已拒绝" });
    chips.append(btn);
  }
  nodes.push(chips);
  el.replaceChildren(...nodes);
}

function makeTopBar(tone, tag, src, { nav = null, onClose = null } = {}) {
  const top = document.createElement("div");
  top.className = "b-top";
  const dot = document.createElement("span");
  dot.className = "b-dot " + tone;
  const t = document.createElement("span");
  t.className = "b-tag";
  t.textContent = tag;
  top.append(dot, t);
  if (src) {
    const s = document.createElement("span");
    s.className = "b-src";
    s.textContent = "· " + src;
    top.append(s);
  }
  const sp = document.createElement("span");
  sp.className = "b-spacer";
  top.append(sp);
  if (nav) {
    const n = document.createElement("span");
    n.className = "b-nav";
    const prev = document.createElement("button");
    prev.type = "button"; prev.className = "b-icon"; prev.textContent = "‹"; prev.onclick = () => step(-1);
    const pos = document.createElement("span");
    pos.textContent = `${nav.index + 1}/${nav.total}`;
    const next = document.createElement("button");
    next.type = "button"; next.className = "b-icon"; next.textContent = "›"; next.onclick = () => step(1);
    n.append(prev, pos, next);
    top.append(n);
  }
  if (onClose) {
    const x = document.createElement("button");
    x.type = "button"; x.className = "b-icon"; x.textContent = "×"; x.title = "收起"; x.onclick = onClose;
    top.append(x);
  }
  return top;
}

function makeChip(label, { primary = false, detail = "" } = {}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "chip" + (primary ? " primary" : "");
  btn.disabled = state.busy;
  btn.textContent = label;
  if (detail) {
    const d = document.createElement("span");
    d.className = "chip-detail";
    d.textContent = detail;
    btn.append(d);
  }
  return btn;
}

function flashNotice(title, body = "", { ok = true, ms = 5000, completed = false } = {}) {
  clearTimeout(noticeTimer);
  state.notice = { title, body, ok, completed };
  render();
  noticeTimer = setTimeout(() => {
    state.notice = null;
    render();
  }, ms);
}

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
    state.errors.delete("feed");
  } catch (err) {
    reportError("feed", "加载待办失败", err, true);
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

  const isXuanwuMsg = item.type === "message" && item.role === "xuanwu";
  if (state.booted && isXuanwuMsg) {
    const prevText = before?.type === "message" ? (before.text || "") : "";
    const nextText = item.text || "";
    // 只有真正新到达或正在流式更新的回复才展示，不把历史旧消息顶出来
    if (nextText && nextText !== prevText && (state.waitingReply || state.activeReplyId === item.id || !before)) {
      if (!before || !prevText) void approachForMessage();
      state.waitingReply = false;
      state.activeReplyId = item.id;
      state.notice = null;
      render();
      return;
    }
  } else if (state.booted && item.type === "card" && item.card.kind === "delivered" && (!before || before.card?.kind !== "delivered")) {
    if (state.quiet) { render(); return; }
    void approachForMessage();
    nod();
    const facts = (item.card.facts || []).map((f) => f.value);
    flashNotice("办完了 · " + (item.card.headline || ""), [item.card.body, ...facts].filter(Boolean).join("\n").slice(0, 300), { ok: true, ms: 8000, completed: true });
    return;
  } else if (state.booted && !before && item.type === "brief") {
    if (state.quiet) { render(); return; }
    void approachForMessage();
    flashNotice(item.title || "简报", item.summary || "", { ok: true, ms: 10000 });
    return;
  }

  if (state.booted && item.type === "card" && isUrgentApproval(item.card) && before?.card?.id !== item.card.id) {
    // 新的授权请求：走到你跟前、点头，再发一条系统通知，免得窗口被挡住时错过。
    void approachForMessage();
    nod();
    go.call("Alert", item.card.label || "要你授权", [item.card.headline, item.card.body].filter(Boolean).join("\n").slice(0, 240)).catch(() => {});
  }
  if (state.booted && item.type === "card" && bubbleWorthy(item.card) && (!before?.card || !bubbleWorthy(before.card))) void approachForMessage();
  render();
}

const errorText = (err) => (err && (err.message || String(err))) || "出错了";

// 同类错误保留最新原因；后台重连重复报错时，尊重用户已关闭的提示。
function reportError(key, label, err, background = false) {
  const detail = errorText(err);
  if (background && state.errors.get(key)?.detail === detail) return;
  let reason = detail;
  if (/^(连不上玄武中心|还没连上玄武中心)/.test(detail)) reason = "连不上玄武中心";
  else if (detail === "中心返回 HTTP 403") reason = "没有操作权限";
  state.errors.delete(key);
  state.errors.set(key, { detail, message: label ? label + "：" + reason : reason });
}

function renderErrorBar(cards) {
  const bar = $("error-bar");
  const text = $("error-text");
  // 待定事项也可能在手机或网页上办完，同时收起它的旧错误。
  for (const key of state.errors.keys()) {
    if (key.startsWith("card:") && !cards.some(card => card.id === key.slice(5))) state.errors.delete(key);
    if (key.startsWith("session:") && !cards.some(card => sessionIdOf(card) === key.slice(8))) state.errors.delete(key);
  }
  const current = [...state.errors.values()].reverse().find(error => !error.dismissed);
  bar.classList.toggle("hidden", !current);
  if (!current) return;
  if (text.textContent !== current.message) text.textContent = current.message;
  text.title = current.detail;
  $("error-close").onclick = () => {
    current.dismissed = true;
    render();
  };
}

async function panelAction(key, label, act) {
  try {
    await act();
    state.errors.delete(key);
  } catch (err) {
    reportError(key, label, err);
  }
  render();
}

function openWeb(card) {
  return panelAction("open", "打开网页失败", () => go.call("OpenWeb", webFragment(card)));
}

function updateConnection(c) {
  state.conn = c;
  if (c.state === "error") reportError("connection", "", c.message || "连不上玄武中心", true);
  else if (c.state === "online") state.errors.delete("connection");
}

// ---------- 交互动作 ----------
const APPROVE_WORDS = /^(好|好的|好啊|行|可以|ok|okay|嗯|同意|去吧|干吧|发吧|就这样)[。.!！~～]*$/i;

async function decideCard(card, decision, { reason = "", instruction = "", choiceId = "", okTitle = "已处理" } = {}) {
  state.busy = true;
  render();
  try {
    await go.call("Decide", card.id, decision, card.updated_at, reason, instruction, choiceId);
    state.errors.delete("card:" + card.id);
    state.dismissed.add(dismissKey(card));
    state.switchOpenFor = null;
    state.cursor = null;
    nod();
    flashNotice(okTitle, card.headline, { ok: true, ms: 3000 });
    return true;
  } catch (err) {
    reportError("card:" + card.id, "处理失败", err);
    return false;
  } finally {
    state.busy = false;
    render();
  }
}

// ---------- 你自己开的会话：直接续聊，不经过玄武 ----------
// 会话卡对应的会话详情；卡片更新（updated_at 变了）就重新取一次。
function sessionInfo(card) {
  const id = sessionIdOf(card);
  if (!id) return null;
  const key = card.updated_at || "";
  const cur = state.sessions.get(id);
  if (cur && cur.key === key) return cur;
  const entry = { key, loading: true, data: cur?.data || null };
  state.sessions.set(id, entry);
  go.call("Session", id).then((raw) => {
    entry.data = JSON.parse(raw);
    if (state.sessions.get(id) === entry) state.errors.delete("session:" + id);
  }).catch((err) => {
    if (state.sessions.get(id) === entry) reportError("session:" + id, "加载会话失败", err, true);
  }).finally(() => {
    entry.loading = false;
    if (state.sessions.get(id) === entry) render();
  });
  return entry;
}

// 输入框这句话是不是直接回原会话：会话卡、能续聊（还没取到也先试，中心会说明原因）、没改成问玄武。
function directReplyTarget(card) {
  const id = sessionIdOf(card);
  if (!id || state.askXuanwuFor === card.id) return "";
  const info = state.sessions.get(id);
  if (info?.data?.continuation && info.data.continuation.can_reply === false) return "";
  return id;
}

function lastAgentText(info) {
  const turns = Array.isArray(info?.data?.turns) ? info.data.turns : [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const text = String(turns[i]?.assistant || "").trim();
    if (text) return text;
  }
  return "";
}

const newMessageId = () => "pet-" + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

async function replySession(card, sessionId, text) {
  const input = $("i-text");
  state.busy = true;
  render();
  try {
    const msg = JSON.parse(await go.call("ReplySession", sessionId, text, newMessageId()));
    if (msg?.status === "failed") throw new Error(msg.reason || "会话没接住这句话");
    if (input.value.trim() === text) input.value = "";
    state.errors.delete("card:" + card.id);
    state.dismissed.add(dismissKey(card));
    state.cursor = null;
    state.rawOpenFor = null;
    state.dockOpen = false;
    nod();
    const queued = msg?.status === "sending" && msg.reason;
    flashNotice(queued ? `排上了 · ${agentOf(card)}` : `已交给 ${agentOf(card)}，它接着干`, queued ? msg.reason : card.headline, { ok: true, ms: 4000 });
  } catch (err) {
    reportError("card:" + card.id, "没发进会话", err);
  } finally {
    state.busy = false;
    render();
  }
}

function step(delta) {
  const cards = pendingCards();
  if (!cards.length) return;
  const i = Math.max(0, cards.findIndex((c) => c.id === state.cursor));
  const next = cards[(i + delta + cards.length) % cards.length];
  state.dismissed.delete(dismissKey(next));
  state.cursor = next.id;
  state.switchOpenFor = null;
  render();
}

function webFragment(card) {
  if (card?.subject_ref?.type === "agent_session") return "#/runs?externalSessionId=" + encodeURIComponent(card.subject_ref.id);
  return "#/inbox";
}

function collapseAll() {
  const pending = visiblePendingCard();
  if (pending) state.dismissed.add(dismissKey(pending));
  state.dockOpen = false;
  state.toolsOpen = false;
  state.skinOpen = false;
  state.historyOpen = false;
  state.activeReplyId = null;
  state.waitingReply = false;
  state.notice = null;
  render();
}

$("i-text").addEventListener("input", () => {
  $("i-send").disabled = state.busy || (!$("i-text").value.trim() && !state.attachments.length);
});

const imageFile = /\.(png|jpe?g|gif|webp)$/i;
const textFile = /\.(txt|md|markdown|csv|tsv|log|json|jsonl|ya?ml|toml|ini|xml|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|kts|swift|dart|c|h|cc|cpp|hpp|sh|bash|zsh|sql|graphql|proto|gradle|properties|conf|cfg)$/i;

function renderAttachments() {
  const box = $("attachments");
  box.replaceChildren();
  box.classList.toggle("hidden", !state.attachments.length && !state.attachmentMessage);
  for (const entry of state.attachments) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = entry.file.name + " ×";
    button.title = "移除 " + entry.file.name;
    button.disabled = state.busy;
    button.onclick = () => {
      state.attachments = state.attachments.filter(e => e !== entry);
      state.attachmentMessage = "";
      render();
    };
    box.append(button);
  }
  if (state.attachmentMessage) box.append(document.createTextNode(state.attachmentMessage));
}

document.addEventListener("dragover", e => {
  if (e.dataTransfer.types.includes("Files")) e.preventDefault();
});
document.addEventListener("drop", e => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  if (state.busy) return;
  state.dockOpen = true;
  const rejected = [];
  let total = state.attachments.reduce((n, a) => n + (textFile.test(a.file.name) ? a.file.size : 0), 0);
  for (const file of e.dataTransfer.files) {
    const image = imageFile.test(file.name);
    let error = "";
    if (!image && !textFile.test(file.name)) error = "暂不支持这种文件";
    else if (!file.size) error = "文件为空";
    else if (state.attachments.length >= 10) error = "每条消息最多 10 个附件";
    else if (file.size > (image ? 10 * 1024 * 1024 : 100 * 1024)) error = image ? "图片上限 10 MiB" : "文本上限 100 KiB";
    else if (!image && total + file.size > 400 * 1024) error = "文本合计上限 400 KiB";
    if (error) { rejected.push(file.name + "：" + error); continue; }
    if (!image) total += file.size;
    state.attachments.push({file, id: ""});
  }
  if (rejected.length) reportError("drop", "", rejected.join("；"));
  else state.errors.delete("drop");
  render();
  $("i-text").focus();
});

async function uploadDraft(entry) {
  if (entry.id) return entry.id;
  const source = window.mygo.source();
  const uploaded = go.call("UploadAttachment", entry.file.name, entry.file.size, source);
  // 上传端可能先返回错误，同时观察读文件和中心响应。
  const send = async () => {
    try {
      for (let offset = 0; offset < entry.file.size; offset += 32768) {
        const bytes = new Uint8Array(await entry.file.slice(offset, offset + 32768).arrayBuffer());
        await source.send(btoa(String.fromCharCode(...bytes)));
      }
    } finally { source.close(); }
  };
  [entry.id] = await Promise.all([uploaded, send()]);
  return entry.id;
}

$("input-pill").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("i-text");
  const text = input.value.trim();
  const attached = state.attachments.length > 0;
  if ((!text && !attached) || state.busy) return;
  const card = attached ? null : visiblePendingCard();

  const sessionTarget = card ? directReplyTarget(card) : "";
  if (sessionTarget) {
    await replySession(card, sessionTarget, text);
    return;
  }

  if (card && APPROVE_WORDS.test(text) && card.primary?.decision === "approve") {
    const choiceId = Array.isArray(card.choices) && card.choices.length
      ? (card.default_choice || card.choices[0].id)
      : "";
    if (await decideCard(card, "approve", { choiceId, okTitle: "好，交给我了" }) && input.value.trim() === text) {
      input.value = "";
      render();
    }
    return;
  }
  if (card && (card.intent === "reply" || isSkill(card)) && (card.secondary || []).some((a) => a.decision === "request_changes")) {
    if (await decideCard(card, "request_changes", { instruction: text, okTitle: "我照这个改一下" }) && input.value.trim() === text) {
      input.value = "";
      render();
    }
    return;
  }

  state.busy = true;
  if (attached) { state.attachmentMessage = "正在发送附件…"; input.disabled = true; }
  state.lastPrompt = text;
  state.waitingReply = true;
  state.activeReplyId = null;
  state.historyOpen = false;
  state.toolsOpen = false;
  state.skinOpen = false;
  state.notice = null;
  state.dockOpen = true;
  render();

  try {
    if (attached) {
      const ids = [];
      for (const entry of state.attachments) ids.push(await uploadDraft(entry));
      await go.call("SayWithAttachments", text, ids);
      state.attachments = [];
    } else await go.call("Say", text, card ? card.id : "", card ? card.updated_at : "");
    if (input.value.trim() === text) input.value = "";
    state.errors.delete("send");
  } catch (err) {
    state.waitingReply = false;
    reportError("send", "没发出去", err);
  } finally {
    state.busy = false;
    if (attached) { input.disabled = false; state.attachmentMessage = ""; }
    render();
  }
};

$("i-menu").onclick = () => {
  state.toolsOpen = !state.toolsOpen;
  if (!state.toolsOpen) state.skinOpen = false;
  render();
};
$("t-history").onclick = () => {
  state.historyOpen = !state.historyOpen;
  state.activeReplyId = null;
  state.notice = null;
  render();
};
$("t-roam").onclick = async () => {
  await panelAction("roam", "切换巡游失败", async () => {
    state.roaming = await go.call("SetRoaming", !state.roaming);
  });
};
$("t-skin").onclick = () => {
  state.skinOpen = !state.skinOpen;
  render();
};
$("t-web").onclick = () => {
  state.toolsOpen = false;
  render();
  openWeb(visiblePendingCard());
};

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") collapseAll();
});

// ---------- 拖动与点击 ----------
let drag = null;
$("pet").addEventListener("mouseenter", () => { state.hovering = true; syncRoamPause(); updatePose(); });
$("pet").addEventListener("mouseleave", () => { state.hovering = false; syncRoamPause(); updatePose(); });
$("pet").addEventListener("mousedown", async (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const start = { sx: e.screenX, sy: e.screenY, moved: false, win: null, pending: false, next: null };
  drag = start;
  syncRoamPause();
  try { start.win = await go.call("PetPosition"); } catch { start.win = { X: 0, Y: 0 }; }
});
let nativeDrag = false;
go.call("NativeDrag").then((v) => { nativeDrag = !!v; $("pet").classList.toggle("native-drag", nativeDrag); }, () => {});
window.addEventListener("mousemove", (e) => {
  if (!drag) return;
  if ((e.buttons & 1) === 0) {
    finishDrag({ allowClick: false });
    return;
  }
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
function finishDrag({ allowClick = false } = {}) {
  if (!drag) return;
  const d = drag;
  drag = null;
  $("pet").classList.remove("dragging");
  syncRoamPause();
  if (d.moved) {
    if (!nativeDrag) go.call("SavePosition").catch(() => {});
    return;
  }
  if (!allowClick) return;

  const anyOpen = state.dockOpen || !$("bubble").classList.contains("hidden") || state.skinOpen;
  if (anyOpen) {
    collapseAll();
  } else {
    // 点宠物：有待定卡就唤出待定卡+输入框；没待定卡就只弹出干净输入框（不弹任何假问候/旧回复）
    state.dockOpen = true;
    const cards = pendingCards();
    if (cards.length) {
      state.cursor = cards[0].id;
      state.dismissed.delete(dismissKey(cards[0]));
    }
    render();
    setTimeout(() => $("i-text").focus(), 20);
  }
}
window.addEventListener("mouseup", () => finishDrag({ allowClick: true }));
window.addEventListener("blur", () => finishDrag({ allowClick: false }));

function applyLayout(l) {
  if (!l) return;
  document.body.classList.toggle("below", !!l.below);
  document.body.classList.toggle("right", !!l.right);
  queueRegions();
}
go.on("layout", applyLayout);
go.call("CurrentLayout").then(applyLayout, () => {});

// ---------- 点击穿透：只有悬浮元素接鼠标 ----------
const REGION_IDS = ["pet", "error-bar", "urgent", "bubble", "input-pill", "attachments", "tools-bar", "skin-pop"];
let regionFrame = 0;
let regionSettleTimer = 0;
function syncRegionsNow() {
  const rects = [];
  for (const id of REGION_IDS) {
    const el = $(id);
    if (!el || el.classList.contains("hidden")) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      rects.push({ X: Math.floor(r.left), Y: Math.floor(r.top), Width: Math.ceil(r.width), Height: Math.ceil(r.height) });
    }
  }
  go.call("SetRegions", rects).catch(() => {});
}
function queueRegions() {
  cancelAnimationFrame(regionFrame);
  regionFrame = requestAnimationFrame(syncRegionsNow);
  clearTimeout(regionSettleTimer);
  regionSettleTimer = setTimeout(syncRegionsNow, 210);
}
const regionObserver = new ResizeObserver(queueRegions);
for (const id of REGION_IDS) {
  const el = $(id);
  if (el) regionObserver.observe(el);
}
$("stage").addEventListener("animationend", syncRegionsNow);
queueRegions();

// ---------- 启动 ----------
go.on("hub", onHubEvent);
go.on("conn", (c) => {
  const was = state.conn.state;
  updateConnection(c);
  if (c.state === "online" && was !== "online") loadFeed();
  else render();
});
go.on("quiet", (q) => { state.quiet = q; render(); });
go.on("skin", (id) => { applySkin(id, { bounce: true }); });
go.on("roam", (v) => { state.roaming = !!v; render(); });
go.on("walk", (w) => {
  const pet = $("pet");
  pet.classList.toggle("walking", !!w?.walking);
  pet.classList.toggle("face-left", !!w?.facingLeft);
  updatePose();
});
go.on("openSkinPicker", () => {
  state.dockOpen = true;
  state.toolsOpen = true;
  state.skinOpen = true;
  render();
});
go.on("focusInput", () => {
  state.dockOpen = true;
  render();
  setTimeout(() => $("i-text").focus(), 20);
});

(async () => {
  try { state.host = await go.call("HostName"); } catch {}
  try { applySkin(await go.call("Skin")); } catch { applySkin(state.skin); }
  try { state.roaming = !!(await go.call("IsRoaming")); } catch {}
  try { updateConnection(await go.call("Connection")); } catch (err) { reportError("connection", "读取连接状态失败", err); }
  try { state.quiet = await go.call("IsQuiet"); } catch {}
  try {
    const meta = JSON.parse(await go.call("Meta"));
    if (meta.assistant_name) state.name = meta.assistant_name;
  } catch {}
  await loadFeed();
  state.booted = true;
  render();
})();

// ---------- 演示模式（仅浏览器直接打开 index.html 时生效） ----------
function demoBackend() {
  const now = Date.now();
  const iso = (m) => new Date(now - m * 60000).toISOString();
  const feed = { contract: "app.v1", status: { waiting: 0, running: 0 }, items: [] };
  // index.html?approval：看加急授权弹窗的样子。
  if (location.search.includes("approval")) {
    feed.items.push({ type: "card", id: "c:approval", at: iso(0), card: {
      schema: "app.card.v1", id: "approval:session:demo", kind: "decide", tone: "problem", intent: "session_approval", label: "claude · 要你授权",
      subject_ref: { type: "agent_session", id: "claude:demo" }, headline: "claude 想执行一条命令", body: "git push origin feat/v0.4.0",
      source: "claude · 桌宠续聊授权 · xuanwu @ feat/v0.4.0 · 8cdd47f0", risk: "high",
      choices: [{ id: "allow_once", label: "仅这一次允许", risk: "low" }, { id: "allow_always", label: "以后都允许这类操作", detail: "Bash(git push:*)", risk: "high" }],
      default_choice: "allow_once", primary: { label: "允许", decision: "approve" }, secondary: [{ label: "拒绝", decision: "reject" }],
      expires_at: new Date(now + 4 * 60000 + 37000).toISOString(), updated_at: iso(0) } });
  }
  const listeners = {};
  return {
    on: (name, fn) => { listeners[name] = fn; },
    call: async (method, ...args) => {
      if (method === "Feed") return JSON.stringify(feed);
      if (method === "Meta") return JSON.stringify({ assistant_name: "玄武" });
      if (method === "Connection") return { state: "online", message: "" };
      if (method === "IsQuiet") return false;
      if (method === "Skin") return SKINS[1].id;
      if (method === "IsRoaming") return true;
      if (method === "SetRoaming") return !!args[0];
      if (method === "Session") return JSON.stringify({ id: args[0], agent: "claude", turns: [{ seq: "1", user: "检查下续聊", assistant: "找到原因了：节点只允许玄武仓库这一个目录。\n\n**修法**\n- 把 jiraCalendar 加进 roots\n- 重启 xuanwu-node\n\n要我加吗？", at: iso(1) }], continuation: { can_reply: true, delivery: "resume" }, messages: [] });
      if (method === "ReplySession") return JSON.stringify({ message_id: args[2], status: "running" });
      if (method === "Say") {
        const id = "m:" + Date.now();
        listeners.hub?.(JSON.stringify({ type: "feed.upsert", item: { type: "message", id: id + ":0", role: "user", text: args[0], at: iso(0) } }));
        setTimeout(() => {
          listeners.hub?.(JSON.stringify({ type: "feed.upsert", item: { type: "message", id: id + ":1", role: "xuanwu", text: "收到，已经处理好了。", at: new Date().toISOString() } }));
        }, 600);
        return null;
      }
      return null;
    },
  };
}
