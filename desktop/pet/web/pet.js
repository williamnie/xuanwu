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
  error: "",
  booted: false,
  busy: false,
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
  const img = $("pet-img");
  if (img && img.getAttribute("src") !== skin.src) {
    img.src = skin.src;
    img.alt = skin.name;
  }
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
      try { await go.call("SetSkin", s.id); } catch {}
    };
    return b;
  }));

  box.replaceChildren(preview, grid);
  updatePreviewCard();
}

function syncRoamPause() {
  const bubbleVisible = !$("bubble").classList.contains("hidden");
  const paused = state.dockOpen || bubbleVisible || state.skinOpen || !!drag || state.hovering;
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
  pet.classList.toggle("news", cards.length > 0 && state.conn.state === "online");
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
  else if (state.error) mode = "error";

  const bubble = $("bubble");
  bubble.classList.toggle("hidden", mode === "none");
  if (mode !== "none") renderBubble(mode, { pending, cards, activeReply });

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
  if (mode === "card" && pending) {
    input.placeholder = directReplyTarget(pending)
      ? `直接回 ${agentOf(pending)}，它接着干…`
      : pending.intent === "reply"
        ? "改草稿，或说「好」直接发…"
        : sessionIdOf(pending) ? `跟${state.name}说这件事…` : "直接回一句，或点上面选项…";
  } else {
    input.placeholder = `跟${state.name}说点什么…`;
  }
  $("i-send").disabled = state.busy || !input.value.trim();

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

  if (mode === "error") {
    nodes.push(makeTopBar("err", "没发出去", "", {
      onClose: () => { state.error = ""; render(); },
    }));
    const err = document.createElement("div");
    err.className = "b-err";
    err.textContent = state.error;
    nodes.push(err);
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

  if (state.error) {
    const err = document.createElement("div");
    err.className = "b-err";
    err.textContent = state.error;
    nodes.push(err);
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
      btn.onclick = () => go.call("OpenCodexSession", localCodexId).catch(() => go.call("OpenWeb", webFragment(pending)).catch(() => {}));
      chips.append(btn);
      if (pending.primary_navigation) {
        const webBtn = makeChip("网页看");
        webBtn.onclick = () => go.call("OpenWeb", webFragment(pending)).catch(() => {});
        chips.append(webBtn);
      }
    } else if (pending.primary_navigation) {
      const btn = makeChip(pending.primary_navigation.label || "进去看看", { primary: true });
      btn.onclick = () => go.call("OpenWeb", webFragment(pending)).catch(() => {});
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

function flashNotice(title, body = "", { ok = true, ms = 5000 } = {}) {
  clearTimeout(noticeTimer);
  state.notice = { title, body, ok };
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

  const isXuanwuMsg = item.type === "message" && item.role === "xuanwu";
  if (state.booted && isXuanwuMsg) {
    const prevText = before?.type === "message" ? (before.text || "") : "";
    const nextText = item.text || "";
    // 只有真正新到达或正在流式更新的回复才展示，不把历史旧消息顶出来
    if (nextText && nextText !== prevText && (state.waitingReply || state.activeReplyId === item.id || !before)) {
      state.waitingReply = false;
      state.activeReplyId = item.id;
      state.notice = null;
      render();
      return;
    }
  } else if (state.booted && item.type === "card" && item.card.kind === "delivered" && (!before || before.card?.kind !== "delivered")) {
    nod();
    const facts = (item.card.facts || []).map((f) => f.value);
    flashNotice("办完了 · " + (item.card.headline || ""), [item.card.body, ...facts].filter(Boolean).join("\n").slice(0, 300), { ok: true, ms: 8000 });
    return;
  } else if (state.booted && !before && item.type === "brief") {
    flashNotice(item.title || "简报", item.summary || "", { ok: true, ms: 10000 });
    return;
  }

  render();
}

const errorText = (err) => (err && (err.message || String(err))) || "出错了";

// ---------- 交互动作 ----------
const APPROVE_WORDS = /^(好|好的|好啊|行|可以|ok|okay|嗯|同意|去吧|干吧|发吧|就这样)[。.!！~～]*$/i;

async function decideCard(card, decision, { reason = "", instruction = "", choiceId = "", okTitle = "已处理" } = {}) {
  state.busy = true;
  state.error = "";
  render();
  try {
    await go.call("Decide", card.id, decision, card.updated_at, reason, instruction, choiceId);
    state.dismissed.add(dismissKey(card));
    state.switchOpenFor = null;
    state.cursor = null;
    nod();
    flashNotice(okTitle, card.headline, { ok: true, ms: 3000 });
  } catch (err) {
    state.error = errorText(err);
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
  const entry = { key, loading: true, data: cur?.data || null, error: "" };
  state.sessions.set(id, entry);
  go.call("Session", id).then((raw) => {
    entry.data = JSON.parse(raw);
  }).catch((err) => {
    entry.error = errorText(err);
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
  state.error = "";
  input.value = "";
  render();
  try {
    const msg = JSON.parse(await go.call("ReplySession", sessionId, text, newMessageId()));
    if (msg?.status === "failed") throw new Error(msg.reason || "会话没接住这句话");
    state.dismissed.add(dismissKey(card));
    state.cursor = null;
    state.rawOpenFor = null;
    state.dockOpen = false;
    nod();
    const queued = msg?.status === "sending" && msg.reason;
    flashNotice(queued ? `排上了 · ${agentOf(card)}` : `已交给 ${agentOf(card)}，它接着干`, queued ? msg.reason : card.headline, { ok: true, ms: 4000 });
  } catch (err) {
    input.value = text;
    state.error = "没发进会话：" + errorText(err);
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
  state.error = "";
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
  state.error = "";
  render();
}

$("i-text").addEventListener("input", () => {
  $("i-send").disabled = state.busy || !$("i-text").value.trim();
});

$("input-pill").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("i-text");
  const text = input.value.trim();
  if (!text || state.busy) return;
  const card = visiblePendingCard();

  const sessionTarget = card ? directReplyTarget(card) : "";
  if (sessionTarget) {
    await replySession(card, sessionTarget, text);
    return;
  }

  if (card && APPROVE_WORDS.test(text) && card.primary?.decision === "approve") {
    const choiceId = Array.isArray(card.choices) && card.choices.length
      ? (card.default_choice || card.choices[0].id)
      : "";
    input.value = "";
    await decideCard(card, "approve", { choiceId, okTitle: "好，交给我了" });
    return;
  }
  if (card && (card.intent === "reply" || isSkill(card)) && (card.secondary || []).some((a) => a.decision === "request_changes")) {
    input.value = "";
    await decideCard(card, "request_changes", { instruction: text, okTitle: "我照这个改一下" });
    return;
  }

  input.value = "";
  state.lastPrompt = text;
  state.waitingReply = true;
  state.activeReplyId = null;
  state.historyOpen = false;
  state.toolsOpen = false;
  state.skinOpen = false;
  state.notice = null;
  state.error = "";
  state.dockOpen = true;
  render();

  try {
    await go.call("Say", text, card ? card.id : "", card ? card.updated_at : "");
  } catch (err) {
    state.waitingReply = false;
    input.value = text;
    state.error = "没发出去：" + errorText(err);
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
  state.roaming = !state.roaming;
  render();
  try { state.roaming = await go.call("SetRoaming", state.roaming); } catch {}
  render();
};
$("t-skin").onclick = () => {
  state.skinOpen = !state.skinOpen;
  render();
};
$("t-web").onclick = () => {
  state.toolsOpen = false;
  render();
  go.call("OpenWeb", webFragment(visiblePendingCard())).catch(() => {});
};

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") collapseAll();
});

// ---------- 拖动与点击 ----------
let drag = null;
$("pet").addEventListener("mouseenter", () => { state.hovering = true; syncRoamPause(); });
$("pet").addEventListener("mouseleave", () => { state.hovering = false; syncRoamPause(); });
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
const REGION_IDS = ["pet", "bubble", "input-pill", "tools-bar", "skin-pop"];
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
  state.conn = c;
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

// ---------- 演示模式（仅浏览器直接打开 index.html 时生效） ----------
function demoBackend() {
  const now = Date.now();
  const iso = (m) => new Date(now - m * 60000).toISOString();
  const feed = { contract: "app.v1", status: { waiting: 0, running: 0 }, items: [] };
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
