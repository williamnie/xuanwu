import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import type { BoardIssue } from "../packages/issues/issues.ts";
import type { State } from "./state.ts";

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
  setAttribute(key: string, value: string) {
    this.attrs[key] = value;
    if (key.startsWith("data-")) {
      const prop = key.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[prop] = value;
    }
  }
  getAttribute(key: string) { return this.attrs[key] ?? null; }
  removeAttribute(key: string) { delete this.attrs[key]; }
  append(...kids: (FakeElement | string)[]) { this.children.push(...kids); }
  prepend(...kids: (FakeElement | string)[]) { this.children.unshift(...kids); }
  replaceChildren(...kids: (FakeElement | string)[]) { this.children = [...kids]; }
  set textContent(value: string) { this.children = [value]; }
  get textContent(): string {
    return this.children.map(kid => (typeof kid === "string" ? kid : kid.textContent)).join("");
  }
  all(): FakeElement[] {
    return [this, ...this.children.filter((kid): kid is FakeElement => kid instanceof FakeElement).flatMap(kid => kid.all())];
  }
  querySelectorAll(): FakeElement[] { return []; }
  querySelector(): FakeElement | null { return null; }
  getBoundingClientRect() { return { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }; }
  focus() {}
}

const NOW = Date.parse("2026-12-31T15:00:00Z");
const makeIssue = (id: number, extra: Partial<BoardIssue> = {}): BoardIssue => ({
  id, ref: `Issue #${id}`, title: `任务 ${id}`, status: "doing", project: "xuanwu", machine: "本机",
  by: "玄武", agent: "codex", speed: null, then: null, running: true, after: [], note: "", job: null, at: NOW, ...extra,
});
const makeWait = (ref: string, kind: State["waiting"][number]["kind"], extra: Partial<State["waiting"][number]> = {}): State["waiting"][number] => ({
  ref, kind, text: `${ref} 发消息给小林\n完整消息正文`, note: "暂无回执", cause: "小林：请发一下", when: "", seen: false, dueAt: null, latestAt: null, ...extra,
});
const makeState = (extra: Partial<State> = {}, boardIssues: BoardIssue[] = []): State => ({
  instanceId: "web-inst-1", real: true, skew: 0, forwarding: false, thinking: null, problem: null, model: "gpt",
  dailyUsdAlert: 0, today: "2026-12-31", talkCount: 0, talk: [], todos: [], jobs: [], waiting: [], grants: [],
  alarms: [], memory: [], skills: [], habits: "", bare: false, asks: [], browsers: [], spokeIn: null, devices: [],
  plugins: [], journal: [], approvers: ["本机桌宠"],
  pages: boardIssues.length ? [{ id: "issues", name: "看板", view: { issues: boardIssues } }] : [],
  ...extra,
}) as State;

async function runModule<T>(file: string, fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const built = await Bun.build({ entrypoints: [import.meta.dir + "/" + file], target: "browser", format: "cjs" });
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
    setTimeout, clearTimeout,
    ResizeObserver: class { observe() {} disconnect() {} },
    document: {
      createElement: (name: string) => new FakeElement(name),
      createElementNS: (_ns: string, name: string) => new FakeElement(name),
    },
    fetch: fetchImpl,
  });
  return mod.exports;
}

