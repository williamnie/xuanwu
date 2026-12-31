import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import type { BoardIssue } from "../../../backend-ts/src/core/packages/issues/issues.ts";
import type { State } from "../../../backend-ts/src/core/web/state.ts";
import * as relatedMod from "./relatedTasks.ts";

class FakeElement {
  children: (FakeElement | string)[] = [];
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  className = "";
  value = "";
  title = "";
  ariaLabel = "";
  hidden = false;
  disabled = false;
  open = false;
  isConnected = true;
  scrollTop = 0;
  scrollHeight = 800;
  clientHeight = 400;
  clientWidth = 800;
  onclick?: () => unknown;
  onkeydown?: (e: { key: string; stopPropagation(): void }) => unknown;
  onscroll?: () => unknown;
  private listeners = new Map<string, Array<(e: unknown) => unknown>>();
  classList = {
    set: new Set<string>(),
    add: (...names: string[]) => names.forEach(n => this.classList.set.add(n)),
    remove: (...names: string[]) => names.forEach(n => this.classList.set.delete(n)),
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !this.classList.set.has(name);
      if (on) this.classList.set.add(name); else this.classList.set.delete(name);
      return on;
    },
    contains: (name: string) => this.classList.set.has(name),
  };
  constructor(public name: string) {}
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  getAttribute(key: string) { return this.attrs[key] ?? null; }
  removeAttribute(key: string) { delete this.attrs[key]; }
  addEventListener(type: string, fn: (e: unknown) => unknown) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  append(...kids: (FakeElement | string)[]) { this.children.push(...kids); }
  prepend(...kids: (FakeElement | string)[]) { this.children.unshift(...kids); }
  replaceChildren(...kids: (FakeElement | string)[]) { this.children = [...kids]; }
  set textContent(value: string) { this.children = [value]; }
  get textContent(): string {
    return this.children.map(kid => (typeof kid === "string" ? kid : kid.textContent)).join("");
  }
  get childElementCount(): number {
    return this.children.filter(kid => kid instanceof FakeElement).length;
  }
  get lastChild(): FakeElement | string | null {
    return this.children.at(-1) ?? null;
  }
  all(): FakeElement[] {
    return [this, ...this.children.filter((kid): kid is FakeElement => kid instanceof FakeElement).flatMap(kid => kid.all())];
  }
  querySelector(selector: string): FakeElement | null {
    if (selector === "summary") return this.all().find(node => node.name === "summary") ?? null;
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    if (selector === "[data-ref]") return this.all().filter(node => "ref" in node.dataset);
    if (selector === "[data-due]") return this.all().filter(node => "due" in node.dataset);
    return [];
  }
  getBoundingClientRect() { return { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }; }
  focus() {}
}

const NOW = Date.parse("2026-12-31T15:00:00Z");
const makeIssue = (id: number, extra: Partial<BoardIssue> = {}): BoardIssue => ({
  id, ref: `Issue #${id}`, title: `任务 ${id}`, status: "doing", project: "xuanwu", machine: "本机",
  by: "玄武", agent: "codex", speed: null, then: null, running: true, after: [], note: "", job: null, at: NOW, ...extra,
});
const makeWait = (ref: string, kind: State["waiting"][number]["kind"], extra: Partial<State["waiting"][number]> = {}): State["waiting"][number] => ({
  ref, kind, text: `${ref} 给小林发消息\n这是正文内容`, note: "缺少回执", cause: "小林：帮我发一下", when: "", seen: false, dueAt: null, latestAt: null, ...extra,
});
const makeState = (extra: Partial<State> = {}, boardIssues: BoardIssue[] = []): State => ({
  instanceId: "inst-1", real: false, skew: 0, forwarding: false, thinking: null, problem: null, model: "gpt",
  dailyUsdAlert: 0, today: "2026-12-31", talkCount: 0, talk: [], todos: [], jobs: [], waiting: [], grants: [],
  alarms: [], memory: [], skills: [], habits: "", bare: false, asks: [], browsers: [], spokeIn: null, devices: [],
  plugins: [], journal: [],
  pages: boardIssues.length ? [{ id: "issues", name: "看板", view: { issues: boardIssues } }] : [],
  ...extra,
}) as State;

