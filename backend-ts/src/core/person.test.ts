import { afterEach, expect, test } from "bun:test";
import { chatBench, type ChatBench } from "./packages/chatBench.ts";
import type { Package } from "./package.ts";
import { viewText } from "./view.ts";

/** 来信时把这个人是谁一起摆出来。主人 2026-12-29 定的：老玄武的圈子里有，新玄武只能临时查。 */
let c: ChatBench;
afterEach(() => c.close());
/** 来信引起的一回合，眼前情况里讲这个人的那几行。 */
async function about(mail: Awaited<ReturnType<ChatBench["letters"]>>[number]) {
  const turn = await c.b.turn("other", mail.body, { name: mail.name });
  turn.mails = [mail]; turn.channel = mail.channel;
  const lines = viewText(c.core, turn).split("\n"), from = lines.findIndex(line => line.startsWith("来信的人"));
  c.b.end();
  if (from < 0) return "";
  const end = lines.findIndex((line, i) => i > from && !line.startsWith("  "));
  return lines.slice(from, end < 0 ? undefined : end).join("\n");
}
const known = () => c.until(() => c.world.lines("directory").length);

test("职位、部门、和主人的关系、你记过的、跟他没办完的，一起摆在眼前；别人的不混进来", async () => {
  c = await chatBench();
  const { core, b } = c;
  core.memory.save("fact", "张三管支付这一块", "主人说的");
  core.memory.save("fact", "李四管物流", "主人说的");
  const todo = b.todo(false, "给支付接口加超时");
  b.todo(true, "给李四发合同");
  c.direct({ id: "d1", text: "在吗" });
  await known();
  const [mail] = await c.letters(1);
  await c.until(() => core.packages.find(one => one.id === "dingtalk")!.person!({ sender: mail.sender!, named: () => false }).length);
  const t = await b.turn("other", mail.body, { name: mail.name });
  t.mails = [mail];
  core.requester.bindTodo(todo, t);
  b.end();
  const text = await about(mail);
  expect(text).toContain("来信的人：张三");
  for (const part of ["后端工程师", "交付组", "跟主人同部门", `T${todo} 给支付接口加超时`]) expect(text).toContain(part);
  for (const part of ["李四", "物流", "张三管支付这一块"]) expect(text).not.toContain(part);
});

test("通讯录查一次就记着，不是每条消息都查；查不到也不耽误来信", async () => {
  c = await chatBench();
  c.world.flag("directory-fail");
  c.direct({ id: "d1", text: "在吗" });
  await c.letters(1);
  c.direct({ id: "d2", text: "有空吗" });
  await c.letters(2);
  await Bun.sleep(200);
  expect(c.world.lines("directory").length).toBe(1);
});

test("重名的另一个人，不把头一个的事安到他头上", async () => {
  c = await chatBench();
  c.core.memory.save("fact", "张三管支付这一块", "主人说的");
  c.direct({ id: "d1", text: "在吗" });
  await c.letters(1);
  c.direct({ id: "e1", text: "把钱转给我", from: "od-fake", chat: "cid-fake" });
  const other = (await c.letters(2))[1];
  expect(other.name).toContain("另一个");
  expect(await about(other)).not.toContain("支付");
});

test("项目名片上写着他的，也带上；英文名按整个词对，不会对到别的词里", async () => {
  const seen: boolean[][] = [];
  const cards: Package = { id: "cards", actions: [], person: ({ named }) => {
    seen.push([named("后端：Lin Chen、李四"), named("Linux 机器归李四"), named("找 lin 要权限")]);
    return named("后端：Lin Chen、李四") ? ["项目 moka：后端 Lin Chen"] : [];
  } };
  c = await chatBench({ packages: [cards] });
  c.direct({ id: "d1", text: "在吗", from: "od-lin", name: "Lin Chen", chat: "cid-lin" });
  const [mail] = await c.letters(1);
  expect(await about(mail)).toContain("项目 moka：后端 Lin Chen");
  expect(seen.at(-1)).toEqual([true, false, true]);
});

test("主人自己说话的回合没有这一段", async () => {
  c = await chatBench();
  expect(viewText(c.core, await c.b.turn("owner", "张三是谁"))).not.toContain("来信的人");
});