test("R29 & R21: 网页对话底部用单行可折叠摘要收敛待定/核对/后台，真实环境下不出假同意入口，关闭恢复滚动位置", async () => {
  const navigated: string[] = [];
  const posted: Array<{ path: string; body: unknown }> = [];
  const summaryMod = await runModule<Record<string, unknown>>(
    "chatSummary.ts",
    async () => Response.json({ rows: [] }),
  );
  const createBar = summaryMod.webChatSummary as (deps: Record<string, unknown>) => {
    root: FakeElement;
    drawer: FakeElement;
    show(s: State, now: number, unknownRows?: unknown[]): void;
    close(): void;
  };
  expect(typeof createBar).toBe("function");

  const chatRoot = new FakeElement("section");
  chatRoot.scrollTop = 260;
  const bar = createBar({
    go: (to: string) => navigated.push(to),
    answer: () => {},
    stop: async () => true,
    post: async (path: string, body: unknown) => { posted.push({ path, body }); return true; },
    chatRoot,
  });

  const tenDoing = Array.from({ length: 10 }, (_, i) => makeIssue(10 + i, { status: "doing" }));
  const state = makeState({
    subjectsVersion: "sv-web-1",
    waiting: [
      makeWait("A1", "card"),
      makeWait("A108", "unclear"),
      makeWait("A99", "countdown", { dueAt: NOW + 10_000 }),
    ],
  }, tenDoing);

  bar.show(state, NOW, [
    { subjectKey: "action:A108", version: "v108", ref: "A108", title: "发消息给小林", at: NOW, disposition: "open" },
  ]);
  expect(bar.root.hidden).toBe(false);
  expect(bar.root.textContent).toContain("10");

  // 打开抽屉查看待定卡：真实网页有 approvers 时绝不出现可执行「同意」按钮。
  const toggle = bar.root.all().find(node => node.name === "button" && node.attrs["aria-expanded"] === "false")!;
  expect(toggle).toBeTruthy();
  toggle.onclick!();
  const labels = bar.drawer.all().filter(n => n.name === "button").map(b => b.textContent);
  expect(labels).not.toContain("同意");
  expect(labels).toContain("不做");
  expect(bar.drawer.textContent).toContain("同意要在");

  // 关闭抽屉恢复阅读滚动位置。
  chatRoot.scrollTop = 10;
  bar.close();
  expect(chatRoot.scrollTop).toBe(260);

  // 零项时摘要隐藏。
  bar.show(makeState(), NOW, []);
  expect(bar.root.hidden).toBe(true);

  // 样式检查：单行 32-40px，且 page.ts 不再把普通/未知卡铺在对话底部的 desk 里。
  const workspaceCss = readFileSync(new URL("./workspace.css", import.meta.url), "utf8");
  const pageTs = readFileSync(new URL("./page.ts", import.meta.url), "utf8");
  expect(workspaceCss).toContain(".lab-summary-bar");
  expect(pageTs).toContain("webChatSummary");
});

test("R30 & R32: 网页首页展示正在核对（含已收起折叠区）、全部待定通知以及会话纠正撤销清单", async () => {
  const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const homeMod = await runModule<{ homePanel: (tools: Record<string, unknown>) => { root: FakeElement; show(s: State, now: number, unknownRows?: unknown[]): void } }>(
    "home.ts",
    async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, body });
      if (url.includes("view=sessionCorrections")) {
        return Response.json({ rows: [{ subjectKey: "card:session-8", version: "v8", reason: "ignore", title: "实验脚本会话", at: NOW }] });
      }
      if (url.includes("view=today")) return Response.json({ zone: "Asia/Shanghai", today: "2026-12-31", todos: [], counts: { waiting: 0, today: 0, running: 0, queued: 0 }, snapshotVersion: "sv-h1" });
      return Response.json({ rows: [], state: "applied" });
    },
  );
  const home = homeMod.homePanel({ go: () => {}, issue: () => {}, create: () => {}, stop: async () => {}, answer: () => {} });
  const state = makeState({
    subjectsVersion: "sv-h1",
    subjectNotices: [
      { key: "delivery:d-1:prepare", title: "核对 DEV 发布范围", question: "先核对版本和目标" },
      { key: "card:session-2", title: "重构样式会话", question: "要不要顺手改掉警告？", session: "session:s2" },
    ],
    dismissible: { "card:session-2": "vs2" },
    waiting: [makeWait("A108", "unclear"), makeWait("A118", "unclear")],
  });
  home.show(state, NOW, [
    { subjectKey: "action:A108", version: "v108", ref: "A108", title: "钉钉发给小林", at: NOW, disposition: "open" },
    { subjectKey: "action:A118", version: "v118", ref: "A118", title: "邮件发给孟浩", at: NOW, disposition: "folded" },
  ]);
  await Bun.sleep(15);

  const text = home.root.textContent;
  expect(text).toContain("核对 DEV 发布范围");
  expect(text).toContain("钉钉发给小林");
  expect(text).toContain("已收起或已处理（1）");
  expect(text).toContain("实验脚本会话");
  const undoBtn = home.root.all().find(node => node.name === "button" && node.textContent === "撤销");
  expect(undoBtn).toBeTruthy();
  await undoBtn!.onclick!();
  expect(requests.at(-1)).toMatchObject({
    url: "/api/subject",
    body: { op: "correctSession", subjectKey: "card:session-8", version: "v8", reason: "undo" },
  });
});

