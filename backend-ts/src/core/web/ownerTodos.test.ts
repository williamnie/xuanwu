import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

// 在独立文档中操作真实待办组件，所有读写只到本测试的假服务。
class Element {
  children: Element[] = [];
  className = "";
  textContent = "";
  value = "";
  hidden = false;
  disabled = false;
  open = false;
  attrs: Record<string, string> = {};
  onclick?: () => unknown;
  oninput?: () => void;
  onchange?: () => void;
  constructor(public name: string) {}
  setAttribute(key: string, value: string) {
    this.attrs[key] = value;
    if (key === "hidden") this.hidden = true;
    if (key === "value") this.value = value;
  }
  append(...kids: (Element | string)[]) {
    for (const kid of kids) {
      if (typeof kid === "string") this.textContent += kid;
      else this.children.push(kid);
    }
  }
  replaceChildren(...kids: Element[]) { this.children = []; this.append(...kids); }
  focus() {}
  reportValidity() { return !!this.value; }
  all(): Element[] { return this.hidden ? [] : [this, ...this.children.flatMap(kid => kid.all())]; }
  fill(text: string) { this.value = text; this.oninput?.(); this.onchange?.(); }
}

async function fixture(onSubmit?: () => Promise<void>) {
  const mod = { exports: {} as { ownerTodosPanel(): { root: Element; show(version: string): void } } };
  const build = await Bun.build({ entrypoints: [import.meta.dir + "/ownerTodos.ts"], target: "browser", format: "cjs" });
  const row = { subjectKey: "todo:8", id: 8, version: "v1", title: "核对价格", day: null, remindAt: null, repeat: null };
  const writes: { requestId: string; patch: object }[] = [];
  const storage = { getItem: () => null, setItem() {} };
  let fail = false;
  runInNewContext(await build.outputs[0].text(), {
    module: mod, exports: mod.exports, navigator: { language: "zh" }, localStorage: storage, sessionStorage: storage,
    crypto, TextEncoder, AbortSignal,
    document: { createElement: (name: string) => new Element(name), createElementNS: () => new Element("svg") },
    fetch: async (url: string, init: RequestInit) => {
      if (init.body) {
        writes.push(JSON.parse(String(init.body)));
        await onSubmit?.();
        return fail ? Response.json({ error: "未保存成功" }, { status: 409 }) : Response.json({});
      }
      if (url.includes("wallTime")) return Response.json({ at: 1798779600000 });
      return Response.json({ today: "2026-12-31", zone: "Asia/Shanghai", todos: url.endsWith("undated") ? [row] : [] });
    },
  });
  const panel = mod.exports.ownerTodosPanel();
  panel.show("first");
  await Bun.sleep(0);
  const button = (text: string) => panel.root.all().find(e => e.name === "button" && e.textContent === text)!;
  const toggle = panel.root.all().find(e => e.className === "ds-icon-btn")!;
  const fields = () => panel.root.all().filter(e => e.name === "input" || e.name === "select");
  const visit = async (label: string) => { await button(label).onclick!(); };
  return { root: panel.root, row, writes, fields, visit, toggle, fail: (value: boolean) => { fail = value; } };
}

test("编辑一半切换待办分组，回到原版本保留标题、日期、提醒和重复设置，保存时才提交", async () => {
  const ui = await fixture();
  await ui.visit("没定日子");
  const values = ["核对价格和优惠券", "2027-01-01", "2027-01-01T13:00", "weekly"];
  ui.fields().forEach((e, i) => e.fill(values[i]));
  await ui.visit("今天要做");
  await ui.visit("没定日子");
  expect(ui.fields().map(e => e.value)).toEqual(values);
  expect(ui.root.all().find(e => e.name === "details")!.open).toBe(true);
  expect(ui.writes).toEqual([]);
  await ui.visit("保存");
  expect(ui.writes).toMatchObject([{ subjectKey: "todo:8", version: "v1", patch: {
    op: "edit", title: values[0], day: values[1], remindAt: 1798779600000, repeat: "weekly",
  } }]);
});

test("待办版本发生变化时展示最新内容，旧草稿只供核对", async () => {
  const ui = await fixture();
  await ui.visit("没定日子");
  ui.fields()[0].fill("还没提交的标题");
  await ui.visit("往后几天");
  Object.assign(ui.row, { version: "v2", title: "另一台设备已改过" });
  await ui.visit("没定日子");
  expect(ui.fields()[0].value).toBe(ui.row.title);
  expect(ui.root.all().some(e => e.textContent.includes("还没提交的标题"))).toBe(true);
  expect(ui.writes).toEqual([]);
});

test("保存的回执晚到，不会清掉提交后继续输入的内容", async () => {
  let release!: () => void, sent!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const posted = new Promise<void>(resolve => { sent = resolve; });
  const ui = await fixture(() => { sent(); return pending; });
  await ui.visit("没定日子");
  ui.fields()[0].fill("先保存的标题");
  const saving = ui.visit("保存");
  await posted;
  ui.fields()[0].fill("又补充了范围");
  Object.assign(ui.row, { version: "v2", title: "先保存的标题" });
  release();
  await saving;
  expect(ui.fields()[0].value).toBe("先保存的标题");
  expect(ui.root.all().some(e => e.textContent.includes("又补充了范围"))).toBe(true);
});

test("新建沿用当前分组，明天按中枢日期跨年，没定日子写入 null，今天仍能直接记下", async () => {
  const ui = await fixture();
  await ui.visit("往后几天");
  await ui.toggle.onclick!();
  const [title, day] = ui.fields();
  expect(day?.value).toBe("2027-01-01");
  title.fill("看账单");
  day.fill("2027-01-06");
  await ui.visit("记下");
  for (const name of ["没定日子", "今天要做"]) {
    await ui.visit(name);
    await ui.toggle.onclick!();
    ui.fields()[0].fill("看账单");
    await ui.visit("记下");
  }
  expect(ui.writes.map(r => r.patch)).toEqual(["2027-01-06", null, "2026-12-31"].map(day => ({ op: "create", title: "看账单", day })));
});

test("创建失败后重复提交沿用请求编号，改期后不能复用旧编号", async () => {
  const ui = await fixture();
  await ui.visit("往后几天");
  await ui.toggle.onclick!();
  const [title, day] = ui.fields();
  title.fill("买车票");
  ui.fail(true);
  await ui.visit("记下");
  await ui.visit("记下");
  expect(ui.writes[1].requestId).toBe(ui.writes[0].requestId);
  day.fill("2027-01-08");
  ui.fail(false);
  await ui.visit("记下");
  expect(ui.writes[2].requestId).not.toBe(ui.writes[0].requestId);
});