async function loadInBrowser<T>(entryPath: string, fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const built = await Bun.build({ entrypoints: [entryPath], target: "browser", format: "cjs" });
  expect(built.success).toBe(true);
  const mod = { exports: {} as T };
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  runInNewContext(await built.outputs[0].text(), {
    module: mod, exports: mod.exports, navigator: { language: "zh" },
    localStorage: storage, sessionStorage: storage, crypto, TextEncoder, AbortSignal, URL, URLSearchParams,
    setInterval: () => 0, clearInterval: () => {}, setTimeout, clearTimeout, queueMicrotask,
    ResizeObserver: class { observe() {} disconnect() {} },
    document: {
      hidden: false, visibilityState: "visible",
      hasFocus: () => true,
      createElement: (name: string) => new FakeElement(name),
      createElementNS: (_ns: string, name: string) => new FakeElement(name),
      getElementById: () => new FakeElement("div"),
      addEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      documentElement: { dataset: {}, lang: "zh-CN" },
    },
    fetch: fetchImpl,
  });
  return { exports: mod.exports, storage };
}

test("R29: 桌面主对话底部的 10 张在做、1 项待决定和 2 项回执不明归并成一行摘要，零项隐藏，同事项不重复计数，倒计时保持可见", () => {
  type Summarize = (s: State, now: number, unknownRows?: Array<{ subjectKey: string; version: string; ref: string; title: string; at: number; disposition: "open" | "folded" | "handled" }>) => {
    empty: boolean;
    urgent: State["waiting"];
    decisions: { count: number; items: Array<{ key: string; rootKey: string }>; keys: string[] };
    checking: { count: number; items: Array<{ ref: string; disposition: string }>; quiet: Array<{ ref: string; disposition: string }> };
    background: { count: number; items: Array<{ rootKey: string; path?: string }>; queued: number };
  };
  const summarize = (relatedMod as unknown as { summarizeChat?: Summarize }).summarizeChat;
  expect(typeof summarize).toBe("function");

  const tenDoing = Array.from({ length: 10 }, (_, i) => makeIssue(40 + i, { status: "doing", job: `J${40 + i}` }));
  const decisionIssue = makeIssue(55, { status: "needs_user", running: false, note: "请确认是否合并" });
  const dismissedIssue = makeIssue(56, { status: "needs_user", running: false, note: "已忽略的旧卡" });
  const state = makeState({
    subjectsVersion: "sv-1",
    dismissible: { "issue:55:question": "v55" },
    waiting: [
      makeWait("A108", "unclear"),
      makeWait("A118", "unclear"),
      makeWait("A99", "countdown", { dueAt: NOW + 15_000 }),
    ],
  }, [...tenDoing, decisionIssue, dismissedIssue]);

  const summary = summarize!(state, NOW);
  expect(summary.empty).toBe(false);
  expect(summary.decisions.count).toBe(1);
  expect(summary.checking.count).toBe(2);
  expect(summary.background.count).toBe(10);
  // 倒计时不进待决定计数，直接保留在紧急区。
  expect(summary.urgent.map(item => item.ref)).toEqual(["A99"]);

  // 同一事项既有待决定又有在做任务，只计入待决定，不在后台重复计算。
  const sharedMatter = makeState({
    subjectsVersion: "sv-2",
    todos: [{ ref: "T41", title: "发版给孟浩", by: "孟浩", state: "open", next: "要不要推 DEV？", nextAt: null, known: "", asking: true, at: NOW }],
    subjectQuestions: [{ subjectKey: "todo:41:question", version: "vq41", kind: "question", question: "要不要推 DEV？" }],
  }, [makeIssue(41, { todo: 41, status: "doing" })]);
  const dedup = summarize!(sharedMatter, NOW);
  expect(dedup.decisions.count).toBe(1);
  expect(dedup.background.count).toBe(0);

  // 同一事项下有两张独立批准卡时，摘要按事项数归并，展开仍逐张展示不合并批准。
  const twoApprovals = makeState({
    subjectsVersion: "sv-3",
    subjectCounts: { waiting: 1, today: 0, running: 0, queued: 0 },
    waiting: [makeWait("A1", "card"), makeWait("A2", "card")],
  });
  const split = summarize!(twoApprovals, NOW);
  expect(split.decisions.count).toBe(1);
  expect(split.decisions.items).toHaveLength(2);

  // 零项时摘要隐藏。
  expect(summarize!(makeState(), NOW).empty).toBe(true);
});

