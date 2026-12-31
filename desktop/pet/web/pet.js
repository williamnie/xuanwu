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
  language: "zh-CN",
  host: "",
  skin: SKINS[0].id,
  previewSkin: null,
  roaming: true,
  hovering: false,
  roamPausedSent: null,
  approaching: false,
  returning: false,
  shouldReturn: false,
  items: new Map(),
  status: { waiting: 0, running: 0 },
  conn: { state: "connecting", message: "" },
  quiet: false,

  // 界面状态（干净互斥，绝不乱弹旧消息）
  dockOpen: false,       // 底部输入胶囊是否打开
  toolsOpen: false,      // 轻量状态/设置条（记录 / 巡游 / 换宠 / 网页）
  skinOpen: false,       // 换宠浮层
  historyOpen: false,    // 用户主动点了「记录」查看历史
  historyTop: null,      // 切到别的工具后，回到记录里刚才读到的地方
  todayTodos: [],
  todayTicket: 0,
  unknownActions: [],
  sessionCorrections: [],

  cursor: null,          // 当前聚焦的待定卡片 id
  switchOpenFor: null,   // 哪个待定卡展开了「换个会话」
  projectOpenFor: null,  // 哪个待定卡展开了「其他项目」选择器
  projectQuery: "",      // 「其他项目」搜索过滤关键词
  sessions: new Map(),   // 会话卡对应的会话详情（原文、能否直接续聊）：id → { key, loading, data, error }
  reviewForm: null,
  snoozeMenu: null,
  correctMenu: null,
  rawOpenFor: null,      // 哪张会话卡展开了原文
  askXuanwuFor: null,    // 哪张会话卡改成「问玄武」（默认直接回原会话）
  rejectingFor: null,    // 哪张审阅卡正在写拒绝意见（审阅卡拒绝必须带一句话，下面的输入框发出去就是拒绝）
  dismissed: new Set(),  // 手动收起过的卡片（id@updated_at），存盘，重启后不再弹
  collapsed: false,      // 点宠物/Esc/久不理会时把待定卡缩成角标；来新卡或再点宠物时展开
  urgentCursor: null,    // 加急授权当前看的是哪张
  moreOpenFor: null,     // 哪张卡展开了「更多」
  quietOpen: false,      // 免打扰选项条
  quietUntil: "",        // 免打扰到几点（空 = 一直或没开）
  lastAttention: 0,      // 你最近一次跟桌宠打交道的时间（点它、打字、点气泡）
  doneNote: null,        // 连续处理时顶在下一张卡上的「✓ 刚办的」
  noticeLog: [],         // 本次运行里弹过的提示，进「记录」，免得没看到就消失了
  unseenNotices: false,  // 有提示没被你看到就自动收了

  // 仅限本次会话里主动触发的回复 / 通知，不回显启动前的陈旧聊天
  lastPrompt: "",
  replyPromptFor: null,  // 与 lastPrompt 绑定的回复 id，避免石头主动推送的新消息错贴旧标题
  replySeen: false,
  waitingReply: false,
  activeReplyId: null,   // 本次新收到的玄武回复 id
  shownSaid: new Set(),  // 摆在按钮上面、你已经看到的话
  bubbleTab: null,       // 另一件事的回复与待定卡并存时，顶部切换当前看 "reply" 还是 "card"
  notice: null,          // 临时提示（办完了 / 已执行）
  errors: new Map(),
  booted: false,
  busy: false,
  attachments: [],
  attachmentMessage: "",
};

let noticeTimer = 0;
let thinkingTimer = 0;
// 这么久没收到回复的第一个字就不再干等；回复晚到了照样会弹出来。
const THINKING_TIMEOUT_MS = 90_000;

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
function agentOf(card) {
  const name = card?.facts?.find((one) => one.key === "agent")?.value;
  if (name) return name;
  const [prefix] = sessionIdOf(card).split(":");
  return prefix && prefix !== "session" ? prefix : "会话";
}
const isSwitchChoice = (c) => typeof c?.id === "string" && c.id.startsWith("continue:");
const isProjectChoice = (c) => typeof c?.id === "string" && c.id.startsWith("project:");
const dismissKey = (card) => card.id + "@" + card.updated_at;

let dismissSaveTimer = 0;
function dismiss(card) {
  state.dismissed.add(dismissKey(card));
  clearTimeout(dismissSaveTimer);
  dismissSaveTimer = setTimeout(saveDismissed, 800);
}
function undismiss(card) {
  if (state.dismissed.delete(dismissKey(card))) {
    clearTimeout(dismissSaveTimer);
    dismissSaveTimer = setTimeout(saveDismissed, 800);
  }
}
// 只留还在信息流里的卡，文件不会越攒越大。
function saveDismissed() {
  const live = new Set([...state.items.values()].filter((it) => it.type === "card").map((it) => it.card.id));
  const keys = [...state.dismissed].filter((k) => live.has(k.slice(0, k.lastIndexOf("@"))));
  state.dismissed = new Set(keys);
  go.call("SaveDismissed", keys).catch(() => {});
}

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

// 新玄武的倒计时：数完就动手，只能取消。摆到你眼前报一声，它才开始数。跟加急授权用同一块弹窗。
const isCountdown = (card) => card?.kind === "decide" && card.intent === "countdown";
// 加急授权卡：续聊进你会话后 agent 弹的原生授权，或玄武任务里 agent 的权限请求。到点 agent 自动拒绝。
const isUrgentApproval = (card) => card?.kind === "decide" && (isCountdown(card) || card.intent === "session_approval" || card.subject_ref?.type === "run");

function urgentCards() {
  const now = Date.now();
  return [...state.items.values()]
    .filter((it) => it.type === "card" && isUrgentApproval(it.card) && !state.dismissed.has(dismissKey(it.card)))
    .map((it) => it.card)
    .filter((card) => isCountdown(card) || !card.expires_at || Date.parse(card.expires_at) > now)
    // 最快作废的排最前；没有期限的排后面。
    .sort((a, b) => (a.expires_at || "9").localeCompare(b.expires_at || "9"));
}

function bubbleWorthy(card) {
  if (card.kind !== "decide") return false;
  if (isUrgentApproval(card)) return false;
  if (card.intent === "reply" && !card.id.startsWith("proposal:inbox-completion-reply")) return false;
  return true;
}

const urgency = (card) => (card.tone === "problem" ? 0 : card.risk === "high" ? 1 : 2);

