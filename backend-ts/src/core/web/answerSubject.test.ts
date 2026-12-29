import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";

// 实际组件在独立的文档里运行，所有请求收在本地，不接真实待办。
class Element {
  children: Element[] = [];
  attrs: Record<string, string> = {};
  className = "";
  textContent = "";
  value = "";
  isConnected = true;
  hidden = false;
  focused = false;
  onclick?: () => unknown;
  constructor(public name: string) {}
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  append(...kids: (Element | string)[]) {
    for (const kid of kids) if (typeof kid === "string") this.textContent += kid; else this.children.push(kid);
  }
  replaceChildren(...kids: Element[]) { this.children = []; this.append(...kids); }
  all(): Element[] { return [this, ...this.children.flatMap(kid => kid.all())]; }
  focus() { this.focused = true; }
}

async function question() {
  const mod = { exports: {} as { answerSubject(question: object, stop: () => Promise<void>): Element } };
  const result = await Bun.build({ entrypoints: [import.meta.dir + "/answerSubject.ts"], format: "cjs", target: "browser" });
  const saved: object[] = [], storage = { getItem: () => null, setItem() {} };
  const decision = { subjectKey: "todo:7:question", version: "v7", choices: [{ label: "我自己改", id: "q1-1" }] };
  runInNewContext(await result.outputs[0].text(), {
    module: mod, exports: mod.exports, navigator: { language: "zh" }, localStorage: storage, sessionStorage: storage,
    crypto, TextEncoder, AbortSignal, document: { createElement: (name: string) => new Element(name), createElementNS: () => new Element("svg") },
    fetch: async (_url: string, init: RequestInit) => {
      if (init.body) saved.push(JSON.parse(String(init.body)));
      return Response.json({ decision, zone: "Asia/Shanghai", choices: [{ id: "hour", label: "一小时后", until: 3600000 }] });
    },
  });
  const box = mod.exports.answerSubject(decision, async () => { saved.push({ op: "stop" }); });
  const button = (label: string) => box.all().find(node => node.name === "button" && node.textContent === label)!;
  return { box, button, saved };
}

test("快捷回答和三个操作都是可点按钮，切换填写、稍后不会发送或丢草稿", async () => {
  const { box, button, saved } = await question();
  const write = button("填写回答"), later = button("稍后处理");
  for (const item of [button("我自己改"), write, later, button("停止跟进")]) {
    expect(item?.attrs.type).toBe("button");
    expect(item.className).toContain("ds-btn");
  }
  expect(write.attrs["aria-expanded"]).toBe("false");
  await write.onclick!();
  const input = box.all().find(node => node.name === "textarea")!;
  expect(input.focused).toBe(true);
  input.value = "等我补上图片";
  await later.onclick!();
  expect(later.attrs["aria-expanded"]).toBe("true");
  expect(write.attrs["aria-expanded"]).toBe("false");
  await write.onclick!();
  expect(later.attrs["aria-expanded"]).toBe("false");
  expect(saved).toEqual([]);
  await button("发送回答").onclick!();
  expect(saved).toMatchObject([{ op: "answer", subjectKey: "todo:7:question", version: "v7", text: "等我补上图片" }]);
});

test("稍后只在选了时间后生效，快捷回答和停止跟进各走原来的动作", async () => {
  const { button, saved } = await question();
  await button("稍后处理").onclick!();
  await Bun.sleep(0);
  expect(saved).toEqual([]);
  await button("一小时后").onclick!();
  await button("我自己改").onclick!();
  await button("停止跟进").onclick!();
  expect(saved).toMatchObject([{ op: "snooze", until: 3600000 }, { op: "answer", choiceId: "q1-1" }, { op: "stop" }]);
});