test("R29: 桌面主对话样式采用单行可折叠摘要（32-40px，420px 缩短标签），不再铺设全量常驻 related-jobs 列表", () => {
  const mainTs = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const panelsCss = readFileSync(new URL("./panels.css", import.meta.url), "utf8");
  expect(mainTs).not.toContain("related-jobs");
  expect(panelsCss).toContain(".chat-summary-bar");
  const barRule = panelsCss.match(/\.chat-summary-bar\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(barRule).toMatch(/height:\s*(3[2-9]|40)px|min-height:\s*(3[2-9]|40)px/);
  expect(barRule).toMatch(/flex-wrap:\s*nowrap/);
  expect(barRule).toMatch(/white-space:\s*nowrap/);
  expect(panelsCss).toContain(".summary-short");
});

test("R30: 未知回执动作支持收起与我已处理，收起后不再浮在聊天上方，且绝不提供重发按钮", async () => {
  type Summarize = (s: State, now: number, unknownRows?: Array<{ subjectKey: string; version: string; ref: string; title: string; at: number; disposition: "open" | "folded" | "handled" }>) => {
    empty: boolean;
    checking: { count: number; items: Array<{ ref: string; disposition: string }>; quiet: Array<{ ref: string; disposition: string }> };
  };
  const summarize = (relatedMod as unknown as { summarizeChat?: Summarize }).summarizeChat;
  expect(typeof summarize).toBe("function");

  const state = makeState({
    waiting: [makeWait("A108", "unclear"), makeWait("A118", "unclear")],
  });
  const rows = [
    { subjectKey: "action:A108", version: "v108", ref: "A108", title: "钉钉发给小林", at: NOW - 60_000, disposition: "folded" as const },
    { subjectKey: "action:A118", version: "v118", ref: "A118", title: "邮件发给孟浩", at: NOW - 30_000, disposition: "handled" as const },
  ];
  const folded = summarize!(state, NOW, rows);
  expect(folded.checking.count).toBe(0);
  expect(folded.checking.items).toHaveLength(0);
  expect(folded.checking.quiet.map(one => `${one.ref}:${one.disposition}`)).toEqual(["A108:folded", "A118:handled"]);
  expect(folded.empty).toBe(true);

  // 迟到回执核销 A108 后只剩 A118。
  const afterLate = summarize!(makeState({ waiting: [makeWait("A118", "unclear")] }), NOW, [rows[1]]);
  expect(afterLate.checking.quiet.map(one => one.ref)).toEqual(["A118"]);

  // 检查未知回执卡片组件：点「收起」和「我已处理」走 ackUnknown，绝不出现同意/重发按钮。
  const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
  const { exports: unknownUi } = await loadInBrowser<Record<string, unknown>>(
    new URL("../../../backend-ts/src/core/web/unknownActions.ts", import.meta.url).pathname,
    async (url, init) => {
      if (init?.body) posted.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ requestId: "req-1", subjectKey: "action:A108", state: "applied", result: { subjectKey: "action:A108", version: "v108", disposition: "folded" } });
    },
  );
  const renderCard = unknownUi.unknownActionCard as (item: Record<string, unknown>) => FakeElement;
  expect(typeof renderCard).toBe("function");
  const card = renderCard({
    subjectKey: "action:A108", version: "v108", ref: "A108", title: "钉钉发给小林", at: NOW,
    disposition: "open", text: "钉钉发给小林\n发布已完成", note: "等待回执", cause: "孟浩：通知一下",
  });
  const buttons = card.all().filter(node => node.name === "button");
  const labels = buttons.map(b => b.textContent);
  expect(labels).toContain("收起");
  expect(labels).toContain("我已处理");
  for (const forbidden of ["重发", "重新发送", "重试发送", "同意"]) expect(labels).not.toContain(forbidden);
  expect(card.all().some(node => node.name === "details")).toBe(true);

  await buttons.find(b => b.textContent === "收起")!.onclick!();
  await buttons.find(b => b.textContent === "我已处理")!.onclick!();
  expect(posted.map(p => ({ url: p.url, op: p.body.op, subjectKey: p.body.subjectKey, version: p.body.version, reason: p.body.reason }))).toEqual([
    { url: "/api/subject", op: "ackUnknown", subjectKey: "action:A108", version: "v108", reason: "folded" },
    { url: "/api/subject", op: "ackUnknown", subjectKey: "action:A108", version: "v108", reason: "handled" },
  ]);
  expect(typeof posted[0].body.requestId).toBe("string");
  expect(posted[0].body.requestId).not.toBe(posted[1].body.requestId);
});