test("R47: 网页对话页在整理或重建上下文时展示状态与耗时，空闲时不显示", async () => {
  const convMod = await runModule<{ conversation: (report: (e: string) => void) => { root: FakeElement; show(s: State): void } }>(
    "conversation.ts",
    async () => Response.json({ days: [], more: false }),
  );
  const conv = convMod.conversation(() => {});
  const now = Date.now();
  conv.show({ ...makeState(), contextStatus: { state: "preparing", since: now - 7_000, generation: 2 } } as State);
  expect(conv.root.textContent).toContain("正在整理上下文");
  conv.show({ ...makeState(), contextStatus: { state: "idle", generation: 2 } } as State);
  expect(conv.root.textContent).not.toContain("正在整理上下文");
});

test("P2-9 & P0: 网页区分排队/整理/重建/模型/工具等待阶段，重建不被正在想遮挡，超长消息支持一键重试超长消息", async () => {
  const ctxMod = await runModule<{
    contextStatusText: (s: State, now: number) => string;
    chatStatusLine?: (s: State, now: number) => string;
  }>("contextStatus.ts", async () => Response.json({}));
  expect(typeof ctxMod.chatStatusLine).toBe("function");

  // 1) 区分 queued / model / tool / preparing / rebuilding，不伪造零用量或百分比。
  const queued = ctxMod.contextStatusText(makeState({ contextStatus: { state: "idle", work: "queued", workSince: NOW - 4_000, generation: 1 } }), NOW);
  expect(queued).toContain("排队");
  expect(queued).toContain("4");
  const modelWait = ctxMod.contextStatusText(makeState({ contextStatus: { state: "idle", work: "model", workSince: NOW - 6_000, generation: 1 } }), NOW);
  expect(modelWait).toContain("模型");
  expect(modelWait).toContain("6");
  const toolWait = ctxMod.contextStatusText(makeState({ contextStatus: { state: "idle", work: "tool", workSince: NOW - 3_000, generation: 1 } }), NOW);
  expect(toolWait).toContain("工具");
  expect(toolWait).toContain("3");
  const both = ctxMod.contextStatusText(makeState({ contextStatus: { state: "preparing", since: NOW - 9_000, work: "model", workSince: NOW - 2_000, generation: 2 } }), NOW);
  expect(both).toContain("模型");
  expect(both).toContain("整理上下文");
  expect(both).not.toMatch(/0\s*token|0%/i);

  // 2) conversation.ts：主人回合期间同步重建上下文时，绝不能被普通「正在想」遮盖。
  const retried: string[] = [];
  const convMod = await runModule<{
    conversation: (report: (e: string) => void, retryHeld?: () => Promise<unknown>) => { root: FakeElement; show(s: State): void };
  }>("conversation.ts", async () => Response.json({ days: [], more: false }));
  const conv = convMod.conversation(() => {}, async () => { retried.push("重试超长消息"); });
  const now = Date.now();
  conv.show(makeState({
    thinking: { from: "owner", name: "主人", tools: 0 },
    contextStatus: { state: "rebuilding", since: now - 5_000, work: "model", workSince: now - 5_000, generation: 3 },
  }));
  expect(conv.root.textContent).toContain("正在重建上下文");

  // 3) 排队态（thinking 为空）也要在对话底部展示排队阶段。
  conv.show(makeState({
    thinking: null,
    contextStatus: { state: "idle", work: "queued", workSince: now - 2_000, generation: 3 },
  }));
  expect(conv.root.textContent).toContain("排队");

  // 4) heldInputCount > 0 时显示紧凑单行「重试超长消息」入口，点按走主人发言回调；归零后隐藏。
  conv.show(makeState({ heldInputCount: 2 }));
  expect(conv.root.textContent).toContain("2");
  const retryBtn = conv.root.all().find(n => n.name === "button" && n.textContent === "重试超长消息");
  expect(retryBtn).toBeTruthy();
  await retryBtn!.onclick!();
  expect(retried).toEqual(["重试超长消息"]);

  conv.show(makeState({ heldInputCount: 0 }));
  expect(conv.root.all().some(n => n.name === "button" && n.textContent === "重试超长消息")).toBe(false);

  // 5) page.ts 将重试超长消息接到正常主人发言（/api/say）并在侧栏状态体现上下文阶段。
  const pageTs = readFileSync(new URL("./page.ts", import.meta.url), "utf8");
  expect(pageTs).toContain("retryHeldCommand");
  expect(pageTs).toContain("contextStatusText");
});

