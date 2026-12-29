import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import type { BoardIssue } from "../../../backend-ts/src/core/packages/issues/issues.ts";

// 用独立 DOM 跑看板、详情和两个新建入口，不接真实服务。
class Element {
  children: (Element | string)[] = [];
  attrs: Record<string, string> = {};
  value = "";
  className = "";
  checked = false;
  returnValue = "";
  onclick?: () => void | Promise<void>;
  onclose?: () => void;
  oncancel?: (event: object) => void;
  onchange?: () => void;
  onsubmit?: (event: object) => Promise<void>;
  constructor(public name: string) {}
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  removeAttribute(key: string) { delete this.attrs[key]; }
  append(...kids: (Element | string)[]) { this.children.push(...kids); }
  replaceChildren(...kids: (Element | string)[]) { this.children = kids; }
  all(): Element[] { return [this, ...this.children.flatMap(kid => typeof kid === "string" ? [] : kid.all())]; }
  get textContent(): string { return this.children.map(kid => typeof kid === "string" ? kid : kid.textContent).join(""); }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  focus() {}
  remove() {}
  showModal() {}
  close(value = "") { this.returnValue = value; this.onclose?.(); }
}
async function load(file: string, app: Element) {
  const build = await Bun.build({ entrypoints: [import.meta.dir + "/" + file], target: "browser", format: "cjs" });
  const module = { exports: {} as any };
  runInNewContext(await build.outputs[0].text(), {
    module, exports: module.exports, navigator: { language: "zh" }, clearTimeout, setTimeout: () => 1, setInterval: () => 1,
    localStorage: { getItem: () => null, setItem() {} },
    document: { body: app, createElement: (name: string) => new Element(name), createElementNS: () => new Element("svg"), getElementById: () => app },
  });
  return module.exports;
}
async function setup() {
  const app = new Element("main");
  const { boardPanel } = await load("../../../backend-ts/src/core/web/board.ts", app);
  const { desktopIssues } = await load("issueTools.ts", app);
  const projects = ["帮助中心", "商城"].map((name, id) => ({ name, id: id + 1, places: [{ machine: "本机" }] }));
  const issues = [3, 4].map(id => ({ id, ref: "Issue #" + id, title: "任务 " + id, project: "商城", projectId: 2, status: "triage", by: "主人", after: [], at: 1000 }));
  const moved: number[][] = [], asked: string[] = [];
  let instance = "one";
  const board = boardPanel({
    ...desktopIssues(), projects: () => ({ projects, machines: [], agents: [] }), instance: () => instance,
    create: async () => 12, picked() {}, move: async (ids: number[]) => { moved.push(ids); return true; },
    detail: async () => undefined, askIssue: (one: BoardIssue) => asked.push(one.title),
  });
  const root: Element = board.root;
  const dialog = () => app.children.at(-1) as Element;
  const button = (node: Element, label: string) => node.all().find(e => e.name === "button" && (e.textContent === label || e.attrs["aria-label"] === label))!;
  const show = (key = "one", item = "") => { instance = key; board.show({ issues }, item, 2); };
  show();
  return { board, root, show, button, dialog, moved, asked, issues };
}

test("看板和侧栏新建都选中当前项目，完整任务能直接问玄武", async () => {
  const { root, board, dialog, button, show, asked } = await setup();
  button(root, "新建任务").onclick!();
  expect(dialog().all().find(e => e.attrs.role === "combobox")?.textContent).toContain("商城");
  button(dialog(), "关闭").onclick!();
  board.newTask();
  expect(dialog().all().find(e => e.attrs.role === "combobox")?.textContent).toContain("商城");
  button(dialog(), "关闭").onclick!();
  show("one", "3");
  button(root, "问玄武").onclick!();
  expect(asked).toEqual(["任务 3"]);
});

test("创建窗口关闭或 Esc 保留草稿，切项目不串内容，明确丢弃、成功和更换中枢均清空", async () => {
  const { board, dialog, button, show } = await setup();
  const open = (project?: string) => {
    board.newTask(project);
    return dialog().all().find(e => e.name === "textarea")!;
  };
  open().value = "改结算";
  button(dialog(), "关闭").onclick!();
  expect(open("帮助中心").value).toBe("");
  button(dialog(), "关闭").onclick!();
  expect(open().value).toBe("改结算");
  dialog().oncancel?.({ preventDefault() {} });
  dialog().close();
  expect(open().value).toBe("改结算");
  button(dialog(), "放弃草稿").onclick!();
  expect(open().value).toBe("");
  dialog().all().find(e => e.name === "textarea")!.value = "已提交";
  button(dialog(), "关闭").onclick!();
  expect(open().value).toBe("已提交");
  await dialog().all().find(e => e.name === "form")!.onsubmit!({ preventDefault() {} });
  expect(open().value).toBe("");
  dialog().all().find(e => e.name === "textarea")!.value = "旧内容";
  button(dialog(), "关闭").onclick!();
  show("two");
  expect(open().value).toBe("");
});

test("多选取消必须明确确认，退回不下发，确认只发一次且保留任务编号", async () => {
  const { root, dialog, button, moved } = await setup();
  const all = root.all().find(e => e.attrs["aria-label"] === "全选待定")!;
  all.checked = true;
  all.onchange!();
  const wait = button(root, "取消任务").onclick!();
  expect(moved).toEqual([]);
  expect(dialog().textContent).toContain("任务 3");
  expect(dialog().textContent).toContain("任务 4");
  button(dialog(), "返回").onclick!();
  await wait;
  expect(moved).toEqual([]);
  const confirm = button(root, "取消任务").onclick!();
  button(dialog(), "确认取消").onclick!();
  await confirm;
  expect(moved).toEqual([[3, 4]]);
});

test("确认框打开时有一项离开待定，不会取消剩下的一项；直接排队不需要取消确认", async () => {
  const { board, root, dialog, button, moved, issues } = await setup();
  const all = root.all().find(e => e.attrs["aria-label"] === "全选待定")!;
  all.checked = true;
  all.onchange!();
  const confirm = button(root, "取消任务").onclick!();
  board.show({ issues: [issues[1]] }, "");
  button(dialog(), "确认取消").onclick!();
  await confirm;
  expect(moved).toEqual([]);
  await button(root, "排队").onclick!();
  expect(moved).toEqual([[4]]);
});

test("关闭时保留用户改选的项目、标题和排队选项，不用筛选条件覆盖原来的选择", async () => {
  const { board, dialog, button } = await setup();
  board.newTask();
  dialog().all().find(e => e.attrs.role === "option")!.onclick!();
  dialog().all().find(e => e.attrs.maxlength === "200")!.value = "已经写好的标题";
  dialog().all().find(e => e.attrs.type === "checkbox")!.checked = true;
  button(dialog(), "关闭").onclick!();
  board.newTask();
  expect(dialog().all().find(e => e.attrs.role === "combobox")!.textContent).toContain("帮助中心");
  expect(dialog().all().find(e => e.attrs.maxlength === "200")!.value).toEqual("已经写好的标题");
  expect(dialog().all().find(e => e.attrs.type === "checkbox")!.checked).toBe(true);
});
