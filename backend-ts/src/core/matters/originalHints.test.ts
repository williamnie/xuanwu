import { afterEach, expect, test } from "bun:test";
import type { Bench } from "../exam/bench.ts";
import { chatDesk } from "../exam/chatDesk.ts";
import { viewText } from "../view.ts";
import type { Turn } from "../turn.ts";

let b: Bench;
afterEach(() => b?.dispose());
const desk = async () => { const x = await chatDesk(); b = x.b; return x; };
const line = (core: Bench["core"], turn: Turn, head: string) => viewText(core, turn).split("\n").filter(one => one.startsWith(head)).join("\n");
const START = "原件能不能直接用";
/** 提示里这条原件归在哪一类。 */
function kind(text: string, id: number) {
  const group = text.split(/[：；。]/).find(part => new RegExp(`(?:^|、)E${id}(?!\\d)`).test(part)) ?? "";
  return /已登记/.test(group) ? "registered" : /可直接/.test(group) ? "auto" : /同批的另一件/.test(group) ? "batch" : /补充还是另一件/.test(group) ? "related" : /update_matter/.test(group) ? "explicit" : "none";
}

const cases: [string, string[], string[]][] = [
  ["直接提的新请求", ["帮我核对合同"], ["auto"]], ["只问情况", ["请问合同定在哪天？"], ["auto"]], ["一封信两件事", ["帮我核对合同", "请检查图片"], ["auto", "batch"]],
  ["看不出是不是请求", ["页面检查清单里问题比较多，有空先修一下"], ["explicit"]], ["知会", ["合同是上周那份"], ["explicit"]], ["叫停", ["先别发了"], ["explicit"]], ["请求夹着闲话", ["帮我核对合同", "谢谢"], ["auto", "explicit"]],
];
for (const [name, texts, want] of cases)
  test("提示说能直接用的真能用，说要先说清的真会被拦：" + name, async () => {
    for (const tool of ["save_todo", "ask_owner"] as const) {
      const x = await desk(), { ids, turn } = await x.receive(texts), text = line(x.core, turn, START);
      expect(ids.map(id => kind(text, id))).toEqual(want as never);
      for (const [i, id] of ids.entries()) {
        const before = x.snapshot();
        const said = tool === "save_todo" ? await x.save("办" + i, { sourceId: id }) : await x.use("ask_owner", { text: "怎么办" + i + "？", about: "办法" + i, choices: ["甲", "乙"], sourceId: id });
        if (want[i] === "auto") { expect(said).not.toContain("没做"); expect(kind(line(x.core, turn, START), id)).toBe("registered"); }
        else { expect(said).toContain("没做"); expect(x.snapshot()).toEqual(before); }
      }
      b.dispose();
    }
    b = undefined as never;
  });

test("同会话有在办的事，先分清补充还是另一件；引用、旁人的话、主人自己的话都不能直接用", async () => {
  const x = await desk(), { ids: [a] } = await x.receive(["帮我核对合同"]);
  await x.track(a, "核对合同"); await x.save("核对合同", { sourceId: a });
  const more = await x.receive(["帮我看看海报"]);
  expect(kind(line(x.core, more.turn, START), more.ids[0])).toBe("related");
  expect(await x.save("看海报", { sourceId: more.ids[0] })).toContain("没做");
  const mine = await x.receive(["我晚点看"], { origin: "owner" });
  expect(kind(line(x.core, mine.turn, START), mine.ids[0])).toBe("explicit");
  expect(await x.save("晚点看", { sourceId: mine.ids[0] })).toContain("没做");
  x.audience.set("*", "group");
  const aside = await x.receive(["帮我看看海报"]);
  expect(kind(line(x.core, aside.turn, START), aside.ids[0])).toBe("explicit");
  x.db.run("update source_events set unavailable='deleted' where id=?", aside.ids[0]);
  expect(line(x.core, aside.turn, START)).toBe("");
});

test("看提示不登记、不改任何东西；原件再多也只占一行", async () => {
  const x = await desk(), { turn } = await x.receive(Array.from({ length: 16 }, (_, i) => "帮我核对第" + i + "份"));
  const before = x.snapshot();
  const text = line(x.core, turn, START);
  expect(x.snapshot()).toEqual(before);
  expect(turn.trackedSources).toBeUndefined();
  expect(text).not.toContain("\n");
  expect(text.length).toBeLessThan(260);
});

test("不是主人的回合写明不能停、不能结单，写了的真会被拦；主人的回合不写", async () => {
  const x = await desk(), { ids: [a] } = await x.receive(["帮我核对合同"]);
  await x.track(a, "核对合同"); await x.save("核对合同", { sourceId: a });
  const row = x.db.get("select lower(hex(matter_id)) mid,id from matter_obligations")!;
  for (const open of [() => x.receive(["合同是上周那份"]), () => x.receive(["我看过了"], { origin: "owner" })]) {
    const { turn } = await open();
    const text = line(x.core, turn, "这一轮只有主人");
    expect(text.length).toBeLessThan(230);
    for (const word of ["stop", "resume", "resolve", "withdraw", "pause", "adopt", "guide_job"]) expect(text).toContain(word);
    const sourceId = Number(/E(\d+)/.exec(line(x.core, turn, START))![1]);
    expect(await x.use("stop", { ids: ["T1"] })).toContain("只有主人");
    expect(await x.use("resume", { id: "T1" })).toContain("只有主人");
    for (const operation of ["resolve", "withdraw", "pause", "resume", "adopt"])
      expect([operation, await x.use("update_matter", { operation, sourceId, matterId: "matter:v1:" + row.mid, rev: 1, goal: "核对合同", reason: "试" })]).toEqual([operation, expect.stringContaining("只有主人")]);
  }
  expect(line(x.core, x.core.loop.current!, "这一轮只有主人")).toContain("改已有的 T");
  expect(await x.use("save_todo", { id: "T1", state: "done" })).toContain("没做");
  expect(line(x.core, await b.turn("owner", "核对得怎样了"), "这一轮只有主人")).toBe("");
});

test("记了主人的回应，回执说清问题收没收，不用再去结单", async () => {
  for (const [said, want] of [["行，等我找个耳机", "已收起"], ["收到", "还在等主人回答"]] as const) {
    const x = await desk(), { ids: [a] } = await x.receive(["你还在修问题，还是先语音聊一下？"]);
    await x.track(a, "确认沟通方式");
    expect(await x.use("ask_owner", { text: "甲问你是接着修，还是先语音聊一下？", about: "沟通方式", choices: ["先语音聊", "先修问题"], sourceId: a })).not.toContain("没做");
    const row = x.db.get("select lower(hex(matter_id)) mid,id from matter_obligations")!;
    const { ids: [own] } = await x.receive([said], { origin: "owner" });
    const text = await x.use("update_matter", { operation: "respond", sourceId: own, matterId: "matter:v1:" + row.mid, rev: 1, obligationId: row.id, reason: "主人回了" });
    expect(text).toContain("T1"); expect(text).toContain(want);
    expect(text).toMatch(/不用再|不要再/);
    b.dispose();
  }
  b = undefined as never;
});

test("同批的另一件照提示先单独登记，就能接着建待办", async () => {
  const x = await desk(), { ids: [a, z] } = await x.receive(["帮我核对合同", "请检查图片"]);
  expect(await x.save("核对合同", { sourceId: a })).not.toContain("没做");
  expect(await x.track(z, "检查图片")).not.toContain("没做");
  expect(await x.save("检查图片", { sourceId: z })).toContain("T2");
});