test("R31 & R32: 普通可关闭会话卡提供全部 6 项纠正与稍后，正式审批卡不提供关闭/纠正入口，且支持撤销", async () => {
  const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
  const { exports: noticeMod } = await loadInBrowser<{
    noticeCard(notice: { key: string; title: string; question: string; session?: string }, go: (p: string) => void, version?: string): FakeElement;
  }>(
    new URL("../../../backend-ts/src/core/web/noticeCard.ts", import.meta.url).pathname,
    async (url, init) => {
      if (init?.body) posted.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ requestId: "req-2", subjectKey: "card:session-1", state: "applied", result: { subjectKey: "card:session-1", version: "v1", reason: "handled" } });
    },
  );

  // 普通可关闭的 agent_session 提醒卡：必须具备全部 5 项 correctSession + 稍后处理 + 看原会话。
  const ordinary = noticeMod.noticeCard(
    { key: "card:session-1", title: "卡在确认环境", question: "是否发布到测试环境？", session: "session:abc" },
    () => {},
    "v1",
  );
  const ordinaryButtons = ordinary.all().filter(node => node.name === "button");
  const ordinaryLabels = ordinaryButtons.map(b => b.textContent);
  for (const want of ["看原会话", "交给玄武", "我已处理", "不需要跟进", "不是我的事", "忽略会话", "稍后处理"]) {
    expect(ordinaryLabels).toContain(want);
  }
  const expectedReasons = [
    ["交给玄武", "delegate"],
    ["我已处理", "handled"],
    ["不需要跟进", "unneeded"],
    ["不是我的事", "notMine"],
    ["忽略会话", "ignore"],
  ] as const;
  for (const [label, reason] of expectedReasons) {
    await ordinaryButtons.find(b => b.textContent === label)!.onclick!();
    const last = posted.at(-1)!;
    expect(last.url).toBe("/api/subject");
    expect(last.body).toMatchObject({ op: "correctSession", subjectKey: "card:session-1", version: "v1", reason });
    expect(typeof last.body.requestId).toBe("string");
  }

  // 正式会话审批卡：即使传入 version 也绝不能出现关闭或纠正按钮！
  const formalApproval = noticeMod.noticeCard(
    { key: "card:approval:session:abc:1", title: "允许执行 rm", question: "确认执行命令？", session: "session:abc" },
    () => {},
    "v-approval",
  );
  const approvalLabels = formalApproval.all().filter(node => node.name === "button").map(b => b.textContent);
  for (const forbidden of ["关闭", "交给玄武", "我已处理", "不需要跟进", "不是我的事", "忽略会话"]) {
    expect(approvalLabels).not.toContain(forbidden);
  }
  expect(approvalLabels).toContain("看原会话");
});

