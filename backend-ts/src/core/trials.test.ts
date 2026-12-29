import { afterEach, expect, test } from "bun:test";
import { chatBench, type ChatBench, ME } from "./packages/chatBench.ts";
import { trials } from "./trials.ts";

/** 玄武写的回话和主人自己发的并排放。主人 2026-12-29 定的：放进日报，攒一阵看它写得像不像。 */
let c: ChatBench;
afterEach(() => c.close());
const all = () => trials({ store: c.core.store, packages: c.core.packages }, 0, Number.MAX_SAFE_INTEGER);
const mine = (id: string, text: string) => c.direct({ id, text, from: ME, name: "小北" });

test("出过卡、主人又自己回了的：对方问的、玄武写的、主人发的对得上，连着发的几句合在一起", async () => {
  c = await chatBench();
  await c.card("十点整，三楼会议室");
  expect(all()).toEqual([]); // 主人还没回
  mine("m1", "十点");
  mine("m2", "三楼");
  await c.heard("三楼");
  expect(all()).toMatchObject([{ who: "张三", asked: "几点开会", draft: "十点整，三楼会议室", real: "十点\n三楼" }]);
});

test("同一句话改过几稿，只比主人回之前的最后一稿", async () => {
  c = await chatBench();
  const mail = await c.card("十点");
  const turn = await c.b.turn("other", "几点开会");
  turn.mails = [mail];
  c.act({ chat: "单聊1", text: "十点半" }, turn);
  c.b.end();
  mine("m1", "十点半吧");
  await c.heard("十点半吧");
  expect(all().map(one => one.draft)).toEqual(["十点半"]);
});

test("点了同意、玄武发出去的不算", async () => {
  c = await chatBench();
  await c.card();
  c.core.gate.approve(1);
  await c.until(() => c.b.state(1) === "done");
  mine("m1", "记得带电脑");
  await c.heard("记得带电脑");
  expect(all()).toEqual([]);
});

test("只给那段时间里主人回的，密钥盖住", async () => {
  c = await chatBench();
  await c.card("密码是 token=abcdef123456 自己登");
  mine("m1", "十点");
  await c.heard("主人自己说：十点");
  const [one] = all();
  expect(one.draft).not.toContain("abcdef123456");
  expect(trials({ store: c.core.store, packages: c.core.packages }, one.at + 1, one.at + 10)).toEqual([]);
});
