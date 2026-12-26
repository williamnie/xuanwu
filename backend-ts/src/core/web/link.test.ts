import { expect, test } from "bun:test";
import { keepLinked, type Wire } from "./link.ts";

/** 考题：浏览器对玄武最多开 6 条连接。后台的标签页不能一直占着，不然开多了，正文出不来，按钮点了没反应。 */
function stage() {
  const wires: Array<Wire & { open: boolean }> = [], log: string[] = [], later: Array<() => void> = [];
  const page = { seen: true, command: undefined as string | undefined, hold: undefined as Promise<void> | undefined };
  const link = keepLinked({
    seen: () => page.seen, later: work => { later.push(work); },
    ask: async () => { await page.hold; return page.command; },
    open: () => { const wire = { open: true, onmessage: null, onerror: null, over() { return !this.open; }, close() { this.open = false; } } as Wire & { open: boolean }; wires.push(wire); return wire; },
    got: text => log.push(text), lost: () => log.push("断了"), stranger: command => log.push(`不认得：${command}`),
  });
  return { wires, log, later, page, link, on: () => wires.filter(wire => wire.open).length };
}

test("切到后台就把连接让出来，切回来再连上，不当成断开", async () => {
  const s = stage();
  await s.link();
  s.wires[0].onmessage!({ data: "一" });
  s.page.seen = false; await s.link();
  expect(s.on()).toBe(0);
  s.page.seen = true; await s.link();
  s.wires[1].onmessage!({ data: "二" });
  expect([s.on(), s.log]).toEqual([1, ["一", "二"]]);
});

test("在后台打开的不连，看到它才连；连着时再叫也只有一条", async () => {
  const s = stage();
  s.page.seen = false; await s.link();
  expect(s.wires.length).toBe(0);
  s.page.seen = true; await Promise.all([s.link(), s.link()]); await s.link();
  expect(s.wires.length).toBe(1);
});

test("问到一半切走了，回话到了也不连", async () => {
  const s = stage();
  let go = () => {};
  s.page.hold = new Promise(yes => { go = yes; });
  const asked = s.link();
  s.page.seen = false; await s.link(); go(); await asked;
  expect(s.wires.length).toBe(0);
});

test("真断了要说，过一会儿再连；在后台时不重连；不认得这个浏览器就去填码", async () => {
  const s = stage();
  await s.link();
  s.wires[0].close(); s.wires[0].onerror!();
  expect(s.log).toEqual(["断了"]);
  s.page.seen = false; s.later.shift()!(); await Bun.sleep(0);
  expect(s.wires.length).toBe(1);
  s.page.seen = true; s.page.command = "拿码的命令"; await s.link();
  expect([s.on(), s.log.at(-1)]).toEqual([0, "不认得：拿码的命令"]);
  // 去终端拿码再切回来，填码的那一栏不能重画。
  s.page.seen = false; await s.link(); s.page.seen = true; await s.link();
  expect(s.log.filter(line => line.startsWith("不认得")).length).toBe(1);
});