function pendingCards() {
  const ordered = [...state.items.values()]
    .filter((it) => it.type === "card" && bubbleWorthy(it.card))
    // 卡住、要紧的在前；同一档里最新的在前，老卡慢慢沉下去。
    .sort((a, b) => urgency(a.card) - urgency(b.card) || b.at.localeCompare(a.at))
    .map((it) => it.card);
  // 同一 decisionId 在多端/刷新下只保留最新的一张逻辑决定卡。
  const latestByDecision = new Map();
  for (const card of ordered) {
    if (!card.decisionId) continue;
    const prev = latestByDecision.get(card.decisionId);
    if (!prev || String(card.updated_at || "").localeCompare(String(prev.updated_at || "")) > 0) {
      latestByDecision.set(card.decisionId, card);
    }
  }
  const seenDecisions = new Set();
  return ordered.filter((card) => {
    if (!card.decisionId) return true;
    if (latestByDecision.get(card.decisionId) !== card || seenDecisions.has(card.decisionId)) return false;
    seenDecisions.add(card.decisionId);
    return true;
  });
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

function clearActiveReply() {
  state.activeReplyId = null;
  state.lastPrompt = "";
  state.replyPromptFor = null;
  state.bubbleTab = null;
}

// 判断某条文字回复和某张待定卡是不是同一件事：
// 1. 两者带同一个 matter_id（如大脑播报部署完成 + 同一件事的回复草稿卡）；
// 2. 这条回复是回答你针对某张卡发的追问（<turn>:1 对应的 <turn>:0 带 about.card_id）。
function replyLinkedCard(reply, cards = pendingCards()) {
  if (!reply || reply.type !== "message" || !cards.length) return null;
  const open = cards.filter((c) => !state.dismissed.has(dismissKey(c)));
  if (!open.length) return null;
  if (reply.matter_id) {
    const byMatter = open.find((c) => c.matter_id === reply.matter_id);
    if (byMatter) return byMatter;
  }
  if (typeof reply.id === "string" && reply.id.endsWith(":1")) {
    const asked = state.items.get(reply.id.slice(0, -2) + ":0");
    const aboutId = asked?.type === "message" ? asked.about?.card_id : "";
    if (aboutId) {
      const byAbout = open.find((c) => c.id === aboutId);
      if (byAbout) return byAbout;
    }
  }
  return null;
}

function isSameMatterReply(reply, card) {
  if (!reply || reply.type !== "message" || !card) return false;
  if (reply.matter_id && card.matter_id && reply.matter_id === card.matter_id) return true;
  if (typeof reply.id === "string" && reply.id.endsWith(":1")) {
    const asked = state.items.get(reply.id.slice(0, -2) + ":0");
    if (asked?.type === "message" && asked.about?.card_id === card.id) return true;
  }
  return false;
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
  const resting = !working && !state.approaching && !state.returning && !pet.classList.contains("walking")
    && !state.dockOpen && !state.hovering && $("bubble").classList.contains("hidden") && $("urgent").classList.contains("hidden");
  pet.dataset.pose = resting ? "rest" : working ? "work" : "awake";
  // 道具只随真实任务状态出现；走路和免打扰时给宠物本体留出空间。
  let activity = "";
  if (state.conn.state === "online" && !state.quiet && !state.approaching && !state.returning && !pet.classList.contains("walking")) {
    const mode = $("bubble").dataset.mode;
    if (mode === "card" || !$("urgent").classList.contains("hidden")) activity = "decision";
    else if (mode === "notice" && state.notice?.completed) activity = "finished";
    else if (state.status.running >= 3) activity = "rush";
    else if (working) activity = "reading";
  }
  pet.dataset.activity = activity;
  const hasRest = skin.id.startsWith("turtle-") || skin.id === "terminal-bot";
  pet.dataset.restArt = hasRest ? "own" : "none";
  const src = resting && hasRest ? skin.src.replace(".png", "-rest.png") : skin.src;
  const img = $("pet-img");
  if (img.getAttribute("src") !== src) img.src = src;
  img.alt = skin.name;
}

// 你一直在跟它打交道（10 分钟内）就不用再跑过来，就地冒泡。
const ATTENTION_FRESH_MS = 10 * 60_000;
function noteAttention() { state.lastAttention = Date.now(); }
function maybeApproach() {
  if (Date.now() - state.lastAttention < ATTENTION_FRESH_MS) return;
  void approachForMessage();
}

function canApproach() {
  return !demo && !state.quiet && !state.dockOpen && !state.skinOpen && !drag && !state.hovering
    && state.conn.state === "online";
}

async function approachForMessage() {
  if (state.approaching || !canApproach()) return;
  const bubble = $("bubble");
  // 原地显示结果时来了真正的提问或授权，不能让短暂的提示挡住它。
  if (!bubble.classList.contains("hidden") && !(bubble.dataset.mode === "notice" && state.notice?.passive)) return;
  state.approaching = true;
  noteAttention(); // 走过来一次就算打过招呼，接下来 10 分钟就地冒泡
  const pet = $("pet");
  const hadReturn = state.shouldReturn;
  let moved = false;
  try {
    state.roamPausedSent = true;
    await go.call("SetRoamPaused", true);
    await go.call("RememberReturnHome");
    const start = performance.now();
    while (canApproach() && performance.now() - start < 4800) {
      const secondsLeft = 2.8 - (performance.now() - start) / 1000;
      const step = await go.call("StepTowardCursor", secondsLeft);
      if (step.arrived) break;
      moved = true;
      pet.classList.add("approaching");
      pet.classList.toggle("approach-left", step.left);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    if (moved) state.shouldReturn = true;
    else if (!hadReturn) go.call("ClearReturnHome").catch(() => {});
  } catch {
    // 桌面环境无法定位鼠标时，仍在原处显示消息。
  } finally {
    state.approaching = false;
    if (!state.returning) pet.classList.remove("approaching", "approach-left");
    render();
  }
}

function isUiQuiet() {
  return $("bubble").classList.contains("hidden")
    && $("urgent").classList.contains("hidden")
    && $("error-bar").classList.contains("hidden")
    && !state.dockOpen
    && !state.skinOpen
    && !state.quietOpen
    && !state.waitingReply
    && !state.notice;
}

function canReturn() {
  return !demo
    && state.shouldReturn
    && !state.approaching
    && !drag
    && !state.hovering
    && isUiQuiet();
}

// 主动走到鼠标旁边提示完、用户处理或收起后，自动跑回出发前的位置，避免挡住工作区。
async function returnFromMessage() {
  if (state.returning || !canReturn()) return;
  state.returning = true;
  const pet = $("pet");
  updatePose();
  try {
    state.roamPausedSent = true;
    await go.call("SetRoamPaused", true);
    const start = performance.now();
    let arrived = false;
    while (canReturn() && performance.now() - start < 4800) {
      const secondsLeft = 1.6 - (performance.now() - start) / 1000;
      const step = await go.call("StepTowardHome", secondsLeft);
      if (step.arrived) {
        arrived = true;
        break;
      }
      pet.classList.add("approaching");
      pet.classList.toggle("approach-left", step.left);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    if (arrived || performance.now() - start >= 4800) {
      state.shouldReturn = false;
      go.call("ClearReturnHome").catch(() => {});
    }
  } catch {
    state.shouldReturn = false;
  } finally {
    state.returning = false;
    if (!state.approaching) pet.classList.remove("approaching", "approach-left");
    updatePose();
    syncRoamPause();
  }
}

function syncRoamPause() {
  const bubbleVisible = !$("bubble").classList.contains("hidden") || !$("urgent").classList.contains("hidden");
  const paused = state.approaching || state.returning || state.dockOpen || bubbleVisible || !$("error-bar").classList.contains("hidden") || state.skinOpen || state.quietOpen || !!drag || state.hovering;
  if (state.roamPausedSent === paused) return;
  state.roamPausedSent = paused;
  go.call("SetRoamPaused", paused).catch(() => {});
}

// 回复里的链接用系统浏览器打开，不在桌宠窗口里跳走。
document.addEventListener("click", (e) => {
  const a = e.target.closest?.("a[data-href]");
  if (!a) return;
  e.preventDefault();
  panelAction("open", "打开链接失败", () => go.call("OpenURL", a.dataset.href));
});

// ---------- 渲染 ----------
function render() {
  const cards = pendingCards();
  const urgent = urgentCards();
  const pet = $("pet");
  // 缩成角标后不再蹦跶，宠物照常睡觉、巡游；加急授权一直蹦。
  pet.classList.toggle("news", (urgent.length > 0 || (cards.length > 0 && !state.collapsed && !state.quiet)) && state.conn.state === "online");
  pet.classList.toggle("working", (state.status.running || 0) > 0 || state.waitingReply);
  for (const s of ["away", "error", "connecting"]) pet.classList.toggle(s, state.conn.state === s);

  const badge = $("badge");
  const count = state.status.subjects_version ? state.status.waiting : cards.length + urgent.length;
  badge.textContent = count > 9 ? "9+" : String(count);
  badge.classList.toggle("hidden", count === 0);
  badge.classList.toggle("hot", urgent.length > 0);

  const activeReply = state.activeReplyId ? state.items.get(state.activeReplyId) : null;
  const hasReply = activeReply?.type === "message" && !!activeReply.text;
  const linkedCard = hasReply && !state.quiet ? replyLinkedCard(activeReply, cards) : null;
  const openCards = cards.filter((c) => !state.dismissed.has(dismissKey(c)));
  const otherPending = state.quiet || state.collapsed ? null : visiblePendingCard(cards);
  const pending = linkedCard || otherPending;
  if (pending && state.cursor !== pending.id) {
    state.cursor = pending.id;
    state.switchOpenFor = null;
    state.projectOpenFor = null;
    state.projectQuery = "";
    state.snoozeMenu = null;
    state.correctMenu = null;
  }
  // 另一件事的回复与待定卡并存时，允许在顶部切换；单边消失后清掉切换状态。
  const canSwitch = hasReply && !linkedCard && openCards.length > 0 && !state.quiet;
  if (!canSwitch && state.bubbleTab) state.bubbleTab = null;

  // 决定气泡显示什么（严格按优先级，没有新事时彻底安静）：
  // 1. 正在思考 / 用户主动点了「记录」
  // 2. 与待定卡是同一件事的回复：直接展示卡片并把回复作为上下文附在卡里，不挡住卡片
  // 3. 另一件事的回复与待定卡并存：按顶部切换状态展示（默认先看新回复，顶部可一键切到待定卡）
  // 4. 你刚操作的反馈
  // 5. 待你拍板的卡片优先于普通通知
  let mode = "none";
  if (state.waitingReply) mode = "thinking";
  else if (state.historyOpen) mode = "history";
  else if (linkedCard) mode = "card";
  else if (hasReply && (!canSwitch || state.bubbleTab !== "card")) mode = "reply";
  else if (state.notice && !(state.notice.passive && pending)) mode = "notice";
  else if (pending || (canSwitch && state.bubbleTab === "card")) mode = "card";

  const activeCard = mode === "card" ? (pending || openCards[0] || null) : null;
  if (mode === "card" && !activeCard) mode = "none";

  // 加急授权单独弹出并占住气泡的位置（窗口装不下两块）；答完气泡再回来。
  renderUrgent(urgent);
  if (urgent.length) {
    state.skinOpen = state.quietOpen = false;
    if (mode !== "thinking") mode = "none";
  } else if (state.skinOpen || state.quietOpen) {
    // 换宠、免打扰借用气泡的位置。收起后原来的卡片或回复仍在。
    mode = "none";
  }

  if (state.approaching && canApproach()) mode = "none";
  const bubble = $("bubble");
  bubble.dataset.mode = mode;
  bubble.classList.toggle("hidden", mode === "none");
  if (mode !== "none") {
    renderBubble(mode, {
      pending: activeCard,
      cards: openCards.length ? openCards : cards,
      activeReply: hasReply ? activeReply : null,
      linkedReply: linkedCard && activeCard?.id === linkedCard.id ? activeReply : null,
      canSwitch,
      openCount: openCards.length,
    });
  }
  renderErrorBar(cards);

  // 有待定卡冒泡或刚展开对话时，输入胶囊同步就绪（不需要再多点一次编辑按钮）
  const showDock = state.dockOpen || state.skinOpen || state.quietOpen || mode === "card" || mode === "thinking" || mode === "reply" || mode === "history";
  $("dock").classList.toggle("hidden", !showDock);
  $("tools-bar").classList.toggle("hidden", !showDock || !state.toolsOpen);
  $("i-menu").classList.toggle("active", state.toolsOpen || state.skinOpen || state.quietOpen);
  if (!showDock || !state.toolsOpen) state.quietOpen = false;

  // 轻量状态文字
  const connLabel = { online: "在线", away: "离开了", connecting: "连接中", error: "没连上" }[state.conn.state] || "";
  const statusParts = [state.name + " · " + connLabel];
  if (state.status.state_text) statusParts.push(state.status.state_text);
  if (state.quiet) statusParts.push(quietLabel());
  if (count) statusParts.push(`${count} 待定`);
  if (state.status.today) statusParts.push(`今天 ${state.status.today} 件`);
  if (state.status.running) statusParts.push(`${state.status.running} 在跑`);
  $("t-status").textContent = statusParts.join(" · ");
  $("t-history").classList.toggle("active", state.historyOpen);
  $("t-history").textContent = state.unseenNotices && !state.historyOpen ? "记录 •" : "记录";
  $("t-roam").textContent = state.roaming ? "巡游中" : "巡游";
  $("t-roam").classList.toggle("active", state.roaming);
  $("t-skin").classList.toggle("active", state.skinOpen);
  $("t-quiet").classList.toggle("active", state.quiet || state.quietOpen);
  $("t-quiet").textContent = state.quiet ? "免打扰中" : "免打扰";

  // 输入框提示贴合当前语境
  const input = $("i-text");
  if (state.attachments.length) input.placeholder = "让玄武怎么处理附件？";
  else if (mode === "card" && activeCard && state.rejectingFor === activeCard.id) {
    input.placeholder = "写一句为什么拒绝，发出去就拒绝…";
  } else if (mode === "card" && activeCard) {
    input.placeholder = directReplyTarget(activeCard)
      ? `直接回 ${agentOf(activeCard)}，它接着干…`
      : activeCard.intent === "reply"
        ? "改草稿，或说「好」直接发…"
        : sessionIdOf(activeCard) ? `跟${state.name}说这件事…` : "直接回一句，或点上面选项…";
  } else {
    input.placeholder = `跟${state.name}说点什么…`;
  }
  $("i-send").disabled = state.busy || (!input.value.trim() && !state.attachments.length);
  renderAttachments();

  scheduleCollapse(mode === "card" ? activeCard : null);
  scheduleReplyAutoClose(mode === "reply" ? activeReply : null);
  if ($("bubble").classList.contains("hidden") && $("urgent").classList.contains("hidden") && !showDock) {
    bubbleHover = false;
  }
  if (!$("mentions").classList.contains("hidden")) paintMentions();
  renderQuietPop();
  updatePose();
  renderSkinPop();
  syncRoamPause();
  queueRegions();
  if (canReturn() && !state.returning) void returnFromMessage();
}

const CARD_IDLE_MS = 3 * 60_000;
let collapseTimer = 0;
let collapseFor = "";
function scheduleCollapse(card) {
  if (!card) { clearTimeout(collapseTimer); collapseTimer = 0; collapseFor = ""; return; }
  if (collapseTimer && collapseFor === card.id) return;
  clearTimeout(collapseTimer);
  collapseFor = card.id;
  const shownAt = Date.now();
  collapseTimer = setTimeout(function check() {
    const idleFor = Date.now() - Math.max(state.lastAttention, shownAt);
    if (idleFor < CARD_IDLE_MS || bubbleHover || state.hovering || $("i-text").value.trim() || state.busy) {
      collapseTimer = setTimeout(check, Math.max(5000, CARD_IDLE_MS - idleFor));
      return;
    }
    collapseTimer = 0;
    collapseFor = "";
    state.collapsed = true;
    state.dockOpen = false;
    state.toolsOpen = false;
    render();
  }, CARD_IDLE_MS);
}

const REPLY_AUTO_CLOSE_MS = 15_000;
const REPLY_LONG_CLOSE_MS = 22_000;
let replyCloseTimer = 0;
let replyCloseKey = "";
function scheduleReplyAutoClose(reply) {
  if (!reply) {
    clearTimeout(replyCloseTimer);
    replyCloseTimer = 0;
    replyCloseKey = "";
    return;
  }
  const text = String(reply.text || "");
  const key = `${reply.id}:${text.length}`;
  if (replyCloseTimer && replyCloseKey === key) return;
  clearTimeout(replyCloseTimer);
  replyCloseKey = key;
  const waitMs = text.length > 120 ? REPLY_LONG_CLOSE_MS : REPLY_AUTO_CLOSE_MS;
  const updatedAt = Date.now();
  replyCloseTimer = setTimeout(function check() {
    if (state.activeReplyId !== reply.id) {
      replyCloseTimer = 0;
      replyCloseKey = "";
      return;
    }
    const inputFocused = document.activeElement === $("i-text");
    const idleFor = Date.now() - Math.max(state.lastAttention, updatedAt);
    if (idleFor < waitMs || bubbleHover || state.hovering || inputFocused || $("i-text").value.trim() || state.busy) {
      replyCloseTimer = setTimeout(check, Math.max(2000, waitMs - idleFor));
      return;
    }
    replyCloseTimer = 0;
    replyCloseKey = "";
    if (!state.replySeen) state.unseenNotices = true;
    state.activeReplyId = null;
    state.lastPrompt = "";
    state.replyPromptFor = null;
    if (!visiblePendingCard() && !$("i-text").value.trim()) {
      state.dockOpen = false;
      state.toolsOpen = false;
      state.quietOpen = false;
    }
    render();
  }, waitMs);
}

function makePromptQuote(text) {
  const wrap = document.createElement("div");
  wrap.className = "b-prompt";
  const who = document.createElement("span");
  who.className = "b-prompt-who";
  who.textContent = "我";
  const msg = document.createElement("span");
  msg.className = "b-prompt-text";
  msg.textContent = text;
  wrap.append(who, msg);
  return wrap;
}

function renderBubble(mode, { pending, cards, activeReply, linkedReply = null, canSwitch = false, openCount = 0 }) {
  const el = $("bubble");
  const nodes = [];
  const PENDING_OPS_KEY = "xuanwu.s6.pending.v1";
  const OVERSIZE_NOTICE_RE = /这一条太长，这个模型一次装不下|这个模型装不下|too long for this model|can[’']t hold a message/i;
  const OVERSIZE_CLEARED_RE = /已重新排入\s*\d+\s*条超长消息|已取消\s*\d+\s*条超长消息|已放弃\s*\d+\s*条超长消息|Retrying\s+\d+\s+held messages|Discarded\s+\d+\s+held messages|^(?:取消超长消息|discard oversized messages)$/i;

  function ensurePendingOps() {
    if (state.pendingSubjectOps instanceof Map) return state.pendingSubjectOps;
    const map = new Map();
    if (typeof localStorage !== "undefined") {
      try {
        const saved = JSON.parse(localStorage.getItem(PENDING_OPS_KEY) || "[]");
        if (Array.isArray(saved)) {
          for (const entry of saved) {
            if (entry && typeof entry.slot === "string" && typeof entry.requestId === "string" && typeof entry.subjectKey === "string") {
              map.set(entry.slot, entry);
            }
          }
        }
      } catch {}
    }
    state.pendingSubjectOps = map;
    return map;
  }

  function savePendingOps() {
    if (typeof localStorage === "undefined") return;
    try {
      const rows = [...ensurePendingOps().values()];
      if (rows.length) localStorage.setItem(PENDING_OPS_KEY, JSON.stringify(rows));
      else localStorage.removeItem(PENDING_OPS_KEY);
    } catch {}
  }

  async function refreshUnknownRows() {
    try {
      const raw = await go.call("UnknownActions");
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed?.rows)) state.unknownActions = parsed.rows;
    } catch {}
  }

  async function refreshCorrectionRows() {
    try {
      const raw = await go.call("SessionCorrections");
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed?.rows)) state.sessionCorrections = parsed.rows;
    } catch {}
  }

  function isEnglishPet() {
    return /^en(?:-|$)/i.test(state.status?.language || state.language || "");
  }

  function isOversizeRetryAvailable() {
    if (state.conn?.state !== "online") return false;
    const msgs = recentMessages(12);
    for (let i = msgs.length - 1; i >= 0; i--) {
      const text = String(msgs[i]?.text || "");
      if (OVERSIZE_CLEARED_RE.test(text.trim())) return false;
      if (OVERSIZE_NOTICE_RE.test(text)) return true;
    }
    return false;
  }

  function makeOversizeActionChips() {
    const en = isEnglishPet();
    const makeCommandChip = (key, label, command, failText, opts) => {
      const btn = makeChip(label, opts);
      btn.onclick = () => panelAction(key, failText, async () => {
        if (state.conn?.state !== "online") throw new Error(en ? "Reconnect to Xuanwu and try again" : "连上玄武再试");
        await go.call("Say", command, "", "");
        await loadFeed();
      });
      return btn;
    };
    return [
      makeCommandChip(
        "retry-held",
        en ? "Retry oversized messages" : "重试超长消息",
        en ? "retry oversized messages" : "重试超长消息",
        en ? "Could not retry oversized messages" : "重试超长消息失败",
        { primary: true },
      ),
      makeCommandChip(
        "discard-held",
        en ? "Discard oversized messages" : "取消超长消息",
        en ? "discard oversized messages" : "取消超长消息",
        en ? "Could not discard oversized messages" : "取消超长消息失败",
      ),
    ];
  }

  function parseReceipt(raw) {
    if (!raw || typeof raw !== "string") return {};
    try { return JSON.parse(raw) || {}; } catch { return {}; }
  }

  function isTerminalError(err) {
    return /HTTP 4(?!08)\d\d|已经变化|已经变了|已经不在了|已处理|不支持|无效|无权/i.test(String(err?.message || err));
  }

  function isConflictError(err) {
    return /HTTP 409|已经变化|已经变了|已经不在了|已处理/i.test(String(err?.message || err));
  }

  async function checkPendingOp(slot, close = false, onApplied) {
    const map = ensurePendingOps();
    const entry = map.get(slot);
    if (!entry) return false;
    if (state.conn?.state !== "online") throw new Error("连上玄武再试");
    const raw = close
      ? await go.call("CloseUnreceived", entry.subjectKey, entry.requestId)
      : await go.call("ReviewReceipt", entry.requestId);
    const receipt = parseReceipt(raw);
    if (!close && receipt.state === "missing" && receipt.requestId === entry.requestId) {
      entry.missing = true;
      savePendingOps();
      render();
      return false;
    }
    if (receipt.requestId === entry.requestId && receipt.subjectKey === entry.subjectKey && (receipt.state === "applied" || receipt.state === "rejected")) {
      map.delete(slot);
      savePendingOps();
      if (receipt.state === "applied") {
        await onApplied?.(receipt);
        await loadFeed();
        return true;
      }
      render();
      return false;
    }
    throw new Error("还没确认这次请求的结果，可以再查。");
  }

  async function runSubjectOp({ slot, subjectKey, version, callFn, onApplied, onConflict }) {
    if (state.conn?.state !== "online") throw new Error("连上玄武再试");
    const map = ensurePendingOps();
    if (map.has(slot)) {
      return await checkPendingOp(slot, false, onApplied);
    }
    const requestId = newMessageId();
    map.set(slot, { slot, subjectKey, version, requestId, missing: false });
    savePendingOps();
    try {
      const receipt = parseReceipt(await callFn(requestId));
      if (receipt.state === "rejected") {
        map.delete(slot);
        savePendingOps();
        if (receipt.status === 409 || isConflictError(receipt.reason)) await onConflict?.();
        throw new Error(receipt.reason || "操作未受理");
      }
      if (receipt.state && receipt.state !== "applied") {
        throw new Error("还没确认这次请求的结果，可以再查。");
      }
      map.delete(slot);
      savePendingOps();
      await onApplied?.(receipt);
      await loadFeed();
      return true;
    } catch (err) {
      if (isTerminalError(err)) {
        map.delete(slot);
        savePendingOps();
        if (isConflictError(err)) await onConflict?.();
      }
      throw err;
    }
  }

  function appendPendingReceiptChips(container, panelKey, slot, onApplied) {
    const entry = ensurePendingOps().get(slot);
    if (!entry) return false;
    const checkBtn = makeChip("查这次请求");
    checkBtn.onclick = () => panelAction(panelKey, "核对请求失败", async () => {
      await checkPendingOp(slot, false, onApplied);
    });
    container.append(checkBtn);
    if (entry.missing) {
      const closeBtn = makeChip("撤回未收到的请求");
      closeBtn.onclick = () => panelAction(panelKey, "撤回请求失败", async () => {
        await checkPendingOp(slot, true, onApplied);
      });
      container.append(closeBtn);
    }
    return true;
  }

  function validDecisionForCard(card, decision, requireSessionKey = false) {
    if (!card || !decision || typeof decision.subjectKey !== "string" || !decision.subjectKey || typeof decision.version !== "string" || !decision.version) {
      return false;
    }
    if (requireSessionKey && decision.subjectKey !== "card:" + card.id) return false;
    if (card.decisionId && decision.decisionId !== card.decisionId) return false;
    return true;
  }

  function validCardMenu(menu, card, requireSessionKey = false) {
    return !!menu
      && menu.cardId === card.id
      && menu.updatedAt === card.updated_at
      && validDecisionForCard(card, menu.data?.decision, requireSessionKey);
  }

  if (mode === "thinking") {
    nodes.push(makeTopBar("ask", state.name, "正在处理", { onClose: collapseAll }));
    if (state.lastPrompt) {
      nodes.push(makePromptQuote(state.lastPrompt));
    }
    const head = nodes.length;
    const th = document.createElement("div");
    th.className = "b-thinking";
    th.textContent = state.status?.state_text || "正在思考…";
    nodes.push(th);
    fillPanel(el, nodes, head);
    return;
  }

  if (mode === "reply") {
    nodes.push(makeTopBar("ok", state.name, "", {
      switchTab: canSwitch ? {
        label: openCount > 1 ? `待定 (${openCount})` : "待定",
        title: "切到待确认卡片",
        onClick: () => {
          state.bubbleTab = "card";
          state.collapsed = false;
          render();
        },
      } : null,
      onClose: () => {
        clearActiveReply();
        if (!visiblePendingCard()) state.dockOpen = false;
        render();
      },
    }));
    if (state.lastPrompt && state.replyPromptFor === activeReply.id) {
      nodes.push(makePromptQuote(state.lastPrompt));
    }
    const head = nodes.length;
    const body = document.createElement("div");
    body.className = "b-body b-reply";
    renderMarkdown(body, activeReply.text, true);
    nodes.push(body);
    if (OVERSIZE_NOTICE_RE.test(String(activeReply.text || "")) || isOversizeRetryAvailable()) {
      const actions = document.createElement("div");
      actions.className = "chips";
      actions.append(...makeOversizeActionChips());
      nodes.push(actions);
    }
    // 新回复先看开头，同一条在刷新时保留读到的位置。
    const previous = el.querySelector(".b-scroll");
    const top = previous && activeReply.id && previous.dataset.reply === activeReply.id ? previous.scrollTop : 0;
    const scroll = fillPanel(el, nodes, head);
    scroll.dataset.reply = activeReply.id;
    scroll.scrollTop = top;
    return;
  }

  if (mode === "history") {
    nodes.push(makeTopBar("ok", "最近对话", "", {
      onClose: () => { state.historyOpen = false; state.todayTodos = []; state.todayTicket++; render(); },
    }));
    if (isOversizeRetryAvailable()) {
      const heldBox = document.createElement("div");
      heldBox.className = "hist-item";
      const heldTitle = document.createElement("div");
      heldTitle.className = "hist-n";
      heldTitle.textContent = isEnglishPet() ? "Oversized message held unread" : "有超长消息暂存未读";
      const heldActions = document.createElement("div");
      heldActions.className = "chips";
      heldActions.append(...makeOversizeActionChips());
      heldBox.append(heldTitle, heldActions);
      nodes.push(heldBox);
    }
    if (state.conn.state === "online" && state.todayTodos.length) {
      const today = document.createElement("div");
      today.className = "hist-item";
      const title = document.createElement("div");
      title.className = "hist-n";
      title.textContent = "今天要做";
      today.append(title);
      for (const task of state.todayTodos.slice(0, 12)) {
        const line = document.createElement("div");
        line.className = "hist-a";
        line.textContent = task.nudge ? `${task.title} · 三天没动了` : task.title;
        today.append(line);
      }
      nodes.push(today);
    }
    const unknowns = state.unknownActions || [];
    if (state.conn.state === "online" && unknowns.length) {
      const box = document.createElement("div");
      box.className = "hist-item";
      const title = document.createElement("div");
      title.className = "hist-n";
      title.textContent = "正在核对";
      box.append(title);
      const appendUnknownRow = (host, row) => {
        const line = document.createElement("div");
        line.className = "hist-a";
        const tag = row.disposition === "folded" ? " · 已收起" : row.disposition === "handled" ? " · 你已手动处理" : "";
        line.textContent = `${row.ref} ${row.title}${tag}`;
        const actions = document.createElement("div");
        actions.className = "chips";
        const slot = `unknown:${row.subjectKey}`;
        const applyUnknown = async (receipt, fallbackReason) => {
          const next = receipt?.result;
          if (next && typeof next === "object") {
            if (typeof next.version === "string" && next.version) row.version = next.version;
            if (typeof next.disposition === "string" && next.disposition) row.disposition = next.disposition;
          } else if (fallbackReason) {
            row.disposition = fallbackReason;
          }
          await refreshUnknownRows();
        };
        if (!appendPendingReceiptChips(actions, "unknown", slot, (receipt) => applyUnknown(receipt))) {
          const actUnknown = (label, reason) => {
            const btn = makeChip(label);
            btn.onclick = () => panelAction("unknown", "核对状态更新失败", async () => {
              await runSubjectOp({
                slot,
                subjectKey: row.subjectKey,
                version: row.version,
                callFn: (requestId) => go.call("AckUnknown", row.subjectKey, row.version, requestId, reason),
                onApplied: (receipt) => applyUnknown(receipt, reason),
                onConflict: async () => { await refreshUnknownRows(); await loadFeed(); },
              });
            });
            return btn;
          };
          if (row.disposition === "open") {
            actions.append(actUnknown("收起", "folded"), actUnknown("我已处理", "handled"));
          } else {
            actions.append(actUnknown("放回核对", "open"));
          }
        }
        host.append(line, actions);
      };
      const openUnknowns = unknowns.filter((row) => row.disposition === "open").slice(0, 12);
      const quietUnknowns = unknowns.filter((row) => row.disposition !== "open").slice(0, 12);
      for (const row of openUnknowns) appendUnknownRow(box, row);
      if (quietUnknowns.length) {
        const details = document.createElement("details");
        details.className = "hist-quiet";
        const summary = document.createElement("summary");
        summary.className = "b-meta";
        summary.textContent = `已收起或已处理（${quietUnknowns.length}）`;
        details.append(summary);
        for (const row of quietUnknowns) appendUnknownRow(details, row);
        box.append(details);
      }
      nodes.push(box);
    }
    const corrections = state.sessionCorrections || [];
    if (state.conn.state === "online" && corrections.length) {
      const box = document.createElement("div");
      box.className = "hist-item";
      const title = document.createElement("div");
      title.className = "hist-n";
      title.textContent = "已忽略与已处理的会话";
      box.append(title);
      const reasonText = { handled: "已处理", unneeded: "不需要跟进", notMine: "不是我的事", ignore: "已忽略会话", delegate: "已交给玄武" };
      for (const row of corrections.slice(0, 12)) {
        const line = document.createElement("div");
        line.className = "hist-a";
        line.textContent = `${row.title || row.subjectKey} · ${reasonText[row.reason] || row.reason}`;
        const actions = document.createElement("div");
        actions.className = "chips";
        const slot = `correct-undo:${row.subjectKey}::${row.version}`;
        const applyUndo = async () => {
          state.sessionCorrections = (state.sessionCorrections || []).filter(
            (one) => !(one.subjectKey === row.subjectKey && one.version === row.version),
          );
          await refreshCorrectionRows();
        };
        if (!appendPendingReceiptChips(actions, "correct", slot, applyUndo)) {
          const undo = makeChip("撤销");
          undo.onclick = () => panelAction("correct", "撤销失败", async () => {
            await runSubjectOp({
              slot,
              subjectKey: row.subjectKey,
              version: row.version,
              callFn: (requestId) => go.call("CorrectSession", row.subjectKey, row.version, requestId, "undo"),
              onApplied: applyUndo,
              onConflict: async () => { await refreshCorrectionRows(); await loadFeed(); },
            });
          });
          actions.append(undo);
        }
        box.append(line, actions);
      }
      nodes.push(box);
    }
    if (state.status.subjects_version && state.conn.state === "online") {
      const sessions = [...state.items.values()].filter(one => one.type === "card" && one.card.kind === "delivered" && one.card.tone !== "problem" &&
        /^session:[a-f0-9]{64}$/.test(sessionIdOf(one.card)));
      for (const { card } of sessions.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8)) {
        const key = sessionIdOf(card);
        const item = document.createElement("div");
        item.className = "hist-item";
        const title = document.createElement("div");
        title.className = "hist-n";
        title.textContent = card.headline;
        const actions = document.createElement("div");
        actions.className = "chips";
        actions.append(...sessionActions(key));
        item.append(title, actions);
        if (state.reviewForm?.key === key) item.append(state.reviewForm.root);
        nodes.push(item);
      }
    }
    const followups = [...state.items.values()].filter((item) => item.type === "card" && ["followup", "delivery_next"].includes(item.card.intent)).slice(-8);
    const makeFollowupItem = (card) => {
      const item = document.createElement("div");
      item.className = "hist-item";
      const title = document.createElement("div");
      title.className = "hist-n";
      title.textContent = card.headline;
      const body = document.createElement("div");
      body.className = "hist-a";
      body.textContent = [card.source, card.body, ...(card.facts || []).map((fact) => `${fact.label} ${fact.value}`)].filter(Boolean).join(" · ");
      item.append(title, body);
      const actions = document.createElement("div");
      actions.className = "chips";
      const picks = card.choices?.length > 1
        ? card.choices.map((choice) => ({ label: choice.label, decision: card.primary.decision, choiceId: choice.id }))
        : [card.primary];
      for (const action of [...picks, ...card.secondary].filter(Boolean)) {
        const btn = makeChip(action.label, { primary: action === card.primary });
        btn.onclick = () => decideCard(card, action.decision, { okTitle: action.label, choiceId: action.choiceId });
        actions.append(btn);
      }
      item.append(actions);
      return item;
    };
    const latestFollowups = followups.slice(-2);
    const olderFollowups = followups.slice(0, Math.max(0, followups.length - 2));
    for (const { card } of latestFollowups) nodes.push(makeFollowupItem(card));
    if (olderFollowups.length) {
      const moreFollowups = document.createElement("details");
      moreFollowups.className = "hist-item hist-quiet";
      const summary = document.createElement("summary");
      summary.className = "b-meta";
      summary.textContent = `更多跟进（${olderFollowups.length}）`;
      moreFollowups.append(summary, ...olderFollowups.map(({ card }) => makeFollowupItem(card)));
      nodes.push(moreFollowups);
    }
    const msgs = [...recentMessages(10), ...state.noticeLog.map((n) => ({ ...n, role: "notice" }))]
      .sort((a, b) => (a.at || "").localeCompare(b.at || ""))
      .slice(-14);
    if (!msgs.length && nodes.length === 1) {
      const empty = document.createElement("div");
      empty.className = "b-meta";
      empty.textContent = "还没有对话和提示。";
      nodes.push(empty);
    } else {
      const list = document.createElement("div");
      list.className = "hist";
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        const item = document.createElement("div");
        item.className = "hist-item";
        if (m.at) {
          const time = document.createElement("time");
          time.dateTime = m.at;
          time.textContent = historyTime(m.at);
          item.append(time);
        }
        if (m.role === "notice") {
          m.seen = true;
          const n = document.createElement("div");
          n.className = "hist-n" + (m.ok === false ? " err" : "");
          n.textContent = m.title;
          item.append(n);
          if (m.body) {
            const body = document.createElement("div");
            body.className = "hist-a";
            renderMarkdown(body, m.body, true);
            item.append(body);
          }
        } else if (m.role === "user") {
          const q = document.createElement("div");
          q.className = "hist-q";
          q.textContent = m.text;
          item.append(q);
          if (msgs[i + 1]?.role === "xuanwu" && new Date(msgs[i + 1].at).toDateString() === new Date(m.at).toDateString()) {
            const a = document.createElement("div");
            a.className = "hist-a";
            renderMarkdown(a, msgs[++i].text, true);
            item.append(a);
          }
        } else {
          const a = document.createElement("div");
          a.className = "hist-a";
          renderMarkdown(a, m.text, true);
          item.append(a);
        }
        list.append(item);
      }
      nodes.push(list);
    }
    const previous = el.querySelector(".b-scroll:has(.hist)");
    const top = state.historyTop ?? previous?.scrollTop;
    state.historyTop = null;
    const scroll = fillPanel(el, nodes, 1);
    // 首次翻记录时定位到最新一条的开头，避免长回复只剩最后几行。
    const last = scroll.querySelector(".hist .hist-item:last-child");
    if (last) scroll.scrollTop = top ?? last.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    return;
  }

  if (mode === "notice") {
    nodes.push(makeTopBar(state.notice.ok === false ? "err" : "ok", state.notice.title, "", {
      onClose: () => { state.notice = null; render(); },
    }));
    if (state.notice.body) {
      const body = document.createElement("div");
      body.className = "b-body";
      renderMarkdown(body, state.notice.body, true);
      nodes.push(body);
    }
    fillPanel(el, nodes, 1);
    return;
  }

  // mode === "card"：待你拍板的事（一键快捷回复）
  const idx = cards.findIndex((c) => c.id === pending.id);
  const spoken = pending.tone === "xuanwu";
  nodes.push(makeTopBar(spoken ? "" : "ask", pending.label || "要你定", pending.source || "", {
    switchTab: canSwitch ? {
      label: "回复",
      title: "切回看玄武的回复",
      onClick: () => {
        state.bubbleTab = "reply";
        render();
      },
    } : null,
    nav: cards.length > 1 ? { index: idx, total: cards.length } : null,
    onClose: () => {
      dismiss(pending);
      if (linkedReply || isSameMatterReply(activeReply, pending)) clearActiveReply();
      state.cursor = null;
      state.dockOpen = false;
      state.toolsOpen = false;
      state.skinOpen = false;
      render();
    },
  }));
  if (state.doneNote) nodes.push(doneNoteEl());

  // 玄武在跟你说话：按正文排，不当标题。
  const title = document.createElement(spoken ? "div" : "h3");
  title.className = spoken ? "b-body" : "b-title";
  if (spoken) renderMarkdown(title, pending.headline, true); else title.textContent = pending.headline;
  nodes.push(title);
  const head = nodes.length;

  if (linkedReply?.text) {
    const ctx = document.createElement("div");
    ctx.className = "b-body b-context";
    renderMarkdown(ctx, linkedReply.text, true);
    nodes.push(ctx);
  }

  const replied = (pending.facts || []).find((f) => f.key === "you_replied");
  if (replied) {
    const note = document.createElement("div");
    note.className = "b-note";
    note.textContent = `你已经回过：「${replied.value}」。这件还要我办吗？`;
    nodes.push(note);
  }

  const bodyText = (pending.body || "").trim();
  if (bodyText) {
    if (pending.intent === "reply" || spoken) {
      const draft = document.createElement("div");
      draft.className = "b-draft";
      draft.textContent = bodyText;
      nodes.push(draft);
    } else {
      const body = document.createElement("div");
      body.className = "b-body";
      renderMarkdown(body, bodyText, true);
      nodes.push(body);
    }
  }

  const session = sessionIdOf(pending) ? sessionInfo(pending) : null;
  if (session) {
    const raw = sessionTalk(session);
    if (raw && state.rawOpenFor === pending.id) {
      const box = document.createElement("div");
      box.className = "b-body b-raw";
      renderMarkdown(box, raw, true);
      nodes.push(box);
    }
    const cont = session.data?.continuation;
    if (cont?.can_reply === false) {
      const note = document.createElement("div");
      note.className = "b-meta";
      note.textContent = `没法直接回${agentOf(pending)}：${cont.reason || "中心没说原因"}。下面说的话交给${state.name}。`;
      nodes.push(note);
    }
    if (state.reviewForm?.key === session.data?.subject_key && state.reviewForm) nodes.push(state.reviewForm.root);
  }

  const metaParts = [
    ...(pending.evidenceSummary ? [pending.evidenceSummary] : []),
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
  if (pending.kind === "decide" && !isCountdown(pending) && state.status.subjects_version) {
    if (state.snoozeMenu && !validCardMenu(state.snoozeMenu, pending, false)) state.snoozeMenu = null;
    if (state.correctMenu && !validCardMenu(state.correctMenu, pending, true)) state.correctMenu = null;
    const snooze = makeChip("稍后");
    snooze.onclick = () => {
      if (state.snoozeMenu?.cardId === pending.id) { state.snoozeMenu = null; render(); return; }
      state.correctMenu = null;
      return panelAction("snooze", "不能稍后", async () => {
        const data = JSON.parse(await go.call("SnoozeOptions", pending.id));
        if (!validDecisionForCard(pending, data?.decision, false)) {
          state.snoozeMenu = null;
          await loadFeed();
          throw new Error("这张提醒已经变了，已刷新最新状态");
        }
        if (state.cursor === pending.id) { state.snoozeMenu = { cardId: pending.id, updatedAt: pending.updated_at, data }; render(); }
      });
    };
    const menu = document.createElement("div");
    menu.className = "chips";
    menu.append(snooze);
    // 只有普通可关闭的 Agent 会话提醒提供会话纠正入口，正式审批卡不提供。
    const canCorrect = !!sessionIdOf(pending) && !isUrgentApproval(pending) && pending.intent !== "session_approval" && !pending.primary;
    if (canCorrect) {
      const correctBtn = makeChip("忽略/处理");
      correctBtn.onclick = () => {
        if (state.correctMenu?.cardId === pending.id) { state.correctMenu = null; render(); return; }
        state.snoozeMenu = null;
        return panelAction("correct", "不能处理会话提醒", async () => {
          const data = JSON.parse(await go.call("SnoozeOptions", pending.id));
          if (!validDecisionForCard(pending, data?.decision, true)) {
            state.correctMenu = null;
            await loadFeed();
            throw new Error("这张提醒已经变了，已刷新最新状态");
          }
          if (state.cursor === pending.id) { state.correctMenu = { cardId: pending.id, updatedAt: pending.updated_at, data }; render(); }
        });
      };
      menu.append(correctBtn);
    }
    const current = state.snoozeMenu;
    if (validCardMenu(current, pending, false)) {
      const one = current.data.decision;
      const slot = `snooze:${one.subjectKey}::${one.version}`;
      if (!appendPendingReceiptChips(menu, "snooze", slot, () => { state.snoozeMenu = null; })) {
        for (const option of current.data.choices ?? []) {
          const button = makeChip(option.label);
          button.onclick = () => panelAction("snooze", "没能稍后", async () => {
            if (!validCardMenu(state.snoozeMenu, pending, false)) {
              state.snoozeMenu = null;
              await loadFeed();
              throw new Error("这张提醒已经变了，已刷新最新状态");
            }
            await runSubjectOp({
              slot,
              subjectKey: one.subjectKey,
              version: one.version,
              callFn: (requestId) => go.call("Snooze", one.subjectKey, one.version, requestId, option.until),
              onApplied: () => { state.snoozeMenu = null; },
              onConflict: async () => { state.snoozeMenu = null; await loadFeed(); },
            });
          });
          menu.append(button);
        }
      }
    }
    const correcting = state.correctMenu;
    if (canCorrect && validCardMenu(correcting, pending, true)) {
      const one = correcting.data.decision;
      const slot = `correct:${one.subjectKey}::${one.version}`;
      if (!appendPendingReceiptChips(menu, "correct", slot, () => { state.correctMenu = null; })) {
        for (const [reason, label] of [["delegate", "交给玄武"], ["handled", "我已处理"], ["unneeded", "不需要跟进"], ["notMine", "不是我的事"], ["ignore", "忽略会话"]]) {
          const button = makeChip(label);
          button.onclick = () => panelAction("correct", "处理会话提醒失败", async () => {
            if (!validCardMenu(state.correctMenu, pending, true)) {
              state.correctMenu = null;
              await loadFeed();
              throw new Error("这张提醒已经变了，已刷新最新状态");
            }
            await runSubjectOp({
              slot,
              subjectKey: one.subjectKey,
              version: one.version,
              callFn: (requestId) => go.call("CorrectSession", one.subjectKey, one.version, requestId, reason),
              onApplied: () => { state.correctMenu = null; },
              onConflict: async () => { state.correctMenu = null; await loadFeed(); },
            });
          });
          menu.append(button);
        }
      }
    }
    nodes.push(menu);
  }
  const choices = Array.isArray(pending.choices) ? pending.choices : [];

  if (choices.length) {
    const isProjectPicker = choices.every(isProjectChoice);
    if (isProjectPicker) {
      // 项目选择区：只平铺最相关的前 3 个推荐项目，其余收进可搜索的紧凑列表；功能按钮放到底部独立操作栏。
      const defId = pending.default_choice || "";
      const ordered = defId
        ? [...choices.filter((c) => c.id === defId), ...choices.filter((c) => c.id !== defId)]
        : choices;
      const topLimit = ordered.length <= 4 ? ordered.length : 3;
      const topChoices = ordered.slice(0, topLimit);
      const restChoices = ordered.slice(topLimit);
      const labelEl = document.createElement("div");
      labelEl.className = "picker-label";
      labelEl.textContent = defId ? "选个项目开工（高亮为推荐）" : "选个项目开工";
      nodes.push(labelEl);

      for (const c of topChoices) {
        const btn = makeChip(c.label, { primary: c.id === defId, detail: c.detail });
        btn.onclick = () => {
          state.projectOpenFor = null;
          state.projectQuery = "";
          decideCard(pending, pending.primary?.decision || "approve", { choiceId: c.id, okTitle: c.label });
        };
        chips.append(btn);
      }
      if (restChoices.length) {
        const open = state.projectOpenFor === pending.id;
        const toggle = makeChip(open ? "收起 ▴" : `其他项目 (${restChoices.length}) ▾`);
        toggle.onclick = () => {
          state.projectOpenFor = open ? null : pending.id;
          state.projectQuery = "";
          render();
          if (!open) setTimeout(() => document.querySelector(".project-search")?.focus(), 20);
        };
        chips.append(toggle);
      }
      nodes.push(chips);

      if (restChoices.length && state.projectOpenFor === pending.id) {
        const picker = document.createElement("div");
        picker.className = "project-picker";
        const search = document.createElement("input");
        search.type = "search";
        search.className = "project-search";
        search.placeholder = "搜项目名…";
        search.value = state.projectQuery;
        const list = document.createElement("div");
        list.className = "project-list";
        const fillList = (q) => {
          const kw = q.trim().toLowerCase();
          const matched = kw
            ? ordered.filter((c) => c.label.toLowerCase().includes(kw) || (c.detail || "").toLowerCase().includes(kw) || c.id.toLowerCase().includes(kw))
            : restChoices;
          list.replaceChildren();
          if (!matched.length) {
            const empty = document.createElement("div");
            empty.className = "project-empty";
            empty.textContent = "没找到匹配的项目";
            list.append(empty);
            return;
          }
          for (const c of matched) {
            const item = document.createElement("button");
            item.type = "button";
            item.className = "project-item";
            item.disabled = state.busy;
            const name = document.createElement("span");
            name.className = "project-item-name";
            name.textContent = c.label;
            item.append(name);
            if (c.detail) {
              const id = document.createElement("span");
              id.className = "project-item-id";
              id.textContent = c.detail;
              item.append(id);
            }
            item.onclick = () => {
              state.projectOpenFor = null;
              state.projectQuery = "";
              decideCard(pending, pending.primary?.decision || "approve", { choiceId: c.id, okTitle: c.label });
            };
            list.append(item);
          }
        };
        search.oninput = () => {
          state.projectQuery = search.value;
          fillList(search.value);
        };
        fillList(state.projectQuery);
        picker.append(search, list);
        nodes.push(picker);
      }
    } else {
      const mainChoices = choices.filter((c) => !isSwitchChoice(c));
      const switchChoices = choices.filter((c) => isSwitchChoice(c));
      const defId = pending.default_choice || (defaultChoiceId(pending) ? mainChoices[0]?.id : "");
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
    }

    // 功能按钮（不用 / 稍后）独立放到底部操作行，与上方选项视觉分离。
    const actionsRow = document.createElement("div");
    actionsRow.className = "chips card-actions";
    for (const action of (pending.secondary || [])) {
      if (action.decision === "reject") {
        actionsRow.append(rejectChip(pending, isSkill(pending) ? "不要了" : (action.label || "不用"), replied));
      } else if (action.decision === "snooze") {
        const label = action.label || "稍后";
        const btn = makeChip(label);
        btn.onclick = () => decideCard(pending, "snooze", { okTitle: "稍后再提醒你" });
        actionsRow.append(btn);
      }
    }
    if (actionsRow.childElementCount) nodes.push(actionsRow);
  } else {
    const localCodexId = localCodexThreadId(pending);
    if (localCodexId) {
      const btn = makeChip("在 Codex 中打开", { primary: true });
      btn.onclick = () => panelAction("open", "打开会话失败", () =>
        go.call("OpenCodexSession", localCodexId));
      chips.append(btn);
    }
    // 会话就在这里看，不跳网页：桌宠不一定在玄武那台电脑上，新玄武的网页里也没有这一页。
    const talk = session ? sessionTalk(session) : "";
    if (talk) {
      const open = state.rawOpenFor === pending.id;
      const btn = makeChip(open ? "收起会话" : "看会话", { primary: !localCodexId });
      btn.onclick = () => { state.rawOpenFor = open ? null : pending.id; render(); };
      chips.append(btn);
    }
    if (pending.primary) {
      const label = replied ? "还要办" : pending.primary.label;
      const btn = makeChip(label, { primary: !replied && !talk && !localCodexId });
      btn.onclick = () => decideCard(pending, pending.primary.decision, { okTitle: label });
      chips.append(btn);
    }
    for (const action of (pending.secondary || [])) {
      if (action.decision === "request_changes") continue;
      if (action.decision === "reject") {
        chips.append(rejectChip(pending, isSkill(pending) ? "不要了" : (action.label || "不用"), replied, { primary: !!replied }));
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
    const extras = [];
    if (session) {
      const key = session.data?.subject_key;
      if (key && state.status.subjects_version) {
        extras.push(...sessionActions(key));
      }
      if (session.data?.continuation?.can_reply !== false) {
        const asking = state.askXuanwuFor === pending.id;
        const btn = makeChip(asking ? `改回直接回 ${agentOf(pending)}` : `改问${state.name}`);
        btn.onclick = () => { state.askXuanwuFor = asking ? null : pending.id; render(); setTimeout(() => $("i-text").focus(), 20); };
        extras.push(btn);
      }
    }
    // 一行放得下（≤3 个）就平铺；多了把改问玄武收进「更多」。
    const folded = chips.childElementCount + extras.length > 3 && state.rawOpenFor !== pending.id && state.askXuanwuFor !== pending.id;
    if (!folded) chips.append(...extras);
    else {
      const open = state.moreOpenFor === pending.id;
      const more = makeChip(open ? "收起 ▴" : "更多 ▾");
      more.onclick = () => { state.moreOpenFor = open ? null : pending.id; render(); };
      chips.append(more);
      if (open) chips.append(...extras);
    }
    if (chips.childElementCount) nodes.push(chips);
  }
  fillPanel(el, nodes, head);
}

// 气泡分两段：顶栏和标题固定在上面，其余内容在下面单独滚动，滚到哪都看得到是哪件事、能直接关掉。
function fillPanel(el, nodes, headCount) {
  const head = document.createElement("div");
  head.className = "b-head";
  head.append(...nodes.slice(0, headCount));
  const scroll = document.createElement("div");
  scroll.className = "b-scroll";
  scroll.append(...nodes.slice(headCount));
  // 重建气泡（状态事件等随时触发 render）时保住项目搜索框的焦点、光标和列表滚动位置，免得打字打到一半断掉。
  const active = document.activeElement;
  const search = active?.classList?.contains("project-search") && el.contains(active)
    ? { start: active.selectionStart, end: active.selectionEnd } : null;
  const oldList = el.querySelector(".project-list");
  const listTop = oldList?.scrollTop || 0;
  const bubbleTop = oldList ? el.querySelector(".b-scroll")?.scrollTop || 0 : 0;
  el.replaceChildren(head, scroll);
  const list = scroll.querySelector(".project-list");
  if (list) {
    if (listTop) list.scrollTop = listTop;
    if (bubbleTop) scroll.scrollTop = bubbleTop;
  }
  const nextSearch = search && scroll.querySelector(".project-search");
  if (nextSearch) {
    nextSearch.focus({ preventScroll: true });
    try { nextSearch.setSelectionRange(search.start, search.end); } catch { /* 部分输入类型不支持选区 */ }
  }
  return scroll;
}

// ---------- 加急授权 ----------
// 已经报过「看见了」的倒计时，记到哪个版本：玄武重启过会重新数，要再报一次；中心的钟比这台电脑快多少毫秒。
const shownCountdowns = new Set();
let hubAhead = 0;
function reportCountdowns(cards) {
  const live = new Map(cards.filter(isCountdown).map((c) => [dismissKey(c), c]));
  for (const key of [...shownCountdowns]) if (!live.has(key)) shownCountdowns.delete(key);
  if (document.visibilityState !== "visible") return;
  // 一次只画出一张，画出来的那张才算。
  const [key, card] = [...live].find(([, c]) => c.id === state.urgentCursor) ?? [];
  if (!card || shownCountdowns.has(key)) return;
  shownCountdowns.add(key);
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    try {
      const at = Date.parse(JSON.parse(await go.call("Shown", card.id, card.updated_at))?.server_time);
      if (at) hubAhead = at - Date.now();
      render();
    } catch { setTimeout(() => { shownCountdowns.delete(key); render(); }, 1000); }
  }));
}
// 老中心只在握手时给语言；新中心切换语言时会推来新的 status。
const urgentWords = {
  "zh-CN": {
    approval: "要你授权", ready: "准备开始", soon: "马上开始", left: s => `${s} 秒后开始`,
    denyIn: time => `${time} 后自动拒绝`, expired: "已过期", reject: "拒绝", denied: "已拒绝", cancelled: "取消了，没有做",
  },
  "en-US": {
    approval: "Approval required", ready: "Getting ready", soon: "Starting now", left: s => `Starts in ${s}s`,
    denyIn: time => `Auto-deny in ${time}`, expired: "Expired", reject: "Deny", denied: "Denied", cancelled: "Cancelled before starting",
  },
};
let urgentTimer = 0;
const countdown = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function renderUrgent(cards) {
  const el = $("urgent");
  clearInterval(urgentTimer);
  urgentTimer = 0;
  const card = cards.find((c) => c.id === state.urgentCursor) || cards[0];
  el.classList.toggle("hidden", !card);
  reportCountdowns(card ? (state.urgentCursor = card.id, cards) : []);
  if (!card) return;
  const nodes = [];
  const index = cards.indexOf(card);
  const words = urgentWords[/^en(?:-|$)/i.test(state.status.language || state.language) ? "en-US" : "zh-CN"];
  el.ariaLabel = card.label || words.approval;
  const top = makeTopBar("err", card.label || words.approval, "", {
    nav: cards.length > 1 ? {
      index, total: cards.length,
      onStep: (d) => { state.urgentCursor = cards[(index + d + cards.length) % cards.length].id; render(); },
    } : null,
  });
  if (isCountdown(card)) {
    const left = document.createElement("span");
    left.className = "u-left";
    const tick = () => {
      const s = Math.ceil((Date.parse(card.expires_at) - Date.now() - hubAhead) / 1000);
      left.textContent = !card.expires_at ? card.progress?.stage || words.ready : s > 0 ? words.left(s) : words.soon;
      left.classList.toggle("soon", !!card.expires_at);
    };
    tick();
    if (card.expires_at) urgentTimer = setInterval(tick, 250);
    top.append(left);
  } else if (card.expires_at) {
    const left = document.createElement("span");
    left.className = "u-left";
    const tick = () => {
      const ms = Date.parse(card.expires_at) - Date.now();
      left.textContent = ms > 0 ? words.denyIn(countdown(ms)) : words.expired;
      left.classList.toggle("soon", ms < 60_000);
      if (ms <= 0) { clearInterval(urgentTimer); urgentTimer = 0; render(); }
    };
    tick();
    urgentTimer = setInterval(tick, 1000);
    top.append(left);
  }
  nodes.push(top);
  if (state.doneNote) nodes.push(doneNoteEl());
  const title = document.createElement("h3");
  title.className = "b-title";
  title.textContent = card.headline;
  nodes.push(title);
  const head = nodes.length;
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
    const defId = defaultChoiceId(card);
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
    const btn = makeChip(action.label || words.reject);
    btn.classList.add("deny");
    btn.onclick = () => decideCard(card, "reject", { okTitle: isCountdown(card) ? words.cancelled : action.label || words.denied });
    chips.append(btn);
  }
  nodes.push(chips);
  fillPanel(el, nodes, head);
}

