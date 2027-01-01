import { afterEach, expect, test } from "bun:test";
import type { Bench } from "./bench.ts";
import { chatDesk } from "./chatDesk.ts";

let b: Bench;
afterEach(() => b?.dispose());
async function desk() { const x = await chatDesk(); b = x.b; return x; }
type Desk = Awaited<ReturnType<typeof desk>>;
const q = { text: "先看哪份？", choices: ["先看合同", "先看图片"] };
const asked = (x: Desk) => x.all("select id from todos where next_kind='ask_owner'").length;

for (const [name, first, second] of [["先有主题后没有", { about: "顺序" }, {}], ["先没有主题后有", {}, { about: "顺序" }], ["都没有", {}, {}]] as const)
  test(`同一条原件的同一个问题，漏写主题也只问一次：${name}`, async () => {
    for (const withSource of [[true, true], [true, false], [false, true], [false, false]]) {
      const x = await desk(), { ids: [e] } = await x.receive(["帮我核对合同和图片"]);
      await x.track(e, "核对");
      const from = (on: boolean) => on ? { sourceId: e } : {};
      expect(await x.use("ask_owner", { ...q, ...first, ...from(withSource[0]) })).not.toContain("没做");
      expect(await x.use("tell_owner", { ...q, text: "先看哪份", choices: [...q.choices].reverse(), reply: "choose", ...second, ...from(withSource[1]) })).toContain("已经问过");
      expect([withSource, asked(x), x.told().length]).toEqual([withSource, 1, 1]);
      b.dispose();
    }
    b = undefined as never;
  });

test("主题不同、问法不同、选项不同或原件不同，都是各自的问题", async () => {
  const x = await desk(), { ids: [a, z] } = await x.receive(["帮我核对合同", "请检查图片"]);
  await x.track(a, "核对合同"); await x.track(z, "检查图片");
  for (const one of [{ ...q, about: "甲", sourceId: a }, { ...q, about: "乙", sourceId: a }, { ...q, text: "现在看哪份？", about: "甲", sourceId: a },
    { ...q, choices: ["都看", "都不看"], about: "甲", sourceId: a }, { ...q, about: "甲", sourceId: z }]) expect(await x.use("ask_owner", one)).not.toMatch(/没做|已经问过/);
  expect(asked(x)).toBe(5);
  expect(x.told()).toHaveLength(5);
});

test("一模一样的告知在同一轮或重投时只说一遍，内容有变化的照说", async () => {
  const x = await desk(), { ids: [e], mail } = await x.receive(["会议改到三点"]);
  const tell = (text: string, more = {}) => x.use("tell_owner", { reply: "just_fyi", text, ...more });
  await tell("会议改到三点了");
  expect(await tell("会议改到三点了。")).toContain("说过");
  expect(await tell("会议改到三点了", { sourceId: e })).toContain("说过");
  expect(await tell("会议改到三点了", { reply: "only_owner_knows" })).toContain("说过");
  expect(x.told()).toHaveLength(1);
  await tell("会议改到四点了");
  expect(x.told()).toHaveLength(2);
  // 同一封信断线重来，模型换了一轮。
  const again = await b.turn("other", "x", { name: "甲" });
  again.mails = [mail];
  expect(await tell("会议改到四点了")).toContain("说过");
  expect(x.told()).toHaveLength(2);
  // 另一条消息碰巧同样的话，是新的事。
  await x.receive(["会议又改回四点"]);
  await tell("会议改到四点了");
  expect(x.told()).toHaveLength(3);
});

test("先留到汇报再说的，情况急了可以现在说；不同原件的同一句各说各的", async () => {
  const x = await desk(), { ids: [a, z] } = await x.receive(["合同好了", "图片好了"]);
  await x.use("tell_owner", { reply: "just_fyi", text: "好了", when: "next_report", sourceId: a });
  await x.use("tell_owner", { reply: "just_fyi", text: "好了", sourceId: a });
  await x.use("tell_owner", { reply: "just_fyi", text: "好了", sourceId: z });
  expect(x.told()).toHaveLength(3);
});
