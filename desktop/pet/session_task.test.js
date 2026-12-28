import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("web/pet.js", import.meta.url), "utf8");
test("会话完成气泡和记录只显示标题与摘要，普通交付和审查仍保留证据", () => {
  const state = { booted: true, items: new Map(), noticeLog: [] };
  const dispatch = new Function("state", `
    let noticeTimer;
    const maybeApproach = () => {}, nod = () => {}, render = () => {}, setTimeout = () => 0;
    ${source.slice(source.indexOf("function flashNotice("), source.indexOf("let doneNoteTimer"))}
    ${source.slice(source.indexOf("function noteSaid("), source.indexOf("const errorText ="))}
    return onHubEvent;`)(state);
  const deliver = (type, details) => {
    const id = String(state.items.size);
    const card = { kind: "delivered", subject_ref: { type, id }, headline: "缩小加载动画", body: "已缩小到 192px。", ...details };
    dispatch(JSON.stringify({ type: "feed.upsert", item: { type: "card", id, card } }));
    expect(state.noticeLog.at(-1)).toBe(state.notice);
    return state.notice;
  };
  expect(deliver("agent_session", { facts: [{ key: "project", value: "网站" }, { key: "agent", value: "Codex" }] }))
    .toMatchObject({ title: "缩小加载动画", body: "已缩小到 192px。", completed: true });
  const id = "018e1000-aaaa-7000-8000-111111111111";
  for (const body of [id, id + " " + id, (id + " ").repeat(4).slice(0, 119) + "…"]) {
    expect(deliver("agent_session", { body })).toMatchObject({ title: "缩小加载动画", body: "" });
  }
  expect(deliver("agent_session", { body: "订单号 " + id }).body).toBe("订单号 " + id);
  expect(deliver("work", { body: id }).body).toBe(id);
  expect(deliver("work", { facts: [{ value: "测试通过" }] })).toMatchObject({ body: "已缩小到 192px。\n测试通过" });
  expect(deliver("work", { facts: [{ key: "review" }], evidence: [{ label: "位置", text: "demo.ts" }] }))
    .toMatchObject({ body: "已缩小到 192px。\n位置 · demo.ts" });
});

const form = source.slice(source.indexOf("function createReviewForm"), source.indexOf("function sessionTalk"));
for (const mode of ["takeover", "watch"]) test("桌宠本人会话收下原回执且不重复派发 " + mode, async () => {
  const fields = new Map(), records = new Map(), sent = [], sha = "a".repeat(40);
  const node = () => ({ value: "", append() {}, setAttribute(name, label) { if (name === "aria-label") fields.set(label, this); } });
  const document = { createElement: node }, state = { conn: { state: "online" } };
  const localStorage = { getItem: key => records.get(key), setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key) };
  let submit;
  const go = { async call(name, ...args) {
    if (name === "ReviewScope") return "fixture";
    if (name === "ReviewCommits") return JSON.stringify({ subjectKey: "session:key", version: "v1", commits: [{ sha, title: "说明" }] });
    if (name === "ReviewReceipt") return JSON.stringify({ state: "applied", subjectKey: "session:key", requestId: args[0], result: { todoId: 5, rev: 1 } });
    sent.push([name, ...args]);
    throw new Error("回执丢失");
  } };
  const make = new Function("document", "state", "localStorage", "go", "makeChip", "Option",
    'const newMessageId = () => "request-task";' + form + 'return createReviewForm;')(
    document, state, localStorage, go, () => submit = node(), function() {});
  make("session:key", mode);
  await Bun.sleep(0);
  if (mode === "takeover") fields.get("接下来要改什么").value = "补完说明";
  else {
    fields.get("从哪个提交往后等").value = sha;
    fields.get("要等的文件").value = "docs/a.md";
    fields.get("最晚报告时间").value = "2099-04-12T10:00";
  }
  await submit.onclick();
  expect(sent).toEqual([[mode === "watch" ? "WatchNext" : "TakeoverSession", "session:key", "v1", "request-task",
    ...mode === "watch" ? ["docs/a.md", sha, new Date("2099-04-12T10:00").getTime()] : ["补完说明"]]]);
  expect(records.size).toBe(0);
  expect(submit.hidden).toBe(true);
});

test("已跑完的会话从记录打开跟版和接手，不增加待决定数字", () => {
  const state = { items: new Map(), conn: { state: "online" }, status: { subjects_version: "v" }, noticeLog: [], todayTodos: [] };
  const entry = { id: "session:one", kind: "delivered", headline: "导出说明", subject_ref: { type: "agent_session", id: "session:" + "a".repeat(64) } };
  state.items.set("one", { type: "card", card: entry });
  const node = () => ({ children: [], classList: { add() {} }, append(...children) { this.children.push(...children); }, querySelector() {} });
  const document = { createElement: node };
  const render = source.slice(source.indexOf("function renderBubble("), source.indexOf("function fillPanel("));
  const chips = [];
  const draw = new Function("state", "document", "makeChip", "sessionActions", `
    const $ = () => ({ querySelector() {} }), makeTopBar = () => ({}), recentMessages = () => [];
    const fillPanel = () => ({ querySelector() {} });
    const sessionIdOf = card => card.subject_ref.id;
    ${render}
    return renderBubble;`)(state, document, label => { chips.push(label); return node(); },
      key => { chips.push(key); return [node()]; });
  draw("history", {});
  expect(chips).toContain(entry.subject_ref.id);
});

for (const result of ["applied", "rejected", "unsupported"]) test("桌宠重开查无回执后按原编号撤回 " + result, async () => {
  const key = "session:fixture", storage = "xuanwu.review.fixture." + key;
  const records = new Map([[storage, "lost-request"]]), calls = [], buttons = new Map();
  const node = () => ({ value: "", append() {}, setAttribute() {} });
  const localStorage = { getItem: k => records.get(k), setItem: (k, value) => records.set(k, value), removeItem: k => records.delete(k) };
  const go = { async call(name, ...args) {
    if (name === "ReviewScope") return "fixture";
    if (name === "ReviewCommits") return JSON.stringify({ subjectKey: key, version: "v1", commits: [] });
    if (name === "ReviewReceipt") return JSON.stringify({ state: "missing", requestId: args[0] });
    calls.push([name, ...args]);
    if (result === "unsupported") throw Error("旧服务");
    return JSON.stringify({ state: result, subjectKey: key, requestId: "lost-request",
      ...(result === "applied" ? { result: { todoId: 5, rev: 1 } } : {}) });
  } };
  const make = new Function("document", "state", "localStorage", "go", "makeChip", "Option", form + 'return createReviewForm;')(
    { createElement: node }, { conn: { state: "online" } }, localStorage, go,
    label => { const btn = node(); buttons.set(label, btn); return btn; }, function() {});
  make(key, "takeover");
  await Bun.sleep(0);
  const submit = buttons.get("登记接手");
  await submit.onclick();
  expect(calls).toHaveLength(0);
  expect(records.get(storage)).toBe("lost-request");
  const cancel = buttons.get("撤回未收到的请求");
  expect(cancel?.hidden).toBe(false);
  await cancel.onclick();
  await Bun.sleep(0);
  expect(calls).toEqual([["CloseUnreceived", key, "lost-request"]]);
  if (result === "unsupported") expect(records.get(storage)).toBe("lost-request");
  else expect(records.size).toBe(0);
  if (result === "applied") expect(submit.hidden).toBe(true);
  if (result === "rejected") {
    expect(submit.textContent).toBe("登记接手");
    expect(submit.disabled).toBe(false);
  }
});
