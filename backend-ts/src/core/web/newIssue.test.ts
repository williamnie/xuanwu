import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import type { ManualIssue } from "../packages/issues/issues.ts";

// 在独立的页面里跑真实表单和上传逻辑，模拟桌面自定义协议丢失 FormData 文件引用。
class Element {
  children: Element[] = [];
  className = "";
  value = "";
  disabled = false;
  type = "";
  onpaste?: (event: object) => void;
  ondragover?: (event: object) => void;
  onsubmit?: (event: object) => Promise<void>;
  onclick?: () => void;
  constructor(public name: string) {}
  setAttribute(key: string, value: string) { if (key === "type") this.type = value; }
  append(...kids: Element[]) { this.children.push(...kids.filter(kid => kid instanceof Element)); }
  replaceChildren(...kids: Element[]) { this.children = []; this.append(...kids); }
  all(): Element[] { return [this, ...this.children.flatMap(kid => kid.all())]; }
  focus() {}
  showModal() {}
}

async function openForm(protocol = "mygo:") {
  const app = new Element("main");
  const build = await Bun.build({ entrypoints: [import.meta.dir + "/newIssue.ts"], target: "browser", format: "cjs" });
  const module = { exports: {} as typeof import("./newIssue.ts") };
  const requests: Request[] = [];
  const saved: ManualIssue[] = [];
  runInNewContext(await build.outputs[0].text(), {
    module, exports: module.exports, navigator: { language: "zh" }, location: { protocol }, localStorage: { getItem: () => null },
    document: { createElement: (name: string) => new Element(name), createElementNS: () => new Element("svg"), getElementById: () => app },
    File, Blob, URL, FormData, Request, Response, AbortController, crypto, TextEncoder, ArrayBuffer, Uint8Array,
    fetch: async (path: string, init: RequestInit) => {
      const body = protocol === "mygo:" && init.body instanceof FormData ? null : init.body;
      requests.push(new Request("http://localhost" + path, { ...init, body }));
      return body ? Response.json({ kind: "image", id: "screenshot" }) : Response.json({ error: "没有收到文件" }, { status: 400 });
    },
  });
  module.exports.newIssue("~/demo", undefined, async draft => { saved.push(draft); return undefined; }, () => {});
  const dialog = app.children[0];
  const goal = dialog.all().find(one => one.name === "textarea")!;
  goal.value = "按图调整";
  return { dialog, goal, requests, saved };
}

test("新建 Issue 的描述、预览和选图入口在同一个输入框里，普通文字按原样粘贴，拖图可以放下", async () => {
  const { dialog, goal, requests } = await openForm();
  const composer = dialog.all().find(one => one.className.split(" ").includes("ds-composer"))!;
  expect(composer.all()).toContain(goal);
  expect(composer.all().some(one => one.className === "lab-picks")).toBe(true);
  expect(composer.all().some(one => one.type === "file")).toBe(true);
  expect(composer.all().some(one => one.name === "button" && one.type === "button")).toBe(true);
  let prevented = false;
  const preventDefault = () => { prevented = true; };
  dialog.onpaste!({ clipboardData: { files: [], items: [] }, preventDefault });
  expect(prevented).toBe(false);
  expect(requests).toHaveLength(0);
  dialog.ondragover!({ dataTransfer: { types: ["Files"] }, preventDefault });
  expect(prevented).toBe(true);
});

for (const protocol of ["mygo:", "https:"]) test(protocol + " 粘贴截图后原字节能被服务端读取，上传完才允许建单", async () => {
  const { dialog, requests, saved } = await openForm(protocol);
  const submit = dialog.all().find(one => one.type === "submit")!;
  const form = dialog.all().find(one => one.name === "form")!;
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
  const file = new File([bytes], "截图.png", { type: "image/png" });
  let prevented = false;
  dialog.onpaste!({ clipboardData: { files: [], items: [{ getAsFile: () => file }] }, preventDefault() { prevented = true; } });
  expect(prevented).toBe(true);
  expect(submit.disabled).toBe(true);
  await form.onsubmit!({ preventDefault() {} });
  expect(saved).toHaveLength(0);
  for (let i = 0; i < 100 && submit.disabled; i++) await Bun.sleep(1);
  expect(requests).toHaveLength(1);
  const request = requests[0];
  expect(new URL(request.url).pathname).toBe("/api/upload");
  const received = (await request.formData()).get("file") as File;
  expect(received.name).toBe(file.name);
  expect(new Uint8Array(await received.arrayBuffer())).toEqual(bytes);
  expect(submit.disabled).toBe(false);
  await form.onsubmit!({ preventDefault() {} });
  expect(saved).toMatchObject([{ goal: "按图调整", files: ["screenshot"] }]);
  dialog.all().find(one => one.className === "lab-picks")!.all().find(one => one.name === "button")!.onclick!();
  await form.onsubmit!({ preventDefault() {} });
  expect(saved[1].files).toBeUndefined();
});

test("过大的截图不读入内存上传，移除后可以继续建单", async () => {
  const { dialog, requests } = await openForm();
  const file = new File(["x"], "大图.png", { type: "image/png" });
  Object.defineProperty(file, "size", { value: 50 * 1024 * 1024 + 1 });
  dialog.onpaste!({ clipboardData: { files: [file] }, preventDefault() {} });
  const submit = dialog.all().find(one => one.type === "submit")!;
  expect(submit.disabled).toBe(true);
  expect(dialog.all().some(one => one.className === "lab-problem" && one.name === "span")).toBe(true);
  dialog.all().find(one => one.className === "lab-picks")!.all().find(one => one.name === "button")!.onclick!();
  expect(submit.disabled).toBe(false);
  expect(requests).toHaveLength(0);
});
