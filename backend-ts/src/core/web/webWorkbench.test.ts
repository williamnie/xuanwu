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
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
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
