import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import type { BoardIssue } from "../packages/issues/issues.ts";
import { cardsOn, homeOf, itemOf, jobTitle, pageOf, waitingCount } from "./homeRows.ts";
import type { State } from "./state.ts";

afterEach(closeWeb);

const NOW = Date.parse("2026-12-26T12:00:00Z"), HOUR = 3_600_000;
const issue = (id: number, more: Partial<BoardIssue>): BoardIssue => ({
  id, ref: `Issue #${id}`, title: `事 ${id}`, status: "triage", machine: "本机", project: "报表", by: "主人", agent: null, speed: null, then: null, after: [], note: "", job: null, running: false, at: NOW - HOUR, ...more,
});
const todo = (ref: string, more: Partial<State["todos"][number]> = {}) => ({ ref, title: `待办 ${ref}`, by: "主人", state: "open", next: "", nextAt: null, known: "", asking: false, at: NOW - HOUR, ...more });
const waits = (ref: string, kind: State["waiting"][number]["kind"]) => ({ ref, kind, text: ref, note: "", cause: "", when: "", seen: false, dueAt: null, latestAt: null });
const make = (more: Partial<State> = {}, issues?: BoardIssue[]) => ({
  thinking: null, todos: [], jobs: [], waiting: [], grants: [], asks: [], alarms: [],
  pages: issues ? [{ id: "issues", name: "看板", view: { issues } }] : [], ...more,
}) as unknown as State;

test("角标只数要主人动手的：等点的卡、授权、网页上要改的、问主人的待办、等你的 issue", () => {
  const s = make({
    waiting: [waits("A1", "card"), waits("A2", "countdown"), waits("A3", "later"), waits("A4", "started"), waits("A5", "held"), waits("A6", "unclear")],
    grants: [{ ref: "G1", ban: false, text: "", state: "card", seen: false }, { ref: "G2", ban: false, text: "", state: "on", seen: true }],
    asks: [{ ref: "W1", text: "" }],
    todos: [todo("T1", { asking: true }), todo("T2"), todo("T3", { asking: true, state: "done" })],
  }, [issue(1, { status: "needs_user" }), issue(2, { status: "doing" }), issue(3, { status: "done" })]);
  expect(waitingCount(s)).toBe(5);
  expect(waitingCount(make())).toBe(0);
});

test("首页分清楚：问主人的不混进待办，等你的 issue 单独列出来，没装看板也能开", () => {
  const home = homeOf(make({ todos: [todo("T1", { asking: true }), todo("T2"), todo("T3", { state: "stopped" })] }, [issue(1, { status: "needs_user", note: "选哪个" }), issue(2, { status: "queued" }), issue(4, { status: "queued" })]), NOW);
  expect(home.questions.map(one => one.ref)).toEqual(["T1"]);
  expect(home.todos.map(one => one.ref)).toEqual(["T2"]);
  expect(home.issues.map(one => one.id)).toEqual([1]);
  expect(home.queued).toBe(2);
  expect(homeOf(make(), NOW)).toEqual({ picking: [], questions: [], issues: [], delivered: [], todos: [], doing: [], queued: 0 });
});

test("最近交付：issue 和待办合在一起，新的在前，最多三件，一周以前的和取消的不要", () => {
  const home = homeOf(make({ todos: [todo("T9", { state: "done", at: NOW - 2 * HOUR }), todo("T8", { state: "stopped" })] }, [
    issue(1, { status: "done", note: "考题全过", at: NOW - HOUR }), issue(2, { status: "done", at: NOW - 8 * 24 * HOUR }),
    issue(3, { status: "cancelled" }), issue(4, { status: "done", at: NOW - 3 * HOUR }), issue(5, { status: "done", at: NOW - 4 * HOUR }),
  ]), NOW);
  expect(home.delivered.map(one => one.ref)).toEqual(["Issue #1", "T9", "Issue #4"]);
  expect(home.delivered[0]).toMatchObject({ issue: 1, title: "事 1", result: "考题全过" });
  expect(home.delivered[1].issue).toBeUndefined();
});

