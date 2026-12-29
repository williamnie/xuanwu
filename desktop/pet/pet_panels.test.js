import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = name => readFileSync(new URL("web/" + name, import.meta.url), "utf8");
const source = read("pet.js");
const between = (first, last) => source.slice(source.indexOf(first), source.indexOf(last));

test("记录、换宠和免打扰互斥，菜单栏唤起换宠也收起记录", () => {
  const state = { historyOpen: false, skinOpen: false, quietOpen: false, todayTicket: 0 };
  const controls = {}, events = {};
  const $ = id => controls[id] ??= { querySelector: () => ({ scrollTop: 42 }) };
  const go = { on(name, run) { events[name] = run; }, call: async () => '{"todos":[]}' };
  new Function("state", "$", "go", "render", `
    ${between('$("i-menu").onclick', "function minutesUntilMorning")}
    ${between('go.on("openSkinPicker"', 'go.on("focusInput"')}
  `)(state, $, go, () => {});
  const open = () => ["history", "skin", "quiet"].filter(name => state[name + "Open"]);
  for (const name of ["history", "skin", "history", "quiet", "history"]) {
    $("t-" + name).onclick();
    expect(open()).toEqual([name]);
    if (name !== "history") expect(state.historyTop).toBe(42);
  }
  events.openSkinPicker();
  expect(open()).toEqual(["skin"]);
});

test("历史按本地日历区分昨天与更早的日期，跨午夜的回复有自己的时间", () => {
  const now = new Date(2027, 0, 2, 0, 30);
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
  }
  const message = (role, day, h, m) => ({ role, text: "消息", at: new Date(2027, 0, day, h, m).toISOString() });
  const messages = [message("user", 0, 16, 8), message("user", 1, 23, 59),
    message("xuanwu", 2, 0, 1), message("user", 2, 0, 2), message("xuanwu", 2, 0, 3)];
  const state = { items: new Map(), status: {}, conn: {}, noticeLog: [] };
  const stamps = [];
  const document = { createElement(tag) {
    const el = { append() {} };
    if (tag === "time") stamps.push(el);
    return el;
  } };
  new Function("state", "document", "Date", "recentMessages", `
    const $ = () => ({querySelector() {}}), makeTopBar = () => ({}), renderMarkdown = () => {};
    const fillPanel = () => ({querySelector() {}});
    ${between('const hhmm =', 'function quietLabel()')}
    ${between('function renderBubble(', 'function fillPanel(')}
    renderBubble("history", {});
  `)(state, document, Clock, () => messages);
  expect(stamps.map(one => one.textContent)).toEqual(["2026年12月31日 16:08", "昨天 23:59", "00:01", "00:02"]);
});

test("工具条允许状态独占一行，操作文字不可被压成两行", () => {
  const css = read("pet.css").match(/\.tools-bar\s*\{[\s\S]*?\.t-btn\s*\{[^}]*\}/)?.[0] ?? "";
  expect(css).toMatch(/\.tools-bar\s*\{[^}]*flex-wrap:\s*wrap/);
  expect(css).toMatch(/\.t-status\s*\{[^}]*flex-basis:\s*100%/);
  expect(css).toMatch(/\.t-btn\s*\{[^}]*white-space:\s*nowrap/);
});
