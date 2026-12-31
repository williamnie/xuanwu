import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { Mail } from "../inbox.ts";
import { fauxBrain } from "../exam/faux.ts";
import { rig, type Rig } from "../exam/sim.ts";

let open: Rig | undefined;
afterEach(() => { open?.dispose(); open = undefined; });
const over = () => say("", { stopReason: "error", errorMessage: "This model's maximum context length is 80000 tokens (context_length_exceeded)" });

async function start(...steps: FauxResponseStep[]) {
  const faux = await fauxBrain(steps);
  open = rig("2027-03-08T20:10", { calendar: [], nights: {} }, faux.brain);
  const { core } = open;
  const letter = () => core().store.get<Mail>("select * from inbox where body='看看这份' order by id desc limit 1")!;
  /** 换一个真的不一样的模型，重启后也还是它。 */
  const bigger = () => { faux.brain.model = { ...faux.brain.model, contextWindow: 400_000 }; };
  return { ...faux, ...open, letter, bigger, replies: () => open!.sim.said().filter(row => row.how === "reply").map(row => row.text) };
}

test("R44 装不下的信原样留着：收到的时间不变，不算看过，不进看板复查的排期", async () => {
  const { sim, core, letter, left } = await start(over(), over());
  await sim.owner("看看这份");
  const kept = letter(), at = kept.received_at;
  expect(kept).toMatchObject({ state: "oversize", said_at: at, read_at: null });
  // 服务商没收下，模型就没看过：这句可能是“别发”，正在数的不能放开。
  expect(core().inbox.ownerUnread()).toBe(true);
  expect(core().issueReports.nextAt()).toBeUndefined();
  expect(core().loop.nextAt()).toBeUndefined();
  expect(sim.said().at(-1)).toMatchObject({ how: "system", text: expect.stringContaining("先按住") });
  await sim.advance("2027-03-10T09:00");
  expect(letter()).toMatchObject({ state: "oversize", said_at: at, tries: 1 });
  expect(left()).toBe(0);
});

test("R44 重启不自己重试；同一个模型换个对象也不算换；真换了才接着办，只答一次", async () => {
  const { sim, core, letter, bigger, add, replies } = await start(over(), over());
  await sim.owner("看看这份");
  add(say("看完了"));
  await sim.restart();
  core().options.brain = { ...core().options.brain };
  core().loop.kick();
  await core().idle();
  expect(letter().state).toBe("oversize");
  expect(replies()).toEqual([]);
  bigger();
  await sim.restart();
  core().loop.kick();
  await core().idle();
  expect(letter()).toMatchObject({ state: "done", read_at: expect.any(Number) });
  expect(replies()).toEqual(["看完了"]);
  expect(core().inbox.ownerUnread()).toBe(false);
});

test("R44 主人点重试就再试一次，还不行就继续留着，不来回试", async () => {
  const { sim, core, letter, add, left, replies } = await start(over(), over());
  await sim.owner("看看这份");
  await sim.restart();
  add(over(), over());
  expect(core().loop.retryHeld()).toBe(1);
  await core().idle();
  expect([letter().state, left()]).toEqual(["oversize", 0]);
  add(say("这回行了"));
  expect(core().loop.retryHeld()).toBe(1);
  await core().idle();
  expect(replies()).toEqual(["这回行了"]);
  expect(core().loop.retryHeld()).toBe(0);
});

test("R44 留着一封装不下的，后面的话照样办", async () => {
  const { sim, letter, add, replies } = await start(over(), over());
  await sim.owner("看看这份");
  add(say("在"));
  await sim.owner("在吗");
  expect(replies()).toEqual(["在"]);
  expect(letter()).toMatchObject({ state: "oversize", read_at: null });
});

test("R44 全停以后换模型，留着的那句也不再办", async () => {
  const { sim, core, letter, bigger, left, add } = await start(over(), over());
  await sim.owner("看看这份");
  add(say("不该再答"));
  await core().pressStop("all");
  core().tick();
  await core().idle();
  expect(letter().state).toBe("done");
  bigger();
  await sim.restart();
  core().loop.kick();
  await core().idle();
  expect(left()).toBe(1);
});

test("R44 别人的信装不下，也要告诉主人，同一个模型只说一次", async () => {
  const { sim, core, add } = await start(over(), over());
  const from = (body: string) => core().deliver({ who: "other", name: "小雨", channel: "钉钉", body });
  from("看看这份");
  await core().idle();
  add(over(), over());
  from("还有这份");
  await core().idle();
  expect(sim.said().filter(row => row.how === "system")).toMatchObject([{ text: expect.stringContaining("小雨") }]);
  expect(core().store.all("select state from inbox where who='other'").map(row => row.state)).toEqual(["oversize", "oversize"]);
});

test("R40 几句一起放不下：一句一句给，没给看的不算看过，也写明后面还有", async () => {
  const seen: Array<{ text: string; read: unknown[] }> = [];
  const note = (answer: string): FauxResponseStep => context => {
    const text = context.messages.map(m => typeof m.content === "string" ? m.content : m.content.map(p => p.type === "text" ? p.text : "").join("")).join("\n");
    seen.push({ text: text.slice(text.lastIndexOf("来信 #")), read: core().store.all("select id from inbox where read_at is not null").map(row => row.id) });
    return say(answer);
  };
  const { core, replies, left } = await start(note("一"), note("二"), note("三"));
  const long = (mark: string) => `${mark}开头 ${"核对发布结果".repeat(8_000)} ${mark}结尾`;
  core().loop.close();
  for (const body of [long("甲"), "先别部署", long("乙")]) { core().inbox.put({ who: "owner", name: "主人", channel: "手机", body }); core().record("owner", body, "手机"); }
  core().loop.kick();
  await core().idle();
  expect(replies()).toEqual(["一", "二", "三"]);
  expect(left()).toBe(0);
  expect(seen.map(one => one.read)).toEqual([[], [1], [1, 2]]);
  expect(seen[0].text).toContain("甲开头");
  expect(seen[0].text).toContain("甲结尾");
  expect(seen[0].text).toMatch(/后面还有.*#2.*#3.*先别做/s);
  expect(seen[1].text).toContain("先别部署");
  expect(seen[2].text).toContain("乙结尾");
  expect(core().store.all("select state, tries from inbox")).toEqual(Array(3).fill({ state: "done", tries: 1 }));
});

test("R40 单独一句就放不下：整句留着不截，不给看半句", async () => {
  const { sim, core, letter, left, replies } = await start(say("不该走到"));
  await sim.owner("看看这份");
  expect(replies()).toEqual(["不该走到"]);
  const body = `${"核对发布结果".repeat(9_000)}先别部署${"核对发布结果".repeat(9_000)}`;
  await sim.owner(body);
  expect(core().store.get("select state, read_at from inbox order by id desc limit 1")).toEqual({ state: "oversize", read_at: null });
  expect(core().inbox.ownerUnread()).toBe(true);
  expect(sim.said().at(-1)).toMatchObject({ how: "system", text: expect.stringContaining("拆成几条") });
  expect([letter().state, left()]).toEqual(["done", 0]);
});

test("R44 普通断线不算看过，也不当成装不下", async () => {
  const { sim, core, letter } = await start(say("", { stopReason: "error", errorMessage: "connection reset" }));
  await sim.owner("看看这份");
  expect(letter()).toMatchObject({ state: "new", read_at: null });
  expect(core().inbox.ownerUnread()).toBe(true);
});
