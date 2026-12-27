import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { buildTools } from "../tools.ts";
import { subjectsOf } from "../subjects.ts";
import { feedOf } from "../app/feed.ts";

let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });

test("同一个普通问题只接受一条答复，进度变化不换选项，也不能用它批准动作", async () => {
  const b = lab = await bench();
  const { core } = b;
  const save = async (input: object) => {
    const tool = buildTools(core).find(one => one.name === "save_todo")!;
    return ((await tool.execute("save", input, undefined, undefined, undefined as never)).content[0] as { text: string }).text;
  };
  await b.turn("owner", "帮我盯一下重试位置");
  expect(await save({
    title: "重试位置", want: "选一个负责重试的地方", next: "ask_owner", next_step: "重试放网关还是客户端？",
    choices: ["放在网关", "放在客户端"],
  })).toContain("T1");
  const current = () => subjectsOf(b.core).rows.find(one => one.subjectKey === "todo:1")!.pending[0];
  const question = current();
  expect(question.choices).toEqual([
    { id: expect.any(String), label: "放在网关" }, { id: expect.any(String), label: "放在客户端" },
  ]);
  const card = feedOf(core, 0).items.find(item => item.type === "card" && item.card.intent === "subject_question");
  expect(card).toMatchObject({ card: { risk: "low", choices: question.choices, primary: { label: "回答" } } });
  await b.turn("result", "刚看了超时日志", { followsUp: true });
  expect(await save({ id: "T1", known: "超时都发生在同一个网关" })).toContain("T1");
  expect(current().choices).toEqual(question.choices);
  expect(current().version).toBe(question.version);
  b.core.todos.answer(question.subjectKey, question.version, { choiceId: question.choices![0].id }, "测试手机");
  expect(() => b.core.todos.answer(question.subjectKey, question.version, { text: "放在客户端" }, "测试桌宠")).toThrow("变了");
  await b.reboot();
  const mail = b.core.store.all("select body,who,todo from inbox where key like 'answer/%'");
  expect(mail).toEqual([{ body: "放在网关", who: "owner", todo: 1 }]);
  expect(subjectsOf(b.core).counts.waiting).toBe(0);
  expect(b.world.effects()).toEqual([]);
});
