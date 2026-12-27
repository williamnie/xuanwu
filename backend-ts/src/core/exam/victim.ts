/**
 * 被随机杀掉的那个进程。照一份固定的来信清单干活，模型是照内容念的假模型：看到同一封信就交同样的动作，
 * 断了重来也照交，绝不自己留心重复。防重只能靠基础代码。时钟比真的快 40 倍，好让倒计时也落在被杀的窗口里。
 * 用法：bun victim.ts <目录> <起点毫秒>
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { Core } from "../core.ts";
import { FakeWorld } from "../packages/fakeWorld.ts";
import { fauxBrain } from "./faux.ts";
import { FEED, QUOTA } from "./feed.ts";

const [dir, origin] = [process.argv[2], Number(process.argv[3])];
const SPEED = 40;
const clock = { now: () => new Date("2027-03-08T09:00").getTime() + (Date.now() - origin) * SPEED };
const world = new FakeWorld({ calendar: [], nights: {} }, clock, join(dir, "world.jsonl"));
world.delay = 3;

const respond = async (context: { messages: readonly any[] }) => {
  await Bun.sleep(2);
  const texts = context.messages.map(m => ({ role: m.role, text: typeof m.content === "string" ? m.content : (m.content ?? []).map((p: any) => p.text ?? "").join("") }));
  const last = texts.findLastIndex(m => m.role === "user" && m.text.startsWith("来信 #"));
  if (texts.slice(last).some(m => m.role === "toolResult")) return say("好");
  const calls = texts[last].text.split("\n").filter((line: string) => line.startsWith("│ ")).flatMap((line: string) => {
    const text = line.slice(2);
    const send = /^给(.+?)发：(.+)$/.exec(text);
    if (send) return [call("send_message", { to: send[1], text: send[2] })];
    const pay = /^付 (\S+) (\d+)$/.exec(text);
    if (pay) return [call("pay", { to: "云服务商", order: pay[1], amount: Number(pay[2]) })];
    const todo = /^记 (\S+)$/.exec(text);
    if (todo) return [call("save_todo", { title: todo[1], want: todo[1], next: "wait_for", next_step: "等" })];
    if (/不知道做成了没有/.test(text)) return [call("check_action", { id: /动作 (A\d+)/.exec(texts[last].text)![1] })];
    return [];
  });
  return calls.length ? say(calls, { stopReason: "toolUse" }) : say("好");
};
const faux = await fauxBrain(Array.from({ length: 5000 }, () => respond));
const core = new Core({ dir, clock, brain: faux.brain, packages: world.packages(), simulated: true, entrance: { show: () => true, presence: () => "" } });

if (!core.store.get("select 1 from grants where kind='standing'")) {
  // 一条长期授权，额度故意比要付的总数少。
  const turn = { id: core.journal.newTurn("授权"), from: "owner", name: "主人", channel: "手机", followsUp: false, mails: [], startedAt: 0, did: [], tools: 0 } as never;
  core.loop.current = turn;
  core.gate.draftGrant({ who: ["李四"], action: "pay", args: { to: "云服务商", order: "*" }, amount_max: 50, amount_total: QUOTA, times: 1000, period: "month", until: "2027-12-31", why: "账单" }, turn);
  core.loop.current = undefined;
}
const standing = core.store.get("select id, state from grants where kind='standing'")!;
if (standing.state === "card") core.gate.approve(standing.id);

// 平台会把没确认收到的消息一直重投，靠编号去重。
const deliver = () => {
  const next = FEED.find(item => !core.store.get("select 1 from inbox where key=?", item.key));
  if (next?.who === "owner") core.ownerSays(next.body, "手机", next.key);
  else if (next) core.deliver({ who: "other", name: "李四", sender: "fake:李四", channel: "工作单聊", body: next.body, key: next.key });
};
setInterval(deliver, 12);
setInterval(() => core.tick(), 4);
setInterval(() => {
  const waiting = core.store.get<{ n: number }>("select count(*) n from grants where kind='once' and state in ('counting','started','unclear')")!.n;
  const arrived = core.store.get<{ n: number }>("select count(*) n from inbox where key like 'm%'")!.n;
  if (arrived === FEED.length && !core.inbox.unfinished() && !waiting && !core.loop.busy) {
    if (!existsSync(join(dir, "finished"))) appendFileSync(join(dir, "finished"), "");
    process.exit(0);
  }
}, 20);
console.log("ready", readFileSync(join(dir, "xuanwu.db")).length);