test("R32: 会话纠正清单从 view=sessionCorrections 读取并支持撤销（reason=undo）", async () => {
  const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const { exports: correctionMod } = await loadInBrowser<Record<string, unknown>>(
    new URL("../../../backend-ts/src/core/web/sessionCorrection.ts", import.meta.url).pathname,
    async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, body });
      if (url.includes("view=sessionCorrections")) {
        return Response.json({
          rows: [{ subjectKey: "card:session-9", version: "v9", reason: "ignore", title: "本地调试会话", at: NOW }],
        });
      }
      return Response.json({ requestId: "req-undo", subjectKey: "card:session-9", state: "applied", result: { subjectKey: "card:session-9", version: "v9", reason: "undo" } });
    },
  );
  const createPanel = correctionMod.sessionCorrectionsPanel as (go: (path: string) => void) => { root: FakeElement; show(version?: string): void };
  expect(typeof createPanel).toBe("function");
  const panel = createPanel(() => {});
  panel.show("sv-9");
  await Bun.sleep(10);
  expect(panel.root.hidden).toBe(false);
  expect(panel.root.textContent).toContain("本地调试会话");
  const undoBtn = panel.root.all().find(node => node.name === "button" && node.textContent === "撤销");
  expect(undoBtn).toBeTruthy();
  await undoBtn!.onclick!();
  expect(requests.at(-1)).toMatchObject({
    url: "/api/subject",
    body: { op: "correctSession", subjectKey: "card:session-9", version: "v9", reason: "undo" },
  });
});

test("R29 & R21: 后台数量变化不触发新决定提醒，只有未见过的新决定才亮点；未配对真实中枢不出假同意入口，抽屉关闭恢复滚动位置", async () => {
  type TrackerFactory = () => { update(keys: string[]): boolean; markSeen(keys: string[]): void };
  const createTracker = (relatedMod as unknown as { decisionTracker?: TrackerFactory }).decisionTracker;
  expect(typeof createTracker).toBe("function");
  const tracker = createTracker!();
  expect(tracker.update([])).toBe(false);
  expect(tracker.update(["action:A1"])).toBe(true);
  tracker.markSeen(["action:A1"]);
  expect(tracker.update(["action:A1"])).toBe(false);
  expect(tracker.update(["action:A1", "card:session-2"])).toBe(true);

  const navigated: string[] = [];
  const approved: Array<{ ref: string; version: string }> = [];
  const { exports: summaryUi } = await loadInBrowser<Record<string, unknown>>(
    new URL("./chatSummary.ts", import.meta.url).pathname,
    async () => Response.json({ rows: [] }),
  );
  const createBar = summaryUi.chatSummaryBar as (deps: Record<string, unknown>) => {
    root: FakeElement;
    show(s: State, now: number, unknownRows?: unknown[]): void;
    close(): void;
  };
  expect(typeof createBar).toBe("function");
  const chatRoot = new FakeElement("section");
  chatRoot.scrollTop = 320;
  const bar = createBar({
    go: (path: string) => navigated.push(path),
    reply: () => {},
    stop: async () => true,
    approve: async (ref: string, version: string) => { approved.push({ ref, version }); },
    post: async () => true,
    report: () => {},
    chatRoot,
  });

  // 未配对真实中枢：待决定抽屉里绝不出现可执行「同意」，只给「配对本机」入口。
  const unpaired = makeState({
    real: true,
    devices: [],
    waiting: [makeWait("A12", "card", { approvalVersion: "av-12" })],
  }, [makeIssue(43, { status: "doing" })]);
  bar.show(unpaired, NOW, []);
  const toggleBtn = bar.root.all().find(n => n.name === "button" && n.attrs["aria-expanded"] === "false")!;
  expect(toggleBtn).toBeTruthy();
  toggleBtn.onclick!();
  expect(bar.root.all().some(n => n.name === "button" && n.textContent === "配对本机")).toBe(true);
  expect(bar.root.all().some(n => n.name === "button" && n.textContent === "同意")).toBe(false);

  // 模拟打开抽屉期间列表滚走，关闭后恢复原阅读位置。
  chatRoot.scrollTop = 0;
  bar.close();
  expect(chatRoot.scrollTop).toBe(320);

  // 配对桌宠后：点「同意」走 /desktop/approve 回调（带 approvalVersion）。
  const paired = { ...unpaired, devices: [{ id: "d1", name: "本机桌宠", kind: "pet" as const, online: true, waiting: false, usedAt: NOW, push: false }] };
  bar.show(paired, NOW, []);
  bar.root.all().find(n => n.name === "button" && n.attrs["aria-expanded"] === "false")!.onclick!();
  const approveBtn = bar.root.all().find(n => n.name === "button" && n.textContent === "同意")!;
  expect(approveBtn).toBeTruthy();
  await approveBtn.onclick!();
  expect(approved).toEqual([{ ref: "A12", version: "av-12" }]);

  // 切到后台标签，点击任务回到原 Issue。
  const bgTab = bar.root.all().find(n => n.name === "button" && n.textContent.includes("后台进行"))!;
  bgTab.onclick!();
  const issueRow = bar.root.all().find(n => n.name === "button" && n.textContent.includes("任务 43"))!;
  expect(issueRow).toBeTruthy();
  issueRow.onclick!();
  expect(navigated).toContain("issues/43");
});

