import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// 直接跑桌宠的倒计时渲染和按钮回调，固定钟，假设备不回报 shown。
const source = readFileSync(new URL("web/pet.js", import.meta.url), "utf8");
const urgent = source.slice(source.indexOf("// ---------- 加急授权"), source.indexOf("function makeTopBar"));
function display(language, seconds, current) {
  const node = () => ({ classList: { toggle() {}, add() {} }, append() {} });
  const elements = [];
  let result;
  const state = { language, status: { language: current } };
  const render = new Function("state", "document", "makeChip", "decideCard", `
    const $ = () => document.createElement(), makeTopBar = () => document.createElement(), fillPanel = () => {};
    const isCountdown = card => card.intent === "countdown";
    const dismissKey = card => card.id + "@" + card.updated_at;
    const setInterval = () => 0, Date = { now: () => 0, parse: s => Number(s) };
    ${urgent}
    return renderUrgent;
  `)(state, { visibilityState: "hidden", createElement() { const el = node(); elements.push(el); return el; } },
    () => { const el = node(); elements.push(el); return el; },
    (card, decision, options) => { result = [card.id, decision, options.okTitle]; });
  render([{ id: "A1", intent: "countdown", headline: "原文 {0}", expires_at: seconds == null ? null : String(seconds * 1000), secondary: [{ decision: "reject" }] }]);
  elements.find(el => el.onclick).onclick();
  return { left: elements.find(el => el.className === "u-left").textContent, title: elements.find(el => el.className === "b-title").textContent, result };
}
test("倒计时未开始、正在数、数完和取消反馈按设备语言显示，不动正文和决定", () => {
  for (const [language, ready, left, soon, cancelled] of [
    ["zh-CN", "准备开始", "5 秒后开始", "马上开始", "取消了，没有做"],
    ["en-US", "Getting ready", "Starts in 5s", "Starting now", "Cancelled before starting"],
  ]) {
    expect(display(language, null).left).toBe(ready);
    expect(display(language, 5)).toEqual({ left, title: "原文 {0}", result: ["A1", "reject", cancelled] });
    expect(display(language, 0).left).toBe(soon);
  }
});

test("开着的桌宠优先使用刚推来的语言，不用重新握手", () => {
  expect(display("zh-CN", 3, "en-US").left).toBe("Starts in 3s");
  expect(display("en-US", 3, "zh-CN").left).toBe("3 秒后开始");
});

test("玄武重启后倒计时换了新版本，桌宠要再报一次看见了，带上是哪个版本", async () => {
  const calls = [], state = { urgentCursor: "A1", status: {} };
  const report = new Function("state", "document", "go", "requestAnimationFrame", `
    const isCountdown = card => card.intent === "countdown", render = () => {}, dismissKey = card => card.id + "@" + card.updated_at;
    ${urgent}
    return reportCountdowns;
  `)(state, { visibilityState: "visible" }, { call: async (...args) => { calls.push(args); return "{}"; } }, run => run());
  const card = updated_at => [{ id: "A1", intent: "countdown", updated_at }];
  for (const version of ["v1", "v1", "v2", "v2"]) report(card(version));
  expect(calls).toEqual([["Shown", "A1", "v1"], ["Shown", "A1", "v2"]]);
});