test("在做的只露一行标题：issue 的活用 issue 的标题，别的取第一行；在验收的 issue 也算在做", () => {
  const home = homeOf(make({
    jobs: [{ ref: "J1", kind: "code", task: "很长的交代\n第二行", progress: "在跑考题", startedAt: NOW - HOUR }, { ref: "J2", kind: "research", task: "\n# 查一下汇率\n正文", progress: "", startedAt: NOW }],
  }, [issue(1, { status: "doing", job: "J1", running: true }), issue(2, { status: "doing", job: "J0", note: "在验收" })]), NOW);
  expect(home.doing).toEqual([
    { ref: "J1", title: "事 1", issue: 1, note: "在跑考题", at: NOW - HOUR, job: "J1" },
    { ref: "J2", title: "查一下汇率", note: "", at: NOW, job: "J2" },
    { ref: "Issue #2", title: "事 2", issue: 2, note: "在验收", at: NOW - HOUR },
  ]);
});

test("网址：空的是首页，对话和来信有自己的网址，设置和插件页照旧，不认识的回首页", () => {
  const s = make({ letters: { care: "", list: [] } }, []);
  expect(pageOf("", s)).toBe("home");
  expect(pageOf("chat", s)).toBe("chat");
  expect(pageOf("letters", s)).toBe("chat");
  expect(pageOf("issues", s)).toBe("issues");
  expect(pageOf("settings/plugins", s)).toBe("settings");
  expect(pageOf("projects", s)).toBe("home");
  expect(pageOf("constructor", s)).toBe("home");
});

test("首页和对话页摆全部的卡；别的页只弹倒计时和按住的，没露面的不能报成看见了", () => {
  const s = make({
    waiting: [waits("A1", "card"), waits("A2", "countdown"), waits("A3", "held"), waits("A4", "later")],
    grants: [{ ref: "G1", ban: false, text: "", state: "card", seen: false }], asks: [{ ref: "W1", text: "" }],
  });
  const refs = (page: string) => { const on = cardsOn(page, s); return [...on.asks, ...on.waiting, ...on.grants].map(one => one.ref); };
  expect(refs("home")).toEqual(["W1", "A1", "A2", "A3", "A4", "G1"]);
  expect(refs("chat")).toEqual(refs("home"));
  for (const page of ["issues", "projects", "diary", "settings"]) expect(refs(page)).toEqual(["A2", "A3"]);
});

test("网页拿到的待办说清楚是不是在等主人回答，还有最后动它的时间", async () => {
  const web = await openWeb([say("好")]);
  const at = Date.now();
  const add = (title: string, next_kind: string) => lab!.core.store.insert("todos", { title, want: title, by_owner: 1, by_name: "主人", next_kind, created_at: at, updated_at: at });
  add("问你的", "ask_owner");
  add("自己接着做的", "do_now");
  add("等答复", "wait_for");
  add("定时再看", "check_at");
  const { todos } = await web.state();
  expect(todos.find(one => one.title === "问你的")).toMatchObject({ asking: true, at });
  expect(todos.find(one => one.title === "自己接着做的")).toMatchObject({ asking: false, waiting: false, at });
  expect(todos.filter(one => one.waiting).map(one => one.title).sort()).toEqual(["定时再看", "等答复"]);
});

test("网址能指到一张 issue、一个会话，刷新还在；乱写的编号当没写，插件关了回首页", () => {
  const s = make({}, [issue(12, {})]);
  s.pages.push({ id: "remote", name: "会话", view: {} });
  expect([pageOf("issues/12", s), itemOf("issues/12")]).toEqual(["issues", "12"]);
  const session = "remote/" + encodeURIComponent("claude:ab/c-1");
  expect([pageOf(session, s), itemOf(session)]).toEqual(["remote", "claude:ab/c-1"]);
  expect(itemOf("issues")).toBe("");
  expect(itemOf("remote/%E0%A4%A")).toBe("");
  expect(pageOf("issues/12", make())).toBe("home");
});