function makeTopBar(tone, tag, src, { nav = null, switchTab = null, onClose = null } = {}) {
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
  if (switchTab) {
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "b-switch";
    sw.textContent = switchTab.label;
    if (switchTab.title) sw.title = switchTab.title;
    sw.onclick = switchTab.onClick;
    top.append(sw);
  }
  if (nav) {
    const n = document.createElement("span");
    n.className = "b-nav";
    const prev = document.createElement("button");
    const move = nav.onStep || step;
    prev.type = "button"; prev.className = "b-icon"; prev.textContent = "‹"; prev.onclick = () => move(-1);
    const pos = document.createElement("span");
    pos.textContent = `${nav.index + 1}/${nav.total}`;
    const next = document.createElement("button");
    next.type = "button"; next.className = "b-icon"; next.textContent = "›"; next.onclick = () => move(1);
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

// 「不用 / 拒绝」：一般卡一键关闭（已回复过的传 handled，其余传 ignore，避免后端报「请选择不用的原因」）；
// 审阅卡（review_kind）拒绝必须写一句意见，点了先切到写意见，下面的输入框发出去才拒绝。
function rejectChip(card, label, replied, { primary = false } = {}) {
  if (card.review_kind) {
    const writing = state.rejectingFor === card.id;
    const btn = makeChip(writing ? "取消拒绝" : label);
    btn.onclick = () => {
      state.rejectingFor = writing ? null : card.id;
      state.dockOpen = true;
      render();
      if (!writing) setTimeout(() => $("i-text").focus(), 20);
    };
    return btn;
  }
  const btn = makeChip(label, { primary });
  btn.onclick = () => {
    const reason = rejectNeedsReason(card) ? (replied ? "handled" : "ignore") : "";
    decideCard(card, "reject", { reason, okTitle: label });
  };
  return btn;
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

function flashNotice(title, body = "", { ok = true, ms = 5000, completed = false, log = false, ignoreHover = false, passive = false } = {}) {
  clearTimeout(noticeTimer);
  const notice = { title, body, ok, completed, passive, at: new Date().toISOString(), seen: false };
  state.notice = notice;
  if (log) {
    state.noticeLog.push(notice);
    if (state.noticeLog.length > 20) state.noticeLog.shift();
  }
  render();
  const expire = () => {
    if (state.notice !== notice) return;
    if (!ignoreHover && bubbleHover) { noticeTimer = setTimeout(expire, 1500); return; }
    if (log && !notice.seen) state.unseenNotices = true;
    state.notice = null;
    if (!passive && !visiblePendingCard() && !state.activeReplyId && !$("i-text").value.trim()) {
      state.dockOpen = false;
      state.toolsOpen = false;
      state.skinOpen = false;
      state.quietOpen = false;
    }
    render();
  };
  noticeTimer = setTimeout(expire, ms);
}

let doneNoteTimer = 0;
function showDoneNote(text) {
  clearTimeout(doneNoteTimer);
  state.doneNote = text;
  doneNoteTimer = setTimeout(() => { state.doneNote = null; render(); }, 2600);
}
function doneNoteEl() {
  const note = document.createElement("div");
  note.className = "b-note b-done";
  note.textContent = `✓ ${state.doneNote} · 下一条`;
  return note;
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
    for (const it of page.items) noteSaid(it);
    state.status = page.status || state.status;
    state.errors.delete("feed");
    if (state.historyOpen && state.conn.state === "online") {
      const ticket = state.todayTicket;
      go.call("UnknownActions").then((raw) => {
        if (!state.historyOpen || ticket !== state.todayTicket) return;
        const { rows } = JSON.parse(raw);
        if (Array.isArray(rows)) { state.unknownActions = rows; render(); }
      }).catch(() => {});
      go.call("SessionCorrections").then((raw) => {
        if (!state.historyOpen || ticket !== state.todayTicket) return;
        const { rows } = JSON.parse(raw);
        if (Array.isArray(rows)) { state.sessionCorrections = rows; render(); }
      }).catch(() => {});
    }
  } catch (err) {
    reportError("feed", "加载待办失败", err, true);
  }
  render();
}

/**
 * 这条玄武消息是不是在回你刚问的那句：中心按回合给 id，你那句是 `<回合>:0`，回复是 `<回合>:1`。
 * 只认这一对，别的消息（主动提醒、完成通知）即便正好在等回复时到达，也不当成回复。
 */
function isPendingReply(item) {
  if (!state.waitingReply || typeof item.id !== "string" || !item.id.endsWith(":1")) return false;
  const asked = state.items.get(item.id.slice(0, -2) + ":0");
  return asked?.type === "message" && asked.role === "user" && (asked.text || "") === state.lastPrompt;
}

/** 记下已经摆在按钮上面的话，点完回到对话里就不再弹一次。 */
function noteSaid(item) {
  if (item.type === "card" && item.card.tone === "xuanwu") state.shownSaid.add(item.card.headline);
}

// 旧中枢可能只发来记忆引用里的会话编号。只在完成摘要全是这类编号时退回标题，保留正文中的编号。
function sessionNoticeBody(body = "") {
  const ids = body.trim().split(/\s+/);
  if (ids.length > 1 && body.endsWith("…") && /^[a-f0-9-]*…$/i.test(ids.at(-1))) ids.pop();
  return ids.every(id => /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) ? "" : body;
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

  noteSaid(item);
  const isXuanwuMsg = item.type === "message" && item.role === "xuanwu";
  if (state.booted && isXuanwuMsg) {
    const prevText = before?.type === "message" ? (before.text || "") : "";
    const nextText = item.text || "";
    // 只有真正新到达或正在流式更新的回复才展示，不把历史旧消息顶出来
    const isReply = isPendingReply(item);
    // 刚才已经摆在按钮上面看过了，点完回到对话里，不再弹一次。
    if (!isReply && !before && state.shownSaid.has(nextText)) { render(); return; }
    if (nextText && nextText !== prevText && (isReply || state.activeReplyId === item.id || !before || !prevText)) {
      const isProactive = !isReply && state.activeReplyId !== item.id;
      // 正等着回答时来的别的消息（主动提醒、完成通知）不抢气泡、不顶掉提问标题，记成没看的提醒；免打扰时同样。
      if (isProactive && (state.quiet || state.waitingReply)) {
        state.unseenNotices = true;
        render();
        return;
      }
      clearTimeout(thinkingTimer);
      if (isReply) {
        state.replyPromptFor = item.id;
      } else if (isProactive) {
        state.lastPrompt = "";
        state.replyPromptFor = null;
      }
      if (state.activeReplyId !== item.id) state.replySeen = false;
      state.waitingReply = false;
      state.activeReplyId = item.id;
      state.bubbleTab = null;
      state.notice = null;
      render();
      return;
    }
  } else if (
    state.booted
    && item.type === "card"
    && item.card.kind === "delivered"
    && item.card.subject_ref?.type !== "handoff"
    && (before?.card?.kind !== "delivered" ||
      (item.card.subject_ref?.type === "agent_session" && item.card.updated_at > before.card.updated_at))
  ) {
    // handoff 交付结果由大脑经 matter_deliver 用人话播报，这里不再用「办完了 · ...」模板重复弹一遍和写入最近对话。
    if (state.quiet) { render(); return; }
    const session = item.card.subject_ref?.type === "agent_session";
    const failed = item.card.tone === "problem";
    const review = item.card.facts?.some((fact) => fact.key === "review");
    const facts = session ? [] : review ? (item.card.evidence || []).map((one) => `${one.label} · ${one.text}`) : (item.card.facts || []).map((f) => f.value);
    const prefix = failed ? (item.card.label || "没完成") + " · " : session || review ? "" : "办完了 · ";
    const title = prefix + (item.card.headline || "");
    const body = session ? sessionNoticeBody(item.card.body) : item.card.body;
    flashNotice(title, [body, ...facts].filter(Boolean).join("\n").slice(0, 300), { ok: !failed, ms: 8000, completed: !failed, log: true, passive: true });
    return;
  } else if (state.booted && !before && item.type === "brief" && !item.read_at) {
    const briefTitle = { morning: "早报", evening: "晚报", manual: "简报" }[item.kind] || item.title || "简报";
    const briefBody = (item.body || item.summary || "").trim();
    if (!briefBody) { render(); return; }
    if (state.quiet) {
      state.noticeLog.push({ title: briefTitle, body: briefBody, ok: true, completed: false, at: item.at || new Date().toISOString(), seen: false });
      if (state.noticeLog.length > 20) state.noticeLog.shift();
      state.unseenNotices = true;
      render();
      return;
    }
    flashNotice(briefTitle, briefBody, { ok: true, ms: 15000, log: true, passive: true });
    return;
  }

  if (state.booted && item.type === "card" && isUrgentApproval(item.card) && !isCountdown(item.card) && before?.card?.id !== item.card.id) {
    // 新的授权请求：走到你跟前、点头，再发一条系统通知，免得窗口被挡住时错过。
    void approachForMessage();
    nod();
    go.call("Alert", item.card.label || "要你授权", [item.card.headline, item.card.body].filter(Boolean).join("\n").slice(0, 240)).catch(() => {});
  }
  if (state.booted && item.type === "card" && bubbleWorthy(item.card) && (!before?.card || !bubbleWorthy(before.card))) {
    // 新来的待定卡：缩着的气泡重新展开，让你看到这张新的；若与当前回复是同一件事，直接切进卡片视图。
    state.collapsed = false;
    const curReply = state.activeReplyId ? state.items.get(state.activeReplyId) : null;
    if (!$("i-text").value.trim() || isSameMatterReply(curReply, item.card)) state.cursor = item.card.id;
    if (isSameMatterReply(curReply, item.card)) state.bubbleTab = null;
    maybeApproach();
  }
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

function openWeb() {
  return panelAction("open", "打开工作台失败", () => go.call(demo ? "OpenWeb" : "OpenWorkspace"));
}

function updateConnection(c) {
  state.conn = c;
  if (c.state === "error") reportError("connection", "", c.message || "连不上玄武中心", true);
  else if (c.state === "online") state.errors.delete("connection");
}

// ---------- 交互动作 ----------
const APPROVE_WORDS = /^(好|好的|好啊|行|可以|ok|okay|嗯|同意|去吧|干吧|发吧|就这样)[。.!！~～]*$/i;

/**
 * 卡片的默认选项。没有 default_choice 时一般取第一个；但「选项目」卡没给建议项目就不能替人选，
 * 否则回一句「好」会把任务建进列表里排第一的、不相干的项目。
 */
function defaultChoiceId(card) {
  const choices = Array.isArray(card?.choices) ? card.choices : [];
  if (card?.intent === "watch_pick" || card?.intent === "delivery_ready") return "";
  if (card?.default_choice) return card.default_choice;
  if (choices.length && choices.every((c) => String(c.id || "").startsWith("project:"))) return "";
  return choices[0]?.id || "";
}

async function decideCard(card, decision, { reason = "", instruction = "", choiceId = "", okTitle = "已处理", clearInputText = "" } = {}) {
  state.busy = true;
  render();
  try {
    await go.call("Decide", card.id, decision, card.updated_at, reason, instruction, choiceId);
    state.errors.delete("card:" + card.id);
    const input = $("i-text");
    if (clearInputText && input.value.trim() === clearInputText) input.value = "";
    dismiss(card);
    state.items.delete(card.id);
    const curReply = state.activeReplyId ? state.items.get(state.activeReplyId) : null;
    if (isSameMatterReply(curReply, card)) clearActiveReply();
    state.switchOpenFor = null;
    state.projectOpenFor = null;
    state.projectQuery = "";
    state.snoozeMenu = null;
    state.correctMenu = null;
    state.rejectingFor = null;
    state.moreOpenFor = null;
    state.cursor = null;
    if (state.urgentCursor === card.id) state.urgentCursor = null;
    nod();
    const rest = (isUrgentApproval(card) ? urgentCards() : pendingCards())
      .filter((c) => c.id !== card.id && !state.dismissed.has(dismissKey(c)));
    if (rest.length && (isUrgentApproval(card) || !state.collapsed)) showDoneNote(okTitle);
    else {
      if (!input.value.trim()) {
        state.dockOpen = false;
        state.toolsOpen = false;
        state.skinOpen = false;
        state.quietOpen = false;
      }
      flashNotice(okTitle, card.headline, { ok: true, ms: state.shouldReturn ? 1200 : 1800, ignoreHover: true });
    }
    return true;
  } catch (err) {
    reportError("card:" + card.id, "处理失败", err);
    if (/HTTP 409|已经不在了|已经变了|已处理/i.test(String(err?.message || err))) {
      void loadFeed();
    }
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

function sessionActions(key) {
  const extras = [];
  for (const [mode, label] of [["review", "帮我独立看看"], ["watch", "等下一版"], ["takeover", "接手修改"]]) {
    const open = state.reviewForm?.key === key && state.reviewForm.mode === mode;
    const btn = makeChip(open ? "收起" : label);
    btn.onclick = () => {
      state.reviewForm = open ? null : { key, mode, root: createReviewForm(key, mode) };
      render();
    };
    extras.push(btn);
  }
  return extras;
}

function createReviewForm(key, mode = "review") {
  const watch = mode === "watch", takeover = mode === "takeover";
  const root = document.createElement("div");
  root.className = "b-review";
  const control = (tag, label, placeholder = "") => {
    const el = document.createElement(tag);
    el.className = "project-search";
    el.setAttribute("aria-label", label);
    if (placeholder) el.placeholder = placeholder;
    return el;
  };
  const commits = reviewPicker(watch ? "从哪个提交往后等" : "选一个提交");
  const purpose = takeover ? "接下来要改什么" : "要核对什么";
  const want = control("textarea", purpose, purpose);
  const path = control("input", "要等的文件", "仓库内的文件路径");
  const deadline = control("input", "最晚报告时间");
  deadline.type = "datetime-local";
  const files = control("textarea", "要看的文件", "留空就看提交改过的文件");
  const base = control("input", "比较基线", "比较基线（合并提交需填）");
  const status = document.createElement("div");
  status.className = "b-meta";
  status.setAttribute("role", "status");
  status.textContent = "正在找提交…";
  const label = watch ? "开始等版" : takeover ? "登记接手" : "开始评审";
  const send = makeChip(label, { primary: true });
  send.disabled = true;
  const actions = document.createElement("div");
  actions.className = "chips";
  actions.append(send);
  if (takeover) root.append(want);
  else if (watch) root.append(commits.root, path, "最晚报告时间（本机）", deadline);
  else root.append(commits.root, want, files, base);
  root.append(actions, status);
  let scope = "", version = "", pending = "";
  const current = async () => scope === await go.call("ReviewScope");
  const storeKey = () => `xuanwu.review.${scope}.${key}`;
  let withdraw, ready = false;
  const load = async () => {
    const page = JSON.parse(await go.call("ReviewCommits", key));
    if (!await current() || page.subjectKey !== key) return;
    version = page.version;
    ready = !!version && (takeover || page.commits.length > 0);
    if (!takeover) commits.load(page.commits);
    status.textContent = takeover ? "确认后等原会话停下，另开会话修改，只留在本机。" : page.commits.length ? "" : "还没有可选的提交";
  };
  const sync = async (receipt) => {
    if (!pending || receipt?.subjectKey !== key || receipt.requestId !== pending || localStorage.getItem(storeKey()) !== pending) return false;
    const rejected = receipt.state === "rejected";
    if (!rejected && (receipt.state !== "applied" || !(receipt.result?.deliveryId || receipt.result?.todoId && receipt.result.rev))) return false;
    localStorage.removeItem(storeKey());
    pending = "";
    if (withdraw) withdraw.hidden = true;
    if (rejected) {
      send.textContent = label;
      if (!version) await load();
      status.textContent = "这次请求已撤回，可以重新提交。";
      return true;
    }
    status.textContent = receipt.result.deliveryId ? "已登记评审，结果会另行送来。"
      : receipt.result.actionRef ? "已登记接手，等你核对范围并确认。" : "已开始等下一版。";
    send.hidden = true;
    return true;
  };
  const lookup = async (close = false) => {
    const raw = close ? await go.call("CloseUnreceived", key, pending) : await go.call("ReviewReceipt", pending);
    if (!raw || !await current()) return false;
    const receipt = JSON.parse(raw);
    if (close || receipt.state !== "missing" || receipt.requestId !== pending) return sync(receipt);
    if (!withdraw) {
      withdraw = makeChip("撤回未收到的请求");
      actions.append(withdraw);
      withdraw.onclick = async () => {
        if (!pending || withdraw.hidden || send.disabled || state.conn.state !== "online") return;
        send.disabled = withdraw.disabled = true;
        try {
          if (!await current() || localStorage.getItem(storeKey()) !== pending) {
            status.textContent = "这次请求已变，请重新打开。";
          } else if (!await lookup(true)) status.textContent = "还没确认是否撤回，可以再查。";
        } catch (error) { status.textContent = String(error); }
        finally { withdraw.disabled = false; send.disabled = !pending && !ready; }
      };
    }
    withdraw.hidden = false;
    status.textContent = "还没查到。可以再查，也可以撤回还没收到的请求。已经受理的会继续办。";
    return true;
  };
  send.onclick = async () => {
    if (send.hidden || send.disabled || state.conn.state !== "online") { status.textContent = "连上玄武再试。"; return; }
    send.disabled = true;
    try {
      if (!await current()) { status.textContent = "设备连接换了，请重新打开。"; return; }
      if (pending) {
        if (!await lookup()) status.textContent = "还没确认是否登记，可以再查。";
        return;
      }
      const paths = [...new Set(files.value.split(/\r?\n/).map((one) => one.trim()).filter(Boolean))];
      const reportBy = new Date(deadline.value).getTime();
      if (!takeover && !commits.value) { status.textContent = "请先选提交。"; return; }
      if (!watch && !want.value.trim()) { status.textContent = "请填写要求。"; return; }
      if (watch && (!path.value.trim() || !Number.isFinite(reportBy) || reportBy <= Date.now())) {
        status.textContent = "请填文件和将来的报告时间。";
        return;
      }
      if (localStorage.getItem(storeKey())) { status.textContent = "已有待查请求，请重新打开。"; return; }
      const requestId = newMessageId();
      localStorage.setItem(storeKey(), requestId);
      pending = requestId;
      status.textContent = "正在登记…";
      const raw = takeover ? await go.call("TakeoverSession", key, version, pending, want.value.trim())
        : watch ? await go.call("WatchNext", key, version, pending, path.value.trim(), commits.value, reportBy)
        : await go.call("StartReview", key, version, pending, commits.value, base.value.trim(), want.value.trim(), paths);
      if (!await current()) return;
      const receipt = JSON.parse(raw);
      if (receipt.state === "rejected" && receipt.requestId === pending && localStorage.getItem(storeKey()) === pending) {
        localStorage.removeItem(storeKey());
        pending = "";
        status.textContent = receipt.reason || "这次没登记。";
      } else if (!await sync(receipt)) status.textContent = "还没确认是否登记，可以再查。";
    } catch (error) {
      if (pending && !await lookup().catch(() => false)) status.textContent = "还没确认是否登记，可以再查。";
      else if (!pending && !send.hidden) status.textContent = String(error);
    } finally {
      if (pending) send.textContent = "查这次请求";
      send.disabled = !pending && !ready;
    }
  };
  go.call("ReviewScope").then(async (binding) => {
    if (!binding) throw Error("还没连上玄武");
    scope = binding;
    pending = localStorage.getItem(storeKey()) || "";
    if (pending) {
      send.textContent = "查这次请求";
      send.disabled = false;
      status.textContent = "上次的会话操作还没确认。";
      return;
    }
    await load();
    send.disabled = !ready;
  }).catch((error) => { status.textContent = String(error); });
  return root;
}

// 候选项留在气泡的可滚动区域内，桌宠的透明窗口不会截掉弹出层，也不用增加点击穿透区域。
function reviewPicker(label) {
  const root = document.createElement("div");
  root.className = "review-picker";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "project-search review-trigger";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-label", label);
  trigger.setAttribute("aria-expanded", "false");
  trigger.textContent = label;
  trigger.disabled = true;
  const list = document.createElement("div");
  list.className = "project-list review-options";
  list.id = "review-commits";
  list.hidden = true;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", label + "列表");
  trigger.setAttribute("aria-controls", list.id);
  root.append(trigger, list);
  let rows = [], active = 0, selected = 0;
  function close() {
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
  }
  function highlight(index) {
    rows[active].removeAttribute("data-active");
    active = index;
    rows[index].setAttribute("data-active", "");
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-activedescendant", rows[index].id);
    if (list.hidden) {
      list.hidden = false;
      root.scrollIntoView({ block: "nearest" });
    }
    rows[index].scrollIntoView({ block: "nearest" });
  }
  function choose(index) {
    rows[selected].setAttribute("aria-selected", "false");
    selected = index;
    const row = rows[index];
    row.setAttribute("aria-selected", "true");
    trigger.value = row.value;
    trigger.title = trigger.textContent = row.textContent;
    close();
    trigger.scrollIntoView({ block: "nearest" });
  }
  trigger.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
  trigger.onclick = () => {
    trigger.focus({ preventScroll: true });
    if (list.hidden) highlight(selected);
    else close();
  };
  trigger.onblur = close;
  trigger.onkeydown = (event) => {
    if (event.isComposing) return;
    const key = event.key;
    if (key === "ArrowDown" || key === "ArrowUp") {
      const step = key === "ArrowDown" ? 1 : -1;
      highlight(list.hidden ? selected : (active + step + rows.length) % rows.length);
    } else if (key === "Home" || key === "End") highlight(key === "Home" ? 0 : rows.length - 1);
    else if (list.hidden) return;
    else if (key === "Escape") close();
    else if (key === "Enter" || key === " ") choose(active);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  function load(commits) {
    active = selected = 0;
    trigger.disabled = !commits.length;
    trigger.value = "";
    list.textContent = "";
    rows = [{ sha: "", title: label }, ...commits].map(({ sha, title }, index) => {
      const row = document.createElement("div");
      row.className = "project-item";
      row.id = list.id + "-" + index;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === selected));
      row.value = sha;
      row.title = row.textContent = sha ? `${sha.slice(0, 12)} ${title}` : title;
      row.onmousedown = (event) => event.preventDefault();
      row.onclick = () => choose(index);
      return row;
    });
    list.append(...rows);
  }
  return { root, load, get value() { return trigger.value; } };
}

// 会话最近三轮，你说的和它答的。
function sessionTalk(info) {
  const turns = Array.isArray(info?.data?.turns) ? info.data.turns : [];
  const name = { claude: "Claude", codex: "Codex" }[info?.data?.agent] || "它";
  return turns.slice(-3).flatMap((turn) => [["你", turn?.user], [name, turn?.assistant]])
    .map(([who, text]) => [who, String(text || "").trim()]).filter(([, text]) => text)
    .map(([who, text]) => `**${who}**\n\n${text}`).join("\n\n");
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
    dismiss(card);
    state.items.delete(card.id);
    state.cursor = null;
    state.rawOpenFor = null;
    state.dockOpen = false;
    nod();
    const queued = msg?.status === "sending" && msg.reason;
    flashNotice(queued ? `排上了 · ${agentOf(card)}` : `已交给 ${agentOf(card)}，它接着干`, queued ? msg.reason : card.headline, { ok: true, ms: state.shouldReturn ? 1600 : 4000, ignoreHover: state.shouldReturn });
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
  undismiss(next);
  state.collapsed = false;
  state.cursor = next.id;
  state.switchOpenFor = null;
  state.snoozeMenu = null;
  state.correctMenu = null;
  render();
}

function collapseAll() {
  if (visiblePendingCard()) state.collapsed = true;
  state.dockOpen = false;
  state.quietOpen = false;
  state.moreOpenFor = null;
  state.snoozeMenu = null;
  state.correctMenu = null;
  state.toolsOpen = false;
  state.skinOpen = false;
  state.historyOpen = false;
  state.historyTop = null;
  clearActiveReply();
  state.waitingReply = false;
  clearTimeout(thinkingTimer);
  state.notice = null;
  render();
}

let bubbleHover = false;
for (const id of ["bubble", "urgent", "dock"]) {
  $(id).addEventListener("mouseenter", () => {
    bubbleHover = true;
    noteAttention();
    if (state.notice) state.notice.seen = true;
    if (state.activeReplyId) state.replySeen = true;
  });
  $(id).addEventListener("mouseleave", () => { bubbleHover = false; noteAttention(); });
  $(id).addEventListener("pointerdown", noteAttention);
}

$("i-text").addEventListener("input", () => {
  noteAttention();
  $("i-send").disabled = state.busy || (!$("i-text").value.trim() && !state.attachments.length);
  lookMention();
});

// ---------- 打 @ 点名派给谁、哪个项目 ----------
const mention = { all: [], shown: [], chosen: 0, asked: false };

/** 输入框里这句话是跟哪张卡有关的；带附件时一律是跟玄武说。 */
const inputCard = () => (state.attachments.length || $("bubble").dataset.mode !== "card" ? null : visiblePendingCard());
const wantsChanges = (card) => (card.intent === "reply" || isSkill(card)) && (card.secondary || []).some((a) => a.decision === "request_changes");
/** 只有跟玄武说话才点名。写拒绝原因、直接回会话、改草稿时，@ 就是普通的字。 */
function talkingToXuanwu() {
  const card = inputCard();
  return !card || (state.rejectingFor !== card.id && !directReplyTarget(card) && !wantsChanges(card));
}
const mentionNow = () => (document.activeElement !== $("i-text") || $("dock").classList.contains("hidden") || !talkingToXuanwu() ? null : mentionAt($("i-text").value, $("i-text").selectionStart));

function closeMentions() {
  $("mentions").classList.add("hidden");
  $("i-text").setAttribute("aria-expanded", "false");
  $("i-text").removeAttribute("aria-activedescendant");
  queueRegions();
}
function paintMentions() {
  const at = mentionNow();
  mention.shown = at ? pickMentions(mention.all, at.word) : [];
  const box = $("mentions");
  if (!mention.shown.length) { if (!box.classList.contains("hidden")) closeMentions(); return; }
  mention.chosen = Math.min(mention.chosen, mention.shown.length - 1);
  box.replaceChildren(...mention.shown.map((one, i) => {
    const row = document.createElement("div");
    row.className = "m-row";
    row.id = `mention-${i}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(i === mention.chosen));
    row.setAttribute("aria-disabled", String(one.off));
    const name = document.createElement("strong");
    name.textContent = one.name;
    row.append(name);
    if (!one.project) {
      const id = document.createElement("code");
      id.textContent = `@${one.id}`;
      row.append(id);
    }
    if (one.note) {
      const more = document.createElement("small");
      more.textContent = [one.note, one.also.length && `也叫 ${one.also.join("、")}`].filter(Boolean).join("，");
      row.append(more);
    }
    // 按下就选，输入框不丢焦点。
    row.onpointerdown = (e) => { e.preventDefault(); chooseMention(one); };
    row.onmousedown = (e) => e.preventDefault();
    return row;
  }));
  box.classList.remove("hidden");
  const under = document.body.classList.contains("below") && window.innerHeight - $("input-pill").getBoundingClientRect().bottom >= box.offsetHeight + 12;
  box.classList.toggle("under", under);
  $("i-text").setAttribute("aria-expanded", "true");
  $("i-text").setAttribute("aria-activedescendant", `mention-${mention.chosen}`);
  box.children[mention.chosen].scrollIntoView({ block: "nearest" });
  queueRegions();
}
function chooseMention(one) {
  const input = $("i-text");
  const next = mentionNow()?.put(one.id);
  if (next) { input.value = next.text; input.setSelectionRange(next.caret, next.caret); }
  mention.asked = false;
  noteAttention();
  closeMentions();
}
function lookMention() {
  const open = !!mentionNow();
  // 每次重新打 @ 都问一遍，刚装上、刚修好的也看得到。问不到就不弹。
  if (open && !mention.asked) {
    go.call("Agents").then((raw) => { mention.all = mentionOptions(JSON.parse(raw)); }, () => { mention.all = []; }).then(paintMentions);
  }
  mention.asked = open;
  mention.chosen = 0;
  paintMentions();
}
$("i-text").addEventListener("blur", closeMentions);
$("i-text").addEventListener("click", () => { if (!$("mentions").classList.contains("hidden")) paintMentions(); });
/** 名单开着时，上下、回车、Tab、Esc 归它管。 */
$("i-text").addEventListener("keydown", (e) => {
  if ($("mentions").classList.contains("hidden") || e.isComposing || e.keyCode === 229) return;
  const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (move) { mention.chosen = (mention.chosen + move + mention.shown.length) % mention.shown.length; paintMentions(); }
  else if (e.key === "Enter" || e.key === "Tab") chooseMention(mention.shown[mention.chosen]);
  else if (e.key === "Escape") closeMentions();
  else return;
  e.preventDefault();
  e.stopPropagation();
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
  const card = inputCard();

  if (card && state.rejectingFor === card.id) {
    await decideCard(card, "reject", { instruction: text, okTitle: "已拒绝", clearInputText: text });
    return;
  }

  const sessionTarget = card ? directReplyTarget(card) : "";
  if (sessionTarget) {
    await replySession(card, sessionTarget, text);
    return;
  }

  if (card && APPROVE_WORDS.test(text) && card.primary?.decision === "approve") {
    const hasChoices = Array.isArray(card.choices) && card.choices.length > 0;
    const choiceId = hasChoices ? defaultChoiceId(card) : "";
    if (hasChoices && !choiceId) {
      flashNotice("先选一个项目", "点下面的项目按钮，告诉我建在哪个项目里", { ok: false, ms: 4000 });
      return;
    }
    await decideCard(card, "approve", { choiceId, okTitle: "好，交给我了", clearInputText: text });
    return;
  }
  if (card && wantsChanges(card)) {
    await decideCard(card, "request_changes", { instruction: text, okTitle: "我照这个改一下", clearInputText: text });
    return;
  }

  state.busy = true;
  if (attached) { state.attachmentMessage = "正在发送附件…"; input.disabled = true; }
  state.lastPrompt = text;
  state.replyPromptFor = null;
  state.replySeen = true;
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
    clearTimeout(thinkingTimer);
    thinkingTimer = setTimeout(() => {
      if (!state.waitingReply) return;
      state.waitingReply = false;
      flashNotice(`${state.name}还没回音`, "回复到了会自己弹出来，也可以点「记录」看。", { ok: false, ms: 8000, log: true });
    }, THINKING_TIMEOUT_MS);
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
  if (!state.toolsOpen) { state.skinOpen = false; state.quietOpen = false; }
  render();
};
function showTool(panel) {
  if (state.historyOpen && panel) state.historyTop = $("bubble").querySelector(".b-scroll")?.scrollTop;
  if (!panel) state.historyTop = null;
  state.historyOpen = panel === "history";
  state.skinOpen = panel === "skin";
  state.quietOpen = panel === "quiet";
}
$("t-history").onclick = () => {
  showTool(state.historyOpen ? null : "history");
  const ticket = ++state.todayTicket;
  state.todayTodos = [];
  state.unknownActions = [];
  state.sessionCorrections = [];
  if (state.historyOpen) {
    state.unseenNotices = false;
    go.call("TodayTodos").then((raw) => {
      if (!state.historyOpen || ticket !== state.todayTicket) return;
      const { todos } = JSON.parse(raw);
      state.todayTodos = Array.isArray(todos) ? todos : [];
      render();
    }).catch(() => {});
    go.call("UnknownActions").then((raw) => {
      if (!state.historyOpen || ticket !== state.todayTicket) return;
      const { rows } = JSON.parse(raw);
      state.unknownActions = Array.isArray(rows) ? rows : [];
      render();
    }).catch(() => {});
    go.call("SessionCorrections").then((raw) => {
      if (!state.historyOpen || ticket !== state.todayTicket) return;
      const { rows } = JSON.parse(raw);
      state.sessionCorrections = Array.isArray(rows) ? rows : [];
      render();
    }).catch(() => {});
  }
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
  showTool(state.skinOpen ? null : "skin");
  render();
};
$("t-quiet").onclick = () => {
  showTool(state.quietOpen ? null : "quiet");
  render();
};

function minutesUntilMorning() {
  const now = new Date();
  const at = new Date(now);
  at.setHours(9, 0, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return Math.ceil((at - now) / 60000);
}

function applyQuiet(q) {
  state.quiet = !!q?.on;
  state.quietUntil = q?.on ? (q.until || "") : "";
}

const hhmm = (iso) => new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
function historyTime(iso) {
  const at = new Date(iso);
  const today = new Date();
  if (at.toDateString() === today.toDateString()) return hhmm(iso);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const year = at.getFullYear() === today.getFullYear() ? "" : at.getFullYear() + "年";
  const day = at.toDateString() === yesterday.toDateString() ? "昨天" : year + (at.getMonth() + 1) + "月" + at.getDate() + "日";
  return day + " " + hhmm(iso);
}
function quietLabel() {
  if (!state.quiet) return "";
  if (!state.quietUntil) return "免打扰中";
  const until = new Date(state.quietUntil);
  const sameDay = until.toDateString() === new Date().toDateString();
  return `免打扰到${sameDay ? "" : "明天"} ${hhmm(state.quietUntil)}`;
}

function renderQuietPop() {
  const box = $("quiet-pop");
  box.classList.toggle("hidden", !state.quietOpen);
  if (!state.quietOpen) return;
  const head = document.createElement("div");
  head.className = "b-meta";
  head.textContent = state.quiet ? `${quietLabel()}。只亮角标，不冒泡；要你授权的照样弹。` : "只亮角标，不冒泡；要你授权的照样弹。";
  const chips = document.createElement("div");
  chips.className = "chips";
  const opts = [["1 小时", 60], ["到明早 9 点", minutesUntilMorning()], ["一直", -1]];
  if (state.quiet) opts.push(["恢复打扰", 0]);
  for (const [label, minutes] of opts) {
    const btn = makeChip(label, { primary: minutes === 0 });
    btn.onclick = () => panelAction("quiet", "设置免打扰失败", async () => {
      applyQuiet(await go.call("SetQuiet", minutes));
      state.quietOpen = false;
    });
    chips.append(btn);
  }
  box.replaceChildren(head, chips);
}
$("t-web").onclick = () => {
  state.toolsOpen = false;
  render();
  openWeb();
};

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") collapseAll();
});

// ---------- 拖动与点击 ----------
let drag = null;
$("pet").addEventListener("mouseenter", () => { state.hovering = true; syncRoamPause(); updatePose(); });
$("pet").addEventListener("mouseleave", () => {
  state.hovering = false;
  syncRoamPause();
  updatePose();
  if (canReturn() && !state.returning) void returnFromMessage();
});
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
    state.shouldReturn = false;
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
    state.collapsed = false;
    noteAttention();
    const cards = pendingCards();
    if (cards.length) {
      state.cursor = cards[0].id;
      undismiss(cards[0]);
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
const REGION_IDS = ["pet", "error-bar", "urgent", "bubble", "input-pill", "attachments", "mentions", "tools-bar", "skin-pop", "quiet-pop"];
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
  if (c.state === "online" && was !== "online") loadConnectedFeed();
  else render();
});
go.on("quiet", (q) => { state.quiet = q; if (!q) state.quietUntil = ""; render(); });
go.on("quietState", (q) => { applyQuiet(q); render(); });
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
  showTool("skin");
  render();
});
go.on("focusInput", () => {
  state.dockOpen = true;
  render();
  setTimeout(() => $("i-text").focus(), 20);
});

(async () => {
  try { state.host = await go.call("HostName"); } catch {}
  // 内置工作台直接唤起主窗口，独立桌宠仍按原来的规则打开本机网页。
  try {
    const builtIn = !demo && await go.call("HasWorkspace");
    if (builtIn) $("t-web").textContent = "工作台";
    $("t-web").classList.toggle("hidden", !builtIn && !(await go.call("WebHere")));
  } catch {}
  try { applySkin(await go.call("Skin")); } catch { applySkin(state.skin); }
  try { state.roaming = !!(await go.call("IsRoaming")); } catch {}
  try { updateConnection(await go.call("Connection")); } catch (err) { reportError("connection", "读取连接状态失败", err); }
  try { applyQuiet(await go.call("QuietState")); } catch {}
  try { state.dismissed = new Set(await go.call("Dismissed") || []); } catch {}
  if (state.conn.state !== "off") await loadConnectedFeed();
  render();
})();

async function loadConnectedFeed() {
  if (state.booted) return loadFeed();
  try {
    const meta = JSON.parse(await go.call("Meta"));
    if (meta.assistant_name) state.name = meta.assistant_name;
    if (meta.language) state.language = meta.language;
  } catch {}
  await loadFeed();
  state.booted = true;
}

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
  // index.html?countdown：看倒计时的样子。
  if (location.search.includes("countdown")) {
    feed.items.push({ type: "card", id: "A1", at: iso(0), card: {
      schema: "app.card.v1", id: "A1", kind: "decide", tone: "wait", intent: "countdown", label: "马上要做", subject_ref: { type: "action_proposal", id: "A1" },
      headline: "发给 小雨：我晚到十分钟", risk: "high", secondary: [{ label: "取消", decision: "reject" }], progress: { stage: "准备开始" },
      ...(location.search.includes("waiting") ? {} : { expires_at: new Date(now + 10_000).toISOString() }), updated_at: iso(0) } });
  }
  // index.html?spoken：玄武来商量一件事；加 approve 看只剩点头的那种。
  if (location.search.includes("spoken")) {
    const approve = location.search.includes("approve");
    feed.items.push({ type: "card", id: "c:spoken", at: iso(0), card: {
      schema: "app.card.v1", id: approve ? "A1" : "subject-question:T1:v", kind: "decide", tone: "xuanwu", label: "玄武", updated_at: iso(0),
      ...(approve ? {
        intent: "confirm", subject_ref: { type: "action_proposal", id: "A1" }, risk: "high",
        headline: "李四说项目甲 1.2.5 测过了，想今晚上线。上线后老用户要重新登录一次，出问题能退回 1.2.4。现在上吗？",
        body: "上生产：项目甲 1.2.5\n李四：1.2.5 测过了，今晚上线吧", primary: { label: "同意", decision: "approve" }, secondary: [{ label: "不做", decision: "reject" }],
      } : {
        intent: "subject_question", subject_ref: { type: "work", id: "T1" }, risk: "low",
        headline: "下午你反馈的 480p 那个问题，张三说修好了，让你再测一下。是我直接去测，还是先在群里问问怎么测？自己测会花一点积分。",
        choices: [{ id: "q1-1", label: "你直接去测" }, { id: "q1-2", label: "先在群里问问" }], default_choice: "q1-1",
        primary: { label: "回答", decision: "approve" }, secondary: [],
      }) } });
  }
  // index.html?long：看内容超过气泡高度时，顶栏和标题固定、只滚下面的样子。
  if (location.search.includes("long")) {
    feed.items.push({ type: "card", id: "c:long", at: iso(1), card: {
      schema: "app.card.v1", id: "issue:demo-long", kind: "decide", tone: "attention", intent: "decide", label: "要你定 · 任务",
      subject_ref: { type: "issue", id: "demo-long" }, headline: "按最新设计稿实现工作台", source: "同事 · dingtalk", risk: "low",
      body: "**要做什么**\n\n同事在 12 月 15 日表示先做工作台。参考发来的设计稿压缩包开始实现；颜色可能还会调整，样式预计不变。\n\n" +
        "「要做什么」是玄武按原文整理的，可能有错；和最终目的、限制或原文冲突时，以它们为准。\n\n**来源**\n\n- dingtalk · 同事（inbox_chat:231）\n- external_event:7616\n\n" +
        "**限制**\n\n- 只改工作台页面，不动其他页面\n- 沿用现有令牌和组件\n- 浅色和深色都要检查",
      primary: { label: "开始做", decision: "approve" }, secondary: [{ label: "不用", decision: "reject" }, { label: "稍后", decision: "snooze" }], updated_at: iso(1) } });
  }
  // index.html?review：审阅卡（拒绝要先写一句意见）。
  if (location.search.includes("review")) {
    feed.items.push({ type: "card", id: "c:review", at: iso(2), card: {
      schema: "app.card.v1", id: "review:demo", kind: "decide", tone: "attention", intent: "decide", label: "要你定 · 审阅", review_kind: "decision",
      subject_ref: { type: "issue", id: "demo-review" }, headline: "新工作台放在独立入口还是改造现有详情页？", source: "movo-web #1288", risk: "low",
      body: "建议：做成独立入口并保留现有项目详情页，因为设计稿本身是独立预览。",
      primary: { label: "接受", decision: "approve" }, secondary: [{ label: "拒绝", decision: "reject" }], updated_at: iso(2) } });
  }
  if (location.search.includes("cards") || location.search.includes("session")) {
    feed.items.push(
      { type: "card", id: "c:session", at: iso(3), card: {
        schema: "app.card.v1", id: "session:demo", kind: "decide", tone: "attention", intent: "decide", label: "claude 在等你",
        subject_ref: { type: "agent_session", id: "claude:demo" }, headline: "要不要把 jiraCalendar 加进节点目录？",
        body: "节点只允许玄武仓库：\n\n```\nroots: [~/Documents/xiaobei/xuanwu]\n```\n见 https://example.com/docs/node-roots", source: "claude · xuanwu", risk: "low",
        primary: { label: "加吧", decision: "approve" }, secondary: [{ label: "不用", decision: "reject" }], updated_at: iso(3) } },
      { type: "card", id: "c:problem", at: iso(9), card: {
        schema: "app.card.v1", id: "work:demo", kind: "decide", tone: "problem", label: "卡住了", subject_ref: { type: "work", id: "w1" },
        headline: "跑了两次都在同一个测试上失败", body: "`database.test` 里 base schema 多了两张表。", source: "xuanwu #412", risk: "high",
        primary: { label: "重跑", decision: "approve" }, secondary: [{ label: "不用", decision: "reject" }, { label: "稍后", decision: "snooze" }], updated_at: iso(9) } },
    );
    if (location.search.includes("session")) feed.items.pop();
  }
  const listeners = {};
  return {
    on: (name, fn) => { listeners[name] = fn; },
    call: async (method, ...args) => {
      if (method === "Feed") return JSON.stringify(feed);
      if (method === "Agents") return JSON.stringify({ agents: [{ id: "codex", name: "Codex", problem: null }, { id: "claude", name: "Claude", problem: null }, { id: "agy", name: "Antigravity", problem: "要先在终端里开一次 agy 验证账号" }, { id: "hermes", name: "Hermes", problem: null }], projects: [{ id: "moka", aliases: ["记账"], note: "默认 linux" }, { id: "site.js", aliases: [], note: "本机" }] });
      if (method === "Meta") return JSON.stringify({ assistant_name: "玄武" });
      if (method === "Connection") return { state: "online", message: "" };
      if (method === "IsQuiet") return false;
      if (method === "QuietState") return { on: false };
      if (method === "SetQuiet") return args[0] === 0 ? { on: false } : args[0] < 0 ? { on: true } : { on: true, until: new Date(Date.now() + args[0] * 60000).toISOString() };
      if (method === "Dismissed") return [];
      if (method === "Skin") return SKINS[1].id;
      if (method === "IsRoaming") return true;
      if (method === "SetRoaming") return !!args[0];
      if (method === "Session") return JSON.stringify({ id: args[0], agent: "claude", turns: [{ seq: "1", user: "检查下续聊", assistant: "找到原因了：节点只允许玄武仓库这一个目录。\n\n**修法**\n- 把 jiraCalendar 加进 roots\n- 重启 xuanwu-node\n\n要我加吗？", at: iso(1) }], continuation: { can_reply: true, delivery: "resume" }, messages: [] });
      if (method === "ReplySession") return JSON.stringify({ message_id: args[2], status: "running" });
      if (method === "Shown") return JSON.stringify({ ok: true, server_time: new Date().toISOString() });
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
