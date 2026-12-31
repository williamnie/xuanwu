import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

// 直接跑网页和工作台共用的 transcript，详情请求只进这个假页面。
class Element {
  children: Array<Element | string> = [];
  className = "";
  attrs: Record<string, string> = {};
  hidden = false;
  open = false;
  isConnected = true;
  onclick?: () => unknown;
  ontoggle?: () => unknown;
  constructor(public name: string) {}
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  append(...kids: Array<Element | string>) { this.children.push(...kids); }
  replaceChildren(...kids: Array<Element | string>) { this.children = kids; }
  set textContent(text: string) { this.children = [text]; }
  get textContent(): string { return this.children.map(k => typeof k === "string" ? k : k.textContent).join(""); }
  find(name: string): Element[] {
    return this.children.flatMap(k => typeof k === "string" ? [] : [...(k.name === name ? [k] : []), ...k.find(name)]);
  }
  async toggle() { this.open = !this.open; await this.ontoggle?.(); await Bun.sleep(0); }
}

async function page() {
  const mod = { exports: {} as { transcript(): { draw(lines: object[]): Element[] } } };
  const result = await Bun.build({ entrypoints: [import.meta.dir + "/talk.ts"], format: "cjs", target: "browser" });
  const requests: string[] = [], storage = { getItem: () => null, setItem() {} };
  const tools = [
    { id: 4, name: "move_issue", status: "failed", durationMs: 18, at: 4000 },
    { id: 5, name: "check_issue_reports", status: "pending", durationMs: 0, at: 5000 },
    { id: 6, name: "move_issue", status: "unknown", legacy: true, at: 6000 },
  ];
  runInNewContext(await result.outputs[0].text(), {
    module: mod, exports: mod.exports, navigator: { language: "zh" }, localStorage: storage, sessionStorage: storage,
    URL, URLSearchParams, AbortSignal, TextEncoder, document: {
      createElement: (name: string) => new Element(name), createElementNS: (_ns: string, name: string) => new Element(name),
    },
    fetch: async (url: string) => {
      requests.push(url);
      const params = new URL(url, "https://test.invalid").searchParams;
      const call = tools.find(x => String(x.id) === params.get("call"));
      if (!call || params.get("line") !== "285") return new Response(null, { status: 404 });
      if (call.id === 5 && requests.length === 1) return new Response(null, { status: 503 });
      return Response.json({ ...call, args: { issues: [40, 41, 43] },
        result: call.legacy ? undefined : call.id === 4 ? "不能挪到完成 <img src=x>" : call.status === "success" ? "查询完毕" : "等待确认" });
    },
  });
  const view = mod.exports.transcript();
  const draw = () => view.draw([{ id: 285, at: 7000, how: "reply", from: "网页", attention: true,
    text: "还没有改成完成。", files: [], did: ["错误的旧操作摘要"], tools }])[0];
  return { draw, tools, requests };
}

test("工具摘要与单次详情默认折叠，按实际顺序和编号查询，重画保留展开，不误用旧摘要", async () => {
  const { draw, requests } = await page();
  const box = draw();
  expect(box.textContent).not.toContain("错误的旧操作摘要");
  const [log] = box.find("details");
  expect(log.open).toBe(false);
  const summary = log.find("summary")[0].textContent;
  for (const text of ["工具调用", "3", "失败", "待确认"]) expect(summary).toContain(text);
  await log.toggle();
  const rows = log.find("details");
  expect(rows).toHaveLength(3);
  expect(rows.every(row => !row.open)).toBe(true);
  expect(rows[1].textContent).toContain("check_issue_reports");
  expect(rows[0].textContent).toMatch(/18\s*(ms|毫秒)/);
  expect(rows[1].textContent).toMatch(/0\s*(ms|毫秒)/);
  expect(requests).toHaveLength(0);
  await rows[0].toggle();
  expect(requests).toHaveLength(1);
  expect(rows[0].find("pre").map(node => node.textContent)).toEqual([JSON.stringify({ issues: [40, 41, 43] }, null, 2), "不能挪到完成 <img src=x>"]);
  expect(rows[0].find("img")).toHaveLength(0);
  const fresh = draw().find("details");
  expect(fresh.map(row => row.open)).toEqual([true, true, false, false]);
  await Bun.sleep(0);
  expect(fresh[1].textContent).toContain("不能挪到完成");
  expect(requests).toHaveLength(1);
  await fresh[3].toggle();
  expect(fresh[3].textContent).toContain("未记录");
  expect(fresh[3].textContent).not.toContain("不能挪到完成");
  expect(requests).toHaveLength(2);
});

test("读取失败能重试，待确认变为成功后不会再展示旧的返回结果", async () => {
  const { draw, requests, tools } = await page();
  const [log] = draw().find("details");
  await log.toggle();
  const row = log.find("details")[1];
  await row.toggle();
  const retry = row.find("button").find(btn => btn.textContent === "重试");
  expect(retry).toBeTruthy();
  await retry!.onclick!();
  expect(row.textContent).toContain("等待确认");
  tools[1].status = "success";
  const updated = draw().find("details")[2];
  await Bun.sleep(0);
  expect(updated.open).toBe(true);
  expect(updated.find("summary")[0].textContent).toContain("成功");
  expect(updated.textContent).toContain("查询完毕");
  expect(updated.textContent).not.toContain("等待确认");
  expect(requests).toHaveLength(3);
});