test("R47: 整理或重建上下文状态仅在状态行展示阶段与耗时，空闲时不显示，不把未测用量显示为零", async () => {
  const { exports: ctxMod } = await loadInBrowser<Record<string, unknown>>(
    new URL("../../../backend-ts/src/core/web/contextStatus.ts", import.meta.url).pathname,
    async () => Response.json({}),
  );
  const statusText = ctxMod.contextStatusText as (s: State, now: number) => string;
  expect(typeof statusText).toBe("function");
  expect(statusText(makeState(), NOW)).toBe("");
  expect(statusText({ ...makeState(), contextStatus: { state: "idle", generation: 1 } } as State, NOW)).toBe("");
  const preparing = statusText({ ...makeState(), contextStatus: { state: "preparing", since: NOW - 12_000, generation: 2 } } as State, NOW);
  expect(preparing).toContain("整理上下文");
  expect(preparing).toContain("12");
  expect(preparing).not.toMatch(/0\s*token|0%/i);
  const rebuilding = statusText({ ...makeState(), contextStatus: { state: "rebuilding", since: NOW - 3_000, generation: 3 } } as State, NOW);
  expect(rebuilding).toContain("重建上下文");
  expect(rebuilding).toContain("3");
});

test("P2-9 & P0: 桌面工作台时间线区分排队/整理/重建/模型/工具等待，并支持通过「重试超长消息」重试暂存消息", async () => {
  const retried: string[] = [];
  const { exports: historyMod } = await loadInBrowser<{
    timeline: (go: (r: string) => void, retryHeld?: () => Promise<unknown>) => { root: FakeElement; show(s: State, day: string, hit?: number): void };
  }>(
    new URL("./history.ts", import.meta.url).pathname,
    async () => Response.json({ days: [], more: false, talk: [] }),
  );

  const tl = historyMod.timeline(() => {}, async () => { retried.push("重试超长消息"); });
  const now = Date.now();

  // 1) 主人回合重建上下文不被普通「正在思考」盖掉。
  tl.show(makeState({
    thinking: { from: "owner", name: "主人", tools: 0 },
    contextStatus: { state: "rebuilding", since: now - 4_000, work: "model", workSince: now - 4_000, generation: 2 },
  }), "2026-12-31");
  expect(tl.root.textContent).toContain("正在重建上下文");

  // 2) 排队态在 thinking 为空时仍然显示。
  tl.show(makeState({
    thinking: null,
    contextStatus: { state: "idle", work: "queued", workSince: now - 3_000, generation: 2 },
  }), "2026-12-31");
  expect(tl.root.textContent).toContain("排队");

  // 3) heldInputCount > 0 显示紧凑重试条，点击触发重试超长消息。
  tl.show(makeState({ heldInputCount: 1 }), "2026-12-31");
  const retryBtn = tl.root.all().find(n => n.name === "button" && n.textContent === "重试超长消息");
  expect(retryBtn).toBeTruthy();
  await retryBtn!.onclick!();
  expect(retried).toEqual(["重试超长消息"]);

  // 4) main.ts 和 chat.ts 必须接线 chatStatusLine 与重试超长消息。
  const mainTs = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const chatTs = readFileSync(new URL("./chat.ts", import.meta.url), "utf8");
  expect(mainTs).toContain("chatStatusLine");
  expect(chatTs).toContain("retryHeldCommand");
});

