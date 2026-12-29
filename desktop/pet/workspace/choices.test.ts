import { test, expect } from "bun:test";
import { nextChoice, searchChoice, menuBounds, stillCurrent } from "./choices.ts";

const options = [
  { text: "保留旧值", disabled: true },
  { text: "Claude", disabled: false },
  { text: "暂停", disabled: true },
  { text: "Codex", disabled: false },
];

test("键盘首尾跳转和循环绕开禁用项，空列表和全部禁用都不能确认", () => {
  expect(nextChoice(options, 1, 1)).toBe(3);
  expect(nextChoice(options, 3, 1)).toBe(1);
  expect(nextChoice(options, 1, -1)).toBe(3);
  expect(nextChoice(options, -1, 1)).toBe(1);
  expect(nextChoice(options, -1, -1)).toBe(3);
  expect(nextChoice([], 0, 1)).toBe(-1);
  expect(nextChoice(options.slice(0, 1), 0, -1)).toBe(-1);
});

test("长列表按前缀查找，不截断第 257 项，跳过禁用的同名项", () => {
  const long = Array(256).fill({ text: "控制台", disabled: true });
  expect(searchChoice([...long, ...options], -1, "coD")).toBe(259);
  expect(searchChoice(options, 3, "c")).toBe(1);
  expect(searchChoice(options, 1, "保留")).toBe(-1);
});

test("选择器在 420 窄窗口中靠右、靠底时向上展开，不超出边界", () => {
  const result = menuBounds({left: 300, top: 391, bottom: 423, width: 108}, 420, 460, 600);
  expect(result.up).toBe(true);
  expect(result.left + result.width).toBeLessThanOrEqual(412);
  expect(result.left).toBeGreaterThanOrEqual(8);
  expect(result.height).toBeLessThanOrEqual(379);
  expect(menuBounds({left: 8, top: 4, bottom: 36, width: 404}, 420, 520, 210).up).toBe(false);
});

test("打开后列表若换序、禁用或刷新，旧位置不能提交别的值", () => {
  const a = { value: "codex", label: "Codex", disabled: false };
  expect(stillCurrent(a, { ...a })).toBe(true);
  expect(stillCurrent(a, { ...a, disabled: true })).toBe(false);
  expect(stillCurrent(a, { ...a, value: "claude" })).toBe(false);
  expect(stillCurrent(a, { ...a, label: "Claude" })).toBe(false);
  expect(stillCurrent(a, undefined)).toBe(false);
});

test("下拉高亮用底色，工作台、项目和日报都不在选项左边画竖条", async () => {
  const styles = await Promise.all(["chrome.css", "../../../backend-ts/src/core/web/page.css", "../web/reviewPicker.css"]
    .map(path => Bun.file(new URL(path, import.meta.url)).text()));
  const rules = Array.from(styles.join("\n").matchAll(/([^{}]+)\{([^}]+)\}/g))
    .filter(([, selector]) => /(?:desk-options|lab-mention-row|review-options).*\[data-active\]/.test(selector));
  expect(rules.length).toBeGreaterThanOrEqual(3);
  for (const [, , body] of rules) {
    expect(body).not.toMatch(/border-(?:left|inline-start)|box-shadow:\s*inset\s+[1-9]/);
    expect(body).toContain("background");
  }
});