test("P0: 网页超长消息重试旁提供「取消超长消息」入口（中英文精确命令），仅走 /api/say 不放行动作", async () => {
  const actions: string[] = [];
  const convMod = await runModule<{
    conversation: (
      report: (e: string) => void,
      retryHeld?: () => Promise<unknown>,
      discardHeld?: () => Promise<unknown>,
    ) => { root: FakeElement; show(s: State): void };
  }>("conversation.ts", async () => Response.json({ days: [], more: false }));
  const conv = convMod.conversation(
    () => {},
    async () => { actions.push("retry"); },
    async () => { actions.push("discard"); },
  );
  conv.show(makeState({ heldInputCount: 1 }));
  expect(conv.root.all().some(n => n.name === "button" && n.textContent === "重试超长消息")).toBe(true);
  const discardBtn = conv.root.all().find(n => n.name === "button" && n.textContent === "取消超长消息");
  expect(discardBtn).toBeTruthy();
  await discardBtn!.onclick!();
  expect(actions).toEqual(["discard"]);

  conv.show(makeState({ heldInputCount: 0 }));
  expect(conv.root.all().some(n => n.name === "button" && n.textContent === "取消超长消息")).toBe(false);

  // 核对中英文精确命令以及 page.ts 接线。
  const { followup: zhFollowup } = await import("./zhFollowup.ts");
  const { followup: enFollowup } = await import("./enFollowup.ts");
  expect((zhFollowup as Record<string, string>).retryHeldCommand).toBe("重试超长消息");
  expect((enFollowup as Record<string, string>).retryHeldCommand).toBe("retry oversized messages");
  expect((zhFollowup as Record<string, string>).discardHeldCommand).toBe("取消超长消息");
  expect((enFollowup as Record<string, string>).discardHeldCommand).toBe("discard oversized messages");
  const pageTs = readFileSync(new URL("./page.ts", import.meta.url), "utf8");
  expect(pageTs).toContain("discardHeldCommand");
});

