import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep, type Message } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { rig, type Rig } from "../exam/sim.ts";
import { usageFrom } from "../usage.ts";
import { sizeOf } from "./budget.ts";

const H = 80_000;
let open: Rig | undefined;
afterEach(() => { open?.dispose(); open = undefined; });
const zh = (tokens: number) => "核对发布结果".repeat(Math.ceil(tokens / 5));
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
const failed = (errorMessage: string) => say("", { stopReason: "error", errorMessage });
const textOf = (messages: readonly Message[]) => messages.map(m => typeof m.content === "string" ? m.content : m.content.map(p => p.type === "text" ? p.text : "").join("")).join("\n");

/** 每次真正送到服务商那边的都记下来。 */
async function start(...steps: Array<FauxResponseStep>) {
  const sent: Array<{ size: number; text: string }> = [];
  const wrap = (step: FauxResponseStep): FauxResponseStep => (context, ...rest) => {
    sent.push({ size: sizeOf(context.messages).total, text: textOf(context.messages) });
    return typeof step === "function" ? step(context, ...rest) : step;
  };
  const faux = await fauxBrain(steps.map(wrap));
  // 后台整理在这里一律不成，只看本机重建顶不顶得住。整理本身在 compaction.test.ts。
  const none = await fauxBrain([], "xuanwu-none"), { runtime } = faux.brain, real = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (model, context, options) => usageFrom.getStore()?.source === "context" ? none.brain.runtime.streamSimple(none.brain.model, context, options) : real(model, context, options);
  open = rig("2027-03-08T20:10", { calendar: [], nights: {} }, faux.brain);
  return { ...faux, ...open, sent, more: (...more: FauxResponseStep[]) => faux.add(...more.map(wrap)), sessions: join(open.dir, "sessions") };
}
const transcript = (dir: string) => readdirSync(dir).filter(file => file.endsWith(".jsonl")).sort();