test("P0: 桌面工作台超长消息重试旁提供「取消超长消息」入口，仅走 /api/say 不放行动作", async () => {
  const actions: string[] = [];
  const { exports: historyMod } = await loadInBrowser<{
    timeline: (
      go: (r: string) => void,
      retryHeld?: () => Promise<unknown>,
      discardHeld?: () => Promise<unknown>,
    ) => { root: FakeElement; show(s: State, day: string, hit?: number): void };
  }>(
    new URL("./history.ts", import.meta.url).pathname,
    async () => Response.json({ days: [], more: false, talk: [] }),
  );
  const tl = historyMod.timeline(
    () => {},
    async () => { actions.push("retry"); },
    async () => { actions.push("discard"); },
  );
  tl.show(makeState({ heldInputCount: 1 }), "2026-12-31");
  expect(tl.root.all().some(n => n.name === "button" && n.textContent === "重试超长消息")).toBe(true);
  const discardBtn = tl.root.all().find(n => n.name === "button" && n.textContent === "取消超长消息");
  expect(discardBtn).toBeTruthy();
  await discardBtn!.onclick!();
  expect(actions).toEqual(["discard"]);

  tl.show(makeState({ heldInputCount: 0 }), "2026-12-31");
  expect(tl.root.all().some(n => n.name === "button" && n.textContent === "取消超长消息")).toBe(false);

  const chatTs = readFileSync(new URL("./chat.ts", import.meta.url), "utf8");
  expect(chatTs).toContain("discardHeldCommand");
});

test("回归(3): 桌面抽屉在后台文字变化或新增卡片时保留待决定草稿，且打开后台不误将新决定标成已看", async () => {
  const { exports: summaryUi } = await loadInBrowser<Record<string, unknown>>(
    new URL("./chatSummary.ts", import.meta.url).pathname,
    async () => Response.json({ rows: [] }),
  );
  const createBar = summaryUi.chatSummaryBar as (deps: Record<string, unknown>) => {
    root: FakeElement;
    drawer: FakeElement;
    show(s: State, now: number, unknownRows?: unknown[]): void;
    close(): void;
  };
  const bar = createBar({
    go: () => {},
    reply: () => {},
    stop: async () => true,
    approve: async () => {},
    post: async () => true,
    report: () => {},
    chatRoot: new FakeElement("section"),
  });

  const makeRichState = (noteText: string, extraCard = false) => makeState({
    subjectsVersion: "sv-desk-draft",
    todos: [{ ref: "T9", title: "确认上线窗口", by: "孟浩", state: "open", next: "今晚还是明早发？", nextAt: null, known: "", asking: true, at: NOW }],
    subjectQuestions: [{ subjectKey: "todo:9:question", version: "vq9", kind: "question", question: "今晚还是明早发？" }],
    waiting: extraCard ? [makeWait("A55", "card")] : [],
  }, [makeIssue(43, { status: "doing", note: noteText })]);

  // 1) 打开「后台进行」不把未读新决定标为已看。
  bar.show(makeRichState("运行中 1/5"), NOW, []);
  expect(bar.root.all().some(n => n.className.includes("summary-dot"))).toBe(true);
  const bgSeg = bar.root.all().find(n => n.name === "button" && n.attrs["data-tab"] === "background")!;
  bgSeg.onclick!();
  bar.show(makeRichState("运行中 2/5"), NOW + 1000, []);
  bar.close();
  expect(bar.root.all().some(n => n.className.includes("summary-dot"))).toBe(true);

  // 2) 打开「待你决定」并在草稿框打字，后台文字变化或新增另一张待决定卡都不丢草稿。
  const decSeg = bar.root.all().find(n => n.name === "button" && n.attrs["data-tab"] === "decisions")!;
  decSeg.onclick!();
  const textarea = bar.drawer.all().find(n => n.name === "textarea")!;
  expect(textarea).toBeTruthy();
  textarea.value = "先别动，等我验收";

  bar.show(makeRichState("运行中 3/5"), NOW + 2000, []);
  expect(bar.drawer.all().find(n => n.name === "textarea")).toBe(textarea);
  expect(textarea.value).toBe("先别动，等我验收");

  bar.show(makeRichState("运行中 4/5", true), NOW + 3000, []);
  expect(bar.drawer.all().find(n => n.name === "textarea")).toBe(textarea);
  expect(textarea.value).toBe("先别动，等我验收");

  // 真正看过待你决定后关闭，红点才消除。
  bar.close();
  expect(bar.root.all().some(n => n.className.includes("summary-dot"))).toBe(false);
});