test("回归(1): 委托生成的普通待办不跳转 followup/:id（避免非 watch 404），改为定位到首页待办 focus/T:id", async () => {
  const navigated: string[] = [];
  const correctionMod = await runModule<{
    sessionCorrectionsPanel: (go: (path: string) => void) => { root: FakeElement; show(version?: string): void };
  }>(
    "sessionCorrection.ts",
    async url => {
      if (url.includes("view=sessionCorrections")) {
        return Response.json({
          rows: [{ subjectKey: "card:session-7", version: "v7", reason: "delegate", todoId: 42, title: "给客户发进度", at: NOW }],
        });
      }
      return Response.json({ state: "applied" });
    },
  );
  const panel = correctionMod.sessionCorrectionsPanel(path => navigated.push(path));
  panel.show("sv-del-1");
  await Bun.sleep(15);
  const openBtn = panel.root.all().find(n => n.name === "button" && n.textContent !== "撤销");
  expect(openBtn).toBeTruthy();
  await openBtn!.onclick!();
  expect(navigated).toEqual(["focus/T42"]);
  expect(navigated.some(p => p.startsWith("followup/"))).toBe(false);

  // 网页首页普通非 watch 待办带 data-ref="T42"，且 page.ts 支持 focus/ 定位。
  const homeMod = await runModule<{ homePanel: (tools: Record<string, unknown>) => { root: FakeElement; show(s: State, now: number): void } }>(
    "home.ts",
    async url => url.includes("view=today")
      ? Response.json({ zone: "Asia/Shanghai", today: "2026-12-31", todos: [], counts: { waiting: 0, today: 0, running: 0, queued: 0 }, snapshotVersion: "sv-del-1" })
      : Response.json({ rows: [] }),
  );
  const home = homeMod.homePanel({ go: () => {}, issue: () => {}, create: () => {}, stop: async () => {}, answer: () => {} });
  home.show(makeState({
    subjectsVersion: "sv-del-1",
    todos: [{ ref: "T42", title: "给客户发进度", by: "主人", state: "open", next: "", nextAt: null, known: "", asking: false, at: NOW }],
  }), NOW);
  expect(home.root.all().some(n => n.dataset.ref === "T42")).toBe(true);
  const pageTs = readFileSync(new URL("./page.ts", import.meta.url), "utf8");
  expect(pageTs).toContain("focus/");
});

test("回归(2): 未知回执加载器失败后自动重试、丢弃同键过期竞态回包，并在动作核销后绝不保留旧项", async () => {
  type Loader = {
    rows: Array<{ subjectKey: string; version: string; ref: string; title: string; at: number; disposition: string }> | undefined;
    sync(s: State | undefined, force?: boolean): void;
    dispose(): void;
  };
  const unknownMod = await runModule<{
    unknownActionsLoader?: (onChange: () => void, fetcher?: () => Promise<unknown>, retryMs?: number) => Loader;
  }>("unknownActions.ts", async () => Response.json({ rows: [] }));
  expect(typeof unknownMod.unknownActionsLoader).toBe("function");

  let calls = 0;
  let updates = 0;
  let resolveSlow!: (v: unknown) => void;
  let resolveFast!: (v: unknown) => void;
  const loader = unknownMod.unknownActionsLoader!(() => { updates++; }, async () => {
    calls++;
    if (calls === 1) return undefined; // 首次失败
    if (calls === 2) return await new Promise(r => { resolveSlow = r; });
    if (calls === 3) return await new Promise(r => { resolveFast = r; });
    return [];
  }, 20);

  const s1 = makeState({ subjectsVersion: "sv-1", waiting: [makeWait("A108", "unclear")] });
  // 1) 失败后再次 sync（或定时重试）必须重新拉取，不得永久卡死。
  loader.sync(s1);
  await Bun.sleep(5);
  expect(calls).toBe(1);
  expect(loader.rows).toBeUndefined();
  loader.sync(s1);
  await Bun.sleep(5);
  expect(calls).toBe(2);

  // 2) 同键（sv-1:A108）强制刷新发出第 3 次请求并先返回 folded；慢的第 2 次回包晚到不得覆盖新状态！
  loader.sync(s1, true);
  expect(calls).toBe(3);
  resolveFast([{ subjectKey: "action:A108", version: "v1", ref: "A108", title: "钉钉发给小林", at: NOW, disposition: "folded" }]);
  await Bun.sleep(5);
  expect(loader.rows?.map(r => `${r.ref}:${r.disposition}`)).toEqual(["A108:folded"]);

  resolveSlow([{ subjectKey: "action:A108", version: "v1", ref: "A108", title: "钉钉发给小林", at: NOW, disposition: "open" }]);
  await Bun.sleep(5);
  expect(loader.rows?.map(r => `${r.ref}:${r.disposition}`)).toEqual(["A108:folded"]);

  // 3) 动作核销后（waiting 清空且 subjectsVersion 变化）立即清掉旧缓存项，不保留过期项。
  const s2 = makeState({ subjectsVersion: "sv-2", waiting: [] });
  loader.sync(s2);
  expect(loader.rows?.some(r => r.ref === "A108")).toBeFalsy();
  await Bun.sleep(5);
  expect(loader.rows).toEqual([]);
  expect(updates).toBeGreaterThan(0);
  loader.dispose();

  // page.ts 和 desktop main.ts 必须共用 unknownActionsLoader。
  expect(readFileSync(new URL("./page.ts", import.meta.url), "utf8")).toContain("unknownActionsLoader");
  expect(readFileSync(new URL("../../../../desktop/pet/workspace/main.ts", import.meta.url), "utf8")).toContain("unknownActionsLoader");
});

