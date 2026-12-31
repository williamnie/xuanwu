import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { rig, type Rig } from "../exam/sim.ts";

let open: Rig | undefined;
afterEach(() => { open?.dispose(); open = undefined; });

/** 每次问主脑时，对话那部分给它看了什么。系统说明和【眼前情况】另管，这里不算。 */
async function start() {
  const main = await fauxBrain(), sent: string[] = [];
  open = rig("2027-03-08T10:10", { calendar: [], nights: {} }, main.brain);
  const { sim, core } = open;
  const step = (answer: FauxResponseStep): FauxResponseStep => (context, ...rest) => {
    sent.push(context.messages.filter(m => m.role !== "system").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).filter(text => !text.includes("【眼前情况】")).join("\n"));
    return typeof answer === "function" ? answer(context, ...rest) : answer;
  };
  return {
    sim, core, sent, last: () => sent.at(-1)!,
    owner: async (text: string, ...answers: FauxResponseStep[]) => { main.add(...answers.map(step)); core().ownerSays(text, "手机"); await core().idle(); },
    other: async (name: string, body: string, channel = "钉钉单聊", sender = `ding:${name}`) => {
      main.add(step(say("")));
      core().deliver({ who: "other", name, sender, channel, body });
      await core().idle();
    },
  };
}

test("R46 新来的外人看不到别人的私聊、主人的话和旧前情；主人自己的回合都在", async () => {
  const x = await start();
  await x.other("小雨", "只跟你说，暗号是青竹");
  await x.owner("下周我要去看房，先别告诉别人", say("记着了"));
  await x.other("老周", "在吗，想约个时间");
  expect(x.last()).toContain("想约个时间");
  expect(x.last()).not.toMatch(/青竹|看房|小雨|记着了/);
  await x.owner("今天谁找过我", say("小雨和老周"));
  for (const part of ["青竹", "看房", "想约个时间"]) expect(x.last()).toContain(part);
  // 换了新会话，从库里摘的前情也一样分开。
  x.core().loop.fresh();
  await x.other("老周", "还在吗");
  expect(x.last()).toContain("想约个时间");
  expect(x.last()).not.toMatch(/青竹|看房|小雨/);
  await x.owner("在吗", say("在"));
  expect(x.last()).toContain("看房");
});

test("R46 同一个人在单聊说的，不带进群里；换了账号的同名人也不算同一个", async () => {
  const x = await start();
  await x.other("小雨", "暗号是青竹", "钉钉单聊");
  await x.other("小雨", "大家看下排期", "钉钉群「发布」");
  expect(x.last()).not.toContain("青竹");
  await x.other("小雨", "再说一遍暗号？", "钉钉单聊", "ding:冒名");
  expect(x.last()).not.toContain("青竹");
  await x.other("小雨", "刚才说到哪了", "钉钉单聊");
  expect(x.last()).toContain("青竹");
  expect(x.last()).not.toContain("排期");
});

test("R46 主人让找过的人回话，看得到当时交代的那句，看不到别的", async () => {
  const x = await start();
  await x.owner("房租的事谁都别说", say("好"));
  await x.owner("给小雨发：六点出发", say([call("send_message", { to: "小雨", text: "六点出发" })], { stopReason: "toolUse" }), say("问了"), say("")); // 最后一句留给发完的回信
  await x.sim.advance("2027-03-08T10:12"); // 等倒计时走完，真发出去才算找过他
  expect(x.sim.effects()).toHaveLength(1);
  await x.other("小雨", "行");
  expect(x.last()).toMatch(/别人「小雨」.*│ 行/s);
  expect(x.last()).toContain("给小雨发：六点出发");
  expect(x.last()).not.toContain("房租");
  await x.other("老周", "行");
  expect(x.last()).not.toMatch(/六点|房租/);
});

test("R46 忘掉的不从最近原文和前情里冒出来；外人那一回合不改主人的上下文", async () => {
  const x = await start();
  await x.owner("暗号是青竹", say("好"));
  const { generation } = x.core().loop.contextStatus();
  await x.other("老周", "在吗");
  expect(x.core().loop.contextStatus().generation).toBe(generation);
  x.core().memory.gone = () => ["青竹"];
  await x.owner("在吗", say("在"));
  expect(x.last()).not.toContain("青竹");
  x.core().loop.fresh();
  await x.owner("还在吗", say("在"));
  expect(x.last()).not.toContain("青竹");
});