test("派出去的活用 issue 的标题；不是 issue 的取交代的第一行，不把整篇交代摆出来", () => {
  const job = (ref: string, task: string) => ({ ref, kind: "code", task, progress: "", startedAt: NOW });
  const s = make({ jobs: [job("J1", "很长的交代"), job("J2", "\n## 修登录按钮\n\n背景：一大段")] }, [issue(3, { title: "加导出", job: "J1" })]);
  expect(s.jobs.map(one => jobTitle(s, one))).toEqual(["加导出", "修登录按钮"]);
});

test("等版卡从稍后拿回时只在待决定区出现一次", () => {
  const target = todo("T42", { sessionTask: true });
  const state = make({ todos: [target], sessionChoices: [] });
  expect(homeOf(state, NOW).todos).toEqual([target]);
  state.sessionChoices = [42];
  const restored = homeOf(state, NOW);
  expect(restored.todos).toEqual([]);
  expect(restored.picking).toEqual([target]);
});

test("聊天派单按待办号只展示一次，正在做和等验收都能进入原任务，同名的另一件仍保留", () => {
  const s = make({
    jobs: [{ ref: "J42", kind: "code", task: "更新官网", progress: "核对构建", startedAt: NOW }],
    todos: [todo("T3", { title: "跟进发布", waiting: true }), todo("T4", { title: "更新官网" })],
  }, [issue(8, { title: "更新官网", status: "doing", job: "J42", todo: 3, running: true })]);
  const during = homeOf(s, NOW);
  expect(during.doing).toMatchObject([{ job: "J42", issue: 8, note: "核对构建" }]);
  expect(during.todos.map(t => t.ref)).toEqual(["T4"]);
  const verifying = homeOf({ ...s, jobs: [] }, NOW);
  expect(verifying.doing).toMatchObject([{ issue: 8 }]);
  expect(verifying.todos.map(t => t.ref)).toEqual(["T4"]);
  expect(homeOf({ ...s, pages: [] }, NOW).todos.map(t => t.ref)).toEqual(["T3", "T4"]);
});

test("任务关联待办不能遮掉问答、提醒、选版和独立会话跟进，取消的任务也不挡待办", () => {
  const todos = [todo("T1", { asking: true }), todo("T2", { nextAt: NOW + HOUR, waiting: true }),
    todo("T3", { watch: true }), todo("T4", { sessionTask: true }), todo("T5", { takeover: true }),
    todo("T6", { sessionTask: true }), todo("T7"), todo("T8")];
  const rows = todos.map((_, i) => issue(i + 1, { todo: i + 1, status: i === 6 ? "cancelled" : i === 7 ? "done" : "doing" }));
  const home = homeOf(make({ todos, sessionChoices: [6] }, rows), NOW);
  expect(home.questions.map(t => t.ref)).toEqual(["T1"]);
  expect(home.picking.map(t => t.ref)).toEqual(["T6"]);
  expect(home.todos.map(t => t.ref)).toEqual(["T2", "T3", "T4", "T5", "T7", "T8"]);
});

test("最近完成优先打开聊天任务，先剔除对应待办再选前三，保留单独的跟进和未显示的历史结果", () => {
  const home = homeOf(make({ todos: [
    todo("T1", { state: "done", at: NOW }), todo("T2", { state: "done", at: NOW - 2 * HOUR, watch: true }),
    todo("T3", { state: "done", at: NOW - 3 * HOUR }),
  ] }, [
    issue(41, { todo: 1, status: "done", note: "已上线" }),
    issue(42, { todo: 2, status: "done", at: NOW - 4 * HOUR }),
    issue(43, { todo: 3, status: "done", at: NOW - 8 * 24 * HOUR }),
  ]), NOW);
  expect(home.delivered.map(r => r.ref)).toEqual(["Issue #41", "T2", "T3"]);
  expect(home.delivered[0]).toMatchObject({ issue: 41, result: "已上线" });
  expect(home.delivered[1].watch).toBe(true);
});
