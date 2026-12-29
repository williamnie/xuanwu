import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("web/pet.js", import.meta.url), "utf8");
const form = source.slice(source.indexOf("function createReviewForm"), source.indexOf("function sessionTalk"));
const entries = ["a", "b", "c"].map((ch, i) => ({ sha: ch.repeat(40), title: "提交 " + (i + 1) }));

async function mount(mode, commits = entries) {
  const elements = [], requests = [];
  const document = { createElement(tag) {
    const node = {
      tag, attrs: {}, children: [], value: "", textContent: "",
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
      append(...kids) { this.children.push(...kids); },
      focus() { document.activeElement = this; },
      scrollIntoView() { this.visible = true; },
    };
    elements.push(node);
    return node;
  } };
  const go = { async call(name, ...args) {
    if (name === "ReviewScope") return "fake";
    if (name === "ReviewCommits") return JSON.stringify({ subjectKey: "session:test", version: "v2", commits });
    requests.push([name, ...args]);
    return JSON.stringify({ subjectKey: args[0], requestId: args[2], state: "applied", result: { todoId: 8, rev: 1 } });
  } };
  const records = new Map();
  const localStorage = { getItem: k => records.get(k), removeItem: k => records.delete(k), setItem: (k, v) => records.set(k, v) };
  const makeChip = text => Object.assign(document.createElement("button"), { textContent: text });
  const create = new Function("document", "go", "state", "localStorage", "makeChip", "Option",
    'const newMessageId = () => "test-id";' + form + 'return createReviewForm;')(
    document, go, { conn: { state: "online" } }, localStorage, makeChip, function() {});
  create("session:test", mode);
  await Bun.sleep(0);
  const byLabel = label => elements.find(n => n.attrs["aria-label"] === label);
  const trigger = byLabel(mode === "watch" ? "从哪个提交往后等" : "选一个提交");
  expect(trigger.tag).toBe("button");
  expect(trigger.attrs.role).toBe("combobox");
  const list = elements.find(n => n.attrs.role === "listbox");
  const options = elements.filter(n => n.attrs.role === "option");
  const send = elements.find(n => n.textContent === (mode === "watch" ? "开始等版" : "开始评审"));
  return { trigger, list, options, send, requests, byLabel };
}

test("桌宠评审用键盘选提交，方向键只移动高亮，Esc 不收起整只桌宠，提交完整 SHA", async () => {
  const { trigger, list, send, requests, byLabel } = await mount("review");
  const key = value => {
    let stopped = false;
    trigger.onkeydown({ key: value, preventDefault() {}, stopPropagation() { stopped = true; } });
    return stopped;
  };
  expect(trigger.attrs["aria-expanded"]).toBe("false");
  trigger.onclick();
  expect(list.hidden).toBe(false);
  key("End");
  expect(trigger.value).toBe("");
  expect(key("Escape")).toBe(true);
  expect(list.hidden).toBe(true);
  expect(trigger.attrs["aria-activedescendant"]).toBeUndefined();
  expect(key("Escape")).toBe(false);
  key("ArrowDown");
  key("End");
  key("ArrowUp");
  key("Enter");
  expect(trigger.value).toBe(entries[1].sha);
  expect(trigger.attrs["aria-expanded"]).toBe("false");
  byLabel("要核对什么").value = "核对按钮";
  await send.onclick();
  expect(requests).toEqual([["StartReview", "session:test", "v2", "test-id", entries[1].sha, "", "核对按钮", []]]);
});

test("等版可点击提交，离开选择框保留选中值，不会自动派发", async () => {
  const { trigger, list, options, send, requests, byLabel } = await mount("watch");
  trigger.onclick();
  options.at(-1).onclick();
  expect(options.at(-1).attrs["aria-selected"]).toBe("true");
  expect(trigger.value).toBe(entries[2].sha);
  trigger.onclick();
  trigger.onblur();
  expect(list.hidden).toBe(true);
  expect(requests).toEqual([]);
  byLabel("要等的文件").value = "docs/notes.md";
  byLabel("最晚报告时间").value = "2099-01-01T10:00";
  await send.onclick();
  expect(requests).toEqual([["WatchNext", "session:test", "v2", "test-id", "docs/notes.md", entries[2].sha, new Date("2099-01-01T10:00").getTime()]]);
});

test("没有可选提交时，选择和派发都不可用", async () => {
  const { trigger, send } = await mount("watch", []);
  expect(trigger.disabled).toBe(true);
  expect(send.disabled).toBe(true);
});
