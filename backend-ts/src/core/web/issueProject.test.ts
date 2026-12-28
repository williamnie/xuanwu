import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import type { ManualIssue } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";

// 只模拟表单用到的节点，在隔离环境里点选，不连接中枢。
class Element {
  children: (Element | string)[] = [];
  attrs: Record<string, string> = {};
  value = "";
  hidden = false;
  required = false;
  onclick?: () => void;
  onkeydown?: (event: object) => void;
  onsubmit?: (event: object) => Promise<void>;
  constructor(public name: string) {}
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  removeAttribute(key: string) { delete this.attrs[key]; }
  append(...kids: (Element | string)[]) { this.children.push(...kids); }
  replaceChildren(...kids: (Element | string)[]) { this.children = kids; }
  all(): Element[] { return [this, ...this.children.flatMap(kid => typeof kid === "string" ? [] : kid.all())]; }
  get textContent(): string { return this.children.map(kid => typeof kid === "string" ? kid : kid.textContent).join(""); }
  focus() {}
  showModal() {}
  scrollIntoView() {}
}

async function open(filter = "") {
  const app = new Element("main");
  const build = await Bun.build({ entrypoints: [import.meta.dir + "/newIssue.ts"], target: "browser", format: "cjs" });
  const module = { exports: {} as typeof import("./newIssue.ts") };
  runInNewContext(await build.outputs[0].text(), {
    module, exports: module.exports, navigator: { language: "zh" },
    localStorage: { getItem: (key: string) => key === "lab-issue-project" ? "网站" : null },
    document: { createElement: (name: string) => new Element(name), createElementNS: () => new Element("svg"), getElementById: () => app },
  });
  const local = { machine: "本机", path: "~/demo", used: 1 }, remote = { machine: "linux", path: "/srv/demo", used: 2 };
  const view: ProjectsView = {
    projects: [
      { name: "本地库", remote: "github.com/me/demo", places: [local] },
      { name: "网站", remote: null, places: [remote] },
      { name: "共享", places: [local, remote], place: remote },
      { name: "待定", places: [local, remote] },
      { name: "已移除", places: [] },
      { name: "已隐藏", places: [local], hidden: true },
    ].map((row, id) => ({
      id, aliases: [], agent: null, model: null, effort: null, speed: null, hidden: false, used: 0,
      about: "", hints: 0, noted: 0, remote: null, place: null, ...row,
    })),
    machines: [local, remote].map(row => ({ name: row.machine, online: true, most: 1 })), agents: [],
  };
  const saved: ManualIssue[] = [];
  module.exports.newIssue(filter, view, async draft => { saved.push(draft); return undefined; }, () => {});
  const nodes = app.all();
  const picker = nodes.find(node => node.attrs.role === "combobox")!;
  expect(picker?.name).toBe("button");
  const rows = nodes.filter(node => node.attrs.role === "option");
  const key = (key: string) => picker.onkeydown!({ key, preventDefault() {}, stopPropagation() {} });
  const submit = () => nodes.find(node => node.name === "form")!.onsubmit!({ preventDefault() {} });
  nodes.find(node => node.name === "textarea")!.value = "修复";
  return { picker, rows, key, submit, saved, path: nodes.find(node => node.name === "input")! };
}

test("新建任务按执行位置区分项目，记住上次选择，不把 Git 地址当成远程电脑", async () => {
  const { picker, rows, saved, submit } = await open();
  expect(picker.textContent).toContain("远程 · linux");
  picker.onclick!();
  expect(rows.map(row => row.textContent)).toEqual([
    "本地库本机", "网站远程 · linux", "共享本机、默认 远程 · linux", "待定本机、远程 · linux", "已移除没有能用的目录", "手动填写目录",
  ]);
  rows[0].onclick!();
  expect(picker.textContent).toContain("本机");
  await submit();
  expect(saved[0].project).toBe("本地库");
  expect(saved[0].machine).toBeUndefined();
});

test("看板预选优先，Esc 撤回，键盘切换项目或手填目录", async () => {
  const { picker, key, path, submit, saved } = await open("本地库");
  expect(picker.textContent).toContain("本地库");
  picker.onclick!();
  key("ArrowDown");
  key("Escape");
  expect(picker.textContent).toContain("本地库");
  expect(picker.attrs["aria-expanded"]).toBe("false");
  picker.onclick!();
  key("ArrowDown");
  key("Enter");
  await submit();
  expect(saved[0].project).toBe("网站");
  picker.onclick!();
  key("End");
  key("Enter");
  expect(path.required).toBe(true);
  path.value = "~/new";
  await submit();
  expect(saved[1].project).toBe("~/new");
});
