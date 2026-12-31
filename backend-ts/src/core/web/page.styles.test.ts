import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

/** 第 4 关考题：网页只用 docs/design-system 里登记过的东西，跟线上前端守同一份合同。 */
const here = new URL("./", import.meta.url);
const files = readdirSync(here).filter(name => /\.(css|html|ts)$/.test(name) && !name.includes(".test."));
const read = (name: string) => readFileSync(new URL(name, here), "utf8");
const css = () => files.filter(name => name.endsWith(".css")).map(read).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
const values = (property: string) => [...css().matchAll(new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;}]+)`, "g"))].map(match => match[1].trim());

test("颜色、字号、圆角、阴影都来自令牌", () => {
  expect(css().length).toBeGreaterThan(500);
  expect(css().match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) ?? []).toEqual([]);
  expect(values("font-size").filter(value => !/^var\(--text-[\w-]+\)$/.test(value))).toEqual([]);
  expect(values("border-radius").filter(value => !/^(0|50%|var\(--(radius-(xs|sm|md|lg)|button-radius)\))$/.test(value))).toEqual([]);
  expect(values("box-shadow").filter(value => !/^(none|var\(--shadow-(sm|lg)\)|0 0 0 3px var\(--[\w-]+-glow\)|inset .*var\(--primary\))$/.test(value))).toEqual([]);
  expect(css()).not.toMatch(/(?:^|[\s;{])font\s*:/);
});

test("间距只用登记过的档", () => {
  const spacing = ["gap", "row-gap", "column-gap", "padding(?:-\\w+){0,2}", "margin(?:-\\w+){0,2}"].flatMap(values).flatMap(value => value.split(/\s+/));
  expect(spacing.filter(part => !/^(0|auto|var\(--(space-[\d-]+|page-gutter)\))$/.test(part))).toEqual([]);
});

test("用到的令牌都登记过", () => {
  const tokens = readFileSync(new URL("../../../../docs/design-system/tokens.css", here), "utf8");
  const used = new Set([...files.map(read).join("\n").matchAll(/var\((--[\w-]+)/g)].map(match => match[1]));
  expect([...used].filter(name => !tokens.includes(`${name}:`))).toEqual([]);
});

test("动效克制，图标只有 lucide 的几档，没有 emoji 和内联样式", () => {
  const slow = [...css().matchAll(/transition[^;}]*?(\d+)ms/g)].filter(match => Number(match[1]) > 180);
  expect(slow.map(match => match[0])).toEqual([]);
  expect(css()).not.toMatch(/gradient\(|backdrop-filter|scale\(/);
  const source = files.filter(name => !name.endsWith(".css")).map(read).join("\n");
  expect(source).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(source).not.toMatch(/style=|\.style\./);
  expect(source).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/); // 别人写的字不当成网页
  for (const size of [...source.matchAll(/icon\("[\w-]+",\s*(\d+)/g)].map(match => Number(match[1]))) expect([13, 14, 15, 16, 34]).toContain(size);
});

test("新建 Issue 的目标输入框随内容增高，附件栏上方不显示拖拽柄", () => {
  const styles = read("../../../../docs/design-system/components.css") + "\n" + css();
  const selectors = [".ds-composer textarea", ".lab-composer textarea", ".lab-issue-dialog .lab-composer textarea"];
  const rules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, name]) => selectors.includes(name.trim()));
  const declarations = rules.map(([, , body]) => body).join("\n");
  expect(declarations).toContain("field-sizing: content");
  expect(new Set([...declarations.matchAll(/resize:\s*(\w+)/g)].map(match => match[1]))).toEqual(new Set(["none"]));
});

test("三档断点跟规范一致", () => {
  const widths = [...css().matchAll(/@media[^{]*?(\d+)px/g)].map(match => Number(match[1]));
  expect(widths).toContain(980);
  expect(widths).toContain(760);
  expect(widths.filter(width => ![980, 760, 680].includes(width))).toEqual([]);
});

test("日报只滚动正文，项目和日期都不用系统下拉框", () => {
  const rules = new Map([...css().matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [selector.trim(), body]));
  expect(rules.get(".lab-diary")).toContain("overflow: hidden");
  expect(rules.get(".lab-diary-scroll")).toContain("overflow-y: auto");
  expect(read("daily.ts")).not.toContain('tag("select"');
});

test("看板抽屉在窄屏内收，派活过程和长输出跟随抽屉滚动", () => {
  const rules = new Map([...css().matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [selector.trim(), body]));
  expect(read("board.ts")).toContain("lab-side-body lab-issue-drawer");
  expect(rules.get(".lab-side:has(> .lab-issue-drawer:not([hidden]))")).toContain("width: min(640px, 100%)");
  const content = rules.get(".lab-issue-drawer :is(.lab-steps, .lab-code--lines)");
  expect(content).toContain("max-height: none");
  expect(content).toContain("overflow: visible");
});

test("会话详情保留恢复命令和原会话回复，不再显示评审、等版和接手入口", async () => {
  const build = await Bun.build({ entrypoints: [import.meta.dir + "/sessions.ts"], target: "browser" });
  const page = await build.outputs[0].text();
  // 词表和其他页面共用，只检查会话详情实际调用的文案。
  const labels = [...page.matchAll(/\bt\("(\w+)"/g)].map(match => match[1]);
  expect(page).toContain(".resume_command");
  expect(labels).toContain("sessionReplyLabel");
  for (const label of ["reviewRequest", "watchNext", "takeoverEdit"]) expect(labels).not.toContain(label);
});

test("对话消息卡片和搜索高亮不使用左侧色条", () => {
  const rules = [...css().matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.replace(/\s+/g, " ").trim(),
    body,
  }));
  const chatLeftBars = rules.filter(({ selector, body }) =>
    /\.(?:lab-line|lab-away|lab-system|lab-found)\b/.test(selector)
    && /\bborder-left\s*:/.test(body),
  );
  expect(chatLeftBars).toEqual([]);
});

test("工作台侧栏保留龟甲标志、移除山水，首页和任务详情在手机上恢复单栏", async () => {
  const build = await Bun.build({ entrypoints: [import.meta.dir + "/index.html"], target: "browser" });
  expect(build.success).toBe(true);
  const sheets = build.outputs.filter(asset => asset.path.endsWith(".css"));
  const styles = (await Promise.all(sheets.map(asset => asset.text()))).join("\n");
  const scripts = await Promise.all(build.outputs.filter(asset => asset.path.endsWith(".js")).map(asset => asset.text()));
  expect(scripts.join("")).toContain("lab-mark");
  expect([...scripts, styles].some(asset => /lab-land\b|lab-mist\b/.test(asset))).toBe(false);
  for (const selector of [".lab-today-grid", ".lab-issue-cols"]) {
    expect(styles).toContain(selector);
    const rows = [...styles.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(([, names]) => names.split(",").some(name => name.trim() === selector));
    expect(rows.some(([, , body]) => /grid-template-columns:\s*minmax\([^)]+\)\s+minmax\(/.test(body))).toBe(true);
    expect(rows.some(([, , body]) => /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/.test(body))).toBe(true);
  }
});

test("待办卡按钮留出最小宽度后，文字仍在按钮正中", () => {
  expect(css()).toMatch(/\.ds-request-card \.actions \.ds-btn\s*\{[^}]*justify-content:\s*center/);
});