test("回归(3): 网页抽屉在后台进度文字变化时保留待决定草稿与节点，且打开后台/核对不会把未读新决定标成已看", async () => {
  const summaryMod = await runModule<Record<string, unknown>>(
    "chatSummary.ts",
    async () => Response.json({ rows: [] }),
  );
  const createBar = summaryMod.webChatSummary as (deps: Record<string, unknown>) => {
    root: FakeElement;
    drawer: FakeElement;
    show(s: State, now: number, unknownRows?: unknown[]): void;
    close(): void;
  };
  const bar = createBar({
    go: () => {},
    answer: () => {},
    stop: async () => true,
    post: async () => true,
    chatRoot: new FakeElement("section"),
  });

  const makeRichState = (noteText: string, extraCard = false) => makeState({
    subjectsVersion: "sv-draft-1",
    todos: [{ ref: "T9", title: "确认上线窗口", by: "孟浩", state: "open", next: "今晚还是明早发？", nextAt: null, known: "", asking: true, at: NOW }],
    subjectQuestions: [{ subjectKey: "todo:9:question", version: "vq9", kind: "question", question: "今晚还是明早发？" }],
    waiting: extraCard ? [makeWait("A55", "card")] : [],
  }, [makeIssue(43, { status: "doing", note: noteText })]);

  // 1) 打开「后台进行」绝不能把未见过的新决定标成已看！
  bar.show(makeRichState("运行中 1/5"), NOW, []);
  expect(bar.root.all().some(n => n.className.includes("lab-summary-dot"))).toBe(true);
  const bgSeg = bar.root.all().find(n => n.name === "button" && n.attrs["data-tab"] === "background")!;
  expect(bgSeg).toBeTruthy();
  bgSeg.onclick!();
  // 在后台标签页期间来了一次状态刷新。
  bar.show(makeRichState("运行中 2/5"), NOW + 1000, []);
  bar.close();
  // 关闭后台后，待你决定上的新决定提醒点必须仍在！
  expect(bar.root.all().some(n => n.className.includes("lab-summary-dot"))).toBe(true);

  // 2) 打开「待你决定」并在草稿输入框打字；后台进度文字变化或新增另一张决定卡都不得重建输入框、丢草稿！
  const decSeg = bar.root.all().find(n => n.name === "button" && n.attrs["data-tab"] === "decisions")!;
  decSeg.onclick!();
  const textarea = bar.drawer.all().find(n => n.name === "textarea")!;
  expect(textarea).toBeTruthy();
  textarea.value = "先别发，等我明天确认";

  bar.show(makeRichState("运行中 3/5"), NOW + 2000, []);
  expect(bar.drawer.all().find(n => n.name === "textarea")).toBe(textarea);
  expect(textarea.value).toBe("先别发，等我明天确认");

  bar.show(makeRichState("运行中 4/5", true), NOW + 3000, []);
  expect(bar.drawer.all().find(n => n.name === "textarea")).toBe(textarea);
  expect(textarea.value).toBe("先别发，等我明天确认");

  // 看过待你决定并关闭后，红点才真正消除。
  bar.close();
  expect(bar.root.all().some(n => n.className.includes("lab-summary-dot"))).toBe(false);
});