test("R36 R37 一直说长话：每次发出去的都在上限以内，不问模型要摘要，每句各答一次", async () => {
  const n = 12, { sim, sent, left, sessions, core } = await start(...Array.from({ length: n }, (_, i) => say(`答 ${i}`)));
  for (let i = 0; i < n; i++) await sim.owner(`第 ${i} 件 ${zh(9_000)}`);
  expect(sent).toHaveLength(n);
  for (const one of sent) expect(one.size).toBeLessThan(H);
  expect(sim.said().filter(s => s.how === "reply").map(s => s.text)).toEqual(Array.from({ length: n }, (_, i) => `答 ${i}`));
  expect(sim.unfinished()).toBe(0);
  expect(left()).toBe(0);
  expect(sent.at(-1)!.text).toContain("第 11 件");
  expect(sent.at(-1)!.text).toContain("【之前的对话】");
  expect(core().loop.contextStatus()).toMatchObject({ state: "idle", limit: H });
  // 原对话一句没删，也没有 Pi 自己压缩的痕迹。
  const lines = readFileSync(join(sessions, transcript(sessions)[0]), "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(lines.filter(line => line.type === "custom_message" && line.customType === "letter")).toHaveLength(n);
  expect(lines.some(line => line.type === "compaction")).toBe(false);
});

test("R37 扩展抛错也发不出超限的请求，眼前情况照样在", async () => {
  const { sim, sent, core } = await start(...Array.from({ length: 10 }, () => say("好")));
  const events = core().toolLog.events.bind(core().toolLog);
  core().toolLog.events = turn => pi => { void events(turn)(pi); pi.on("context", () => { throw new Error("扩展坏了"); }); };
  for (let i = 0; i < 10; i++) await sim.owner(zh(11_000));
  expect(sent).toHaveLength(10);
  for (const one of sent) { expect(one.size).toBeLessThan(H); expect(one.text.split("【眼前情况】")).toHaveLength(2); }
});

test("R37 拼不出来就一个字都不发，信没看过、没丢，也不拿上一回合的话来顶", async () => {
  const { sim, sent, core } = await start(say("第一句"), say("第二句"));
  await sim.owner("一");
  const mine = core(), describe = mine.memory.gone.bind(mine.memory);
  let broken = false;
  mine.memory.gone = () => { if (broken) throw new Error("库读不出来"); return describe(); };
  broken = true;
  mine.ownerSays("二", "手机");
  await mine.idle();
  expect(sent).toHaveLength(1);
  expect(sim.said().filter(s => s.how === "reply").map(s => s.text)).toEqual(["第一句"]);
  expect(mine.store.get("select read_at, state from inbox order by id desc limit 1")).toEqual({ read_at: null, state: "new" });
  broken = false;
  await sim.advance("2027-03-08T20:20");
  expect(sim.said().at(-1)!.text).toBe("第二句");
});

test("R40 一回合里工具用很多次：每一步都不超限，最后的话只说一次", async () => {
  const steps = 14, { sim, sent, left } = await start(...Array.from({ length: steps }, () => uses(call("look_history", { query: zh(7_000) }))), say("查完了"));
  await sim.owner("都查一遍");
  expect(sent).toHaveLength(steps + 1);
  for (const one of sent) { expect(one.size).toBeLessThan(H); expect(one.text).toContain("都查一遍"); }
  expect(sent.at(-1)!.text).toContain("不要重做");
  expect(sim.said().map(s => s.text)).toEqual(["查完了"]);
  expect(left()).toBe(0);
});

test("R44 服务商说装不下：缩小再试一次，不算模型出错；还不行就停下，信留着，不再自己试", async () => {
  const over = "This model's maximum context length is 80000 tokens (context_length_exceeded)";
  const { sim, sent, core, brain, more } = await start(...Array.from({ length: 6 }, () => say("好")), failed(over), say("缩小后答的"), failed(over), failed(over));
  for (let i = 0; i < 6; i++) await sim.owner(zh(10_000));
  await sim.owner("还在吗");
  expect(sent[7].size).toBeLessThan(sent[6].size * 0.7);
  expect(sim.said().at(-1)!.text).toBe("缩小后答的");
  expect(core().store.all("select 1 from journal where kind='model_error'")).toHaveLength(0);
  await sim.owner("再来");
  expect(sent).toHaveLength(10);
  await sim.advance("2027-03-08T21:30");
  expect(sent).toHaveLength(10);
  expect(sim.said().at(-1)).toMatchObject({ how: "system" });
  expect(core().store.get("select state from inbox order by id desc limit 1")!.state).toBe("oversize");
  // 换了模型就接着办。
  more(say("换了模型答的"));
  core().options.brain = { ...brain, model: { ...brain.model, contextWindow: 400_000 } };
  core().loop.kick();
  await core().idle();
  expect(sim.said().at(-1)!.text).toBe("换了模型答的");
});

test("R37 模型窗口太小：不猜，不发，告诉主人换模型", async () => {
  const { sim, sent, brain } = await start(say("不该走到"));
  brain.model = { ...brain.model, contextWindow: 16_000 };
  await sim.owner("在吗");
  expect(sent).toHaveLength(0);
  expect(sim.said()).toMatchObject([{ how: "system", text: expect.stringContaining("换一个") }]);
});

test("R43 重启接着原来那一代；旁边冒出更新的会话文件也不认", async () => {
  const { sim, sent, sessions } = await start(say("记住了"), say("在"), say("还在"));
  await sim.owner("暗号是青竹");
  const [file] = transcript(sessions);
  const orphan = "2099-01-01T00-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl";
  writeFileSync(join(sessions, orphan), readFileSync(join(sessions, file), "utf8").replaceAll("青竹", "假暗号"));
  await sim.restart();
  await sim.owner("在吗");
  await sim.restart();
  await sim.owner("还在吗");
  for (const one of sent.slice(1)) { expect(one.text).toContain("青竹"); expect(one.text).not.toContain("假暗号"); }
  expect(transcript(sessions)).toEqual([file, orphan]);
  expect(sim.said().map(s => s.text)).toEqual(["记住了", "在", "还在"]);
});

test("R43 会话坏了、指针坏了、整个目录没了：都从库里接上，不重答", async () => {
  const { sim, sent, sessions, more } = await start(say("记住了"));
  await sim.owner("暗号是青竹");
  const damage = [
    () => { for (const file of transcript(sessions)) { const path = join(sessions, file), lines = readFileSync(path, "utf8").split("\n"); lines[2] = "{坏"; writeFileSync(path, lines.join("\n")); } },
    () => writeFileSync(join(sessions, "active.json"), "坏的"),
    () => { for (const file of readdirSync(sessions).filter(file => file.startsWith("gen-"))) rmSync(join(sessions, file)); },
    () => rmSync(sessions, { recursive: true, force: true }),
  ];
  for (const [i, hurt] of damage.entries()) {
    more(say(`第 ${i} 次`));
    hurt();
    await sim.restart();
    await sim.owner(`试 ${i}`);
    expect(sent.at(-1)!.text).toContain("暗号是青竹");
    expect(sent.at(-1)!.text).toContain("【之前的对话】");
  }
  expect(sim.said().map(s => s.text)).toEqual(["记住了", "第 0 次", "第 1 次", "第 2 次", "第 3 次"]);
  expect(sim.unfinished()).toBe(0);
});

test("R43 老版本留下的会话第一次接过来，以后按指针走", async () => {
  const { sim, sent, sessions } = await start(say("记住了"), say("青竹"));
  await sim.owner("暗号是青竹");
  for (const file of readdirSync(sessions).filter(file => file.endsWith(".json"))) rmSync(join(sessions, file));
  const before = transcript(sessions);
  await sim.restart();
  await sim.owner("暗号是什么");
  expect(sent[1].text).toContain("记住了");
  expect(transcript(sessions)).toEqual(before);
  expect(existsSync(join(sessions, "active.json"))).toBe(true);
});

test("R42 动作做了、回执丢了，中间换过代：查得到原来那次，不再做一遍", async () => {
  const { sim, core } = await start(
    ...Array.from({ length: 7 }, () => say("好")),
    uses(call("send_message", { to: "小雨", text: "六点出发" })), say("马上发"),
    uses(call("send_message", { to: "小雨", text: "六点出发" }), call("check_action", { id: "A1" }), call("tell_owner", { text: "发出去了" })), say(""),
  );
  for (let i = 0; i < 7; i++) await sim.owner(zh(10_000));
  sim.loseReceiptOnce("send_message");
  await sim.owner("给小雨发：六点出发");
  expect(sim.effects()).toHaveLength(1);
  expect(core().journal.outcome(1)).toBe("done");
});

test("R46 忘掉的、停掉的，旧前情里不再留着", async () => {
  const { sim, core, sent, more } = await start(...Array.from({ length: 8 }, () => say("好")));
  for (let i = 0; i < 8; i++) await sim.owner(zh(10_000));
  const before = core().loop.contextStatus().generation;
  core().memory.gone = () => ["青竹"];
  more(say("好"));
  await sim.owner("在吗");
  expect(core().loop.contextStatus().generation).toBe(before + 1);
  expect(sent.at(-1)!.size).toBeLessThan(H);
});
