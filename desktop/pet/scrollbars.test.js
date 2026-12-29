import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const desktop = read("workspace/desktop.css");
const pet = read("web/pet.css");

// 工作台的对话框挂在 body 上，不能只给 #app 里的区域画滚动条。
test("桌面滚动条覆盖主窗口和独立弹层，保留共享标签条的隐藏规则", () => {
  const global = desktop.match(/:root\s+:not\(\.ds-tabs[^)]*\)\s*\{([^}]+)\}/)?.[1];
  expect(global).toContain("scrollbar-width: thin");
  expect(global).toContain("scrollbar-color: var(--border-color-hover) transparent");
  const agents = read("workspace/agents.css");
  expect(agents.match(/scrollbar-(?:width|color):|::-webkit-scrollbar(?!\))/g)).toBeNull();
  expect(agents).toContain("overflow-y: auto");
});

for (const [name, css, size] of [
  ["桌面工作台", desktop, "var(--space-2)"],
  ["悬浮桌宠", pet, "8px"],
]) test(name + "的横竖滚动条在 WebKit 和标准浏览器下都看得见", () => {
  const [standard, webkit] = css.split("@supports selector(::-webkit-scrollbar)");
  expect(standard.match(/scrollbar-width:\s*none|scrollbar-color:\s*transparent\s+transparent/g)).toBeNull();
  expect(standard.match(/scrollbar-width:\s*thin/g)).not.toBeNull();
  expect(standard.match(/scrollbar-color:\s*[^;]+ transparent;/g)).not.toBeNull();
  // WebKit 同时支持标准属性时，非 auto 值会覆盖自定义样式。
  expect(webkit).toContain("scrollbar-width: auto");
  expect(webkit).toContain("scrollbar-color: auto");
  const rail = webkit.match(/::-webkit-scrollbar\s*\{([^}]+)\}/)?.[1];
  expect(rail).toContain("width: " + size);
  expect(rail).toContain("height: " + size);
  const thumb = webkit.match(/::-webkit-scrollbar-thumb\s*\{([^}]+)\}/)?.[1];
  expect(thumb).toContain("18%, transparent) padding-box");
  expect(thumb).toContain("border: 2px solid transparent");
  expect(webkit).toContain("::-webkit-scrollbar-thumb:hover");
  expect(webkit).toContain("::-webkit-scrollbar-thumb:active");
});
