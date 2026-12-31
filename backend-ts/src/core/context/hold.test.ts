import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { FakeClock } from "../clock.ts";
import type { Mail } from "../inbox.ts";
import type { Turn } from "../turn.ts";
import { fauxBrain } from "../exam/faux.ts";
import { rig, type Rig } from "../exam/sim.ts";
import { fence } from "./held.ts";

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

const ask = "给小雨发：六点出发";
const send = () => say([call("send_message", { to: "小雨", text: "六点出发" })], { stopReason: "toolUse" });

test("R42 R44 消息已经交上去倒数，接着两次装不下：真的按住，重试、换模型、重启都不自己发", async () => {
  const { sim, core, bigger, add, replies } = await start(send(), over(), over());
  await sim.owner(ask); // 里面走了一分钟，早过了十秒
  const grant = () => core().store.get("select state, held from grants")!;
  expect(sim.effects()).toEqual([]);
  expect(grant()).toEqual({ state: "counting", held: 1 });
  expect(core().store.get("select state, read_at from inbox where id=1")).toEqual({ state: "oversize", read_at: null });
  expect(core().inbox.ownerUnread()).toBe(true);
  const told = sim.said().at(-1)!;
  expect(told.how).toBe("system");
  expect(told.text).toContain("按住");
  expect(told.text).not.toContain("还没看"); // 看过，办到一半
  await sim.restart();
  expect(grant()).toEqual({ state: "counting", held: 1 });
  add(over(), over());
  expect(core().loop.retryHeld()).toBe(1);
  await sim.advance("2027-03-08T20:12");
  expect([grant(), sim.effects()]).toEqual([{ state: "counting", held: 1 }, []]);
  bigger();
  add(say("看完了"));
  core().options.brain = { ...core().options.brain };
  core().loop.kick();
  await core().idle();
  expect(replies()).toEqual(["看完了"]);
  expect(grant()).toEqual({ state: "counting", held: 1 });
  add(say(""));
  await sim.advance("2027-03-08T20:40");
  expect([grant().state, sim.effects()]).toEqual(["late", []]);
});

test("R42 R44 装不下以后按停止：按住的不会放开", async () => {
  for (const ref of ["all", "T1"]) {
    const { sim, core } = await start(send(), over(), over());
    core().store.insert("todos", { title: "别的事", want: "别的事", state: "open", by_owner: 1, by_name: "主人", created_at: 1, updated_at: 1 });
    await sim.owner(ask);
    await core().pressStop(ref);
    await sim.advance("2027-03-08T20:30");
    expect([ref, sim.effects()]).toEqual([ref, []]);
    expect(["void", "late"]).toContain(core().store.get("select state from grants")!.state as string);
    open!.dispose(); open = undefined;
  }
});

test("R42 R44 已经发出去的照实说，不说按住了", async () => {
  const { sim, core } = await start(send(), async () => {
    core().tick();
    (core().clock as FakeClock).set(core().clock.now() + 11_000);
    core().tick();
    await Promise.all(core().gate.inflight);
    return over();
  }, over());
  await sim.owner(ask);
  expect(sim.effects()).toHaveLength(1);
  const { text } = sim.said().filter(row => row.how === "system").at(-1)!;
  expect(text).toContain("六点出发");
  expect(text).toContain("收不回");
});

test("R40 R44 留着没看的那条，后面的回合原文和前情里都没有，只提醒还有一条没看到", async () => {
  const seen: string[] = [];
  const look: FauxResponseStep = context => {
    seen.push(context.messages.filter(m => m.role !== "system").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n"));
    return say("在");
  };
  const { sim, core, add } = await start(over(), over());
  await sim.owner("看看这份");
  add(look, look, look);
  await sim.owner("在吗");
  core().loop.fresh();
  await sim.owner("还在吗");
  core().deliver({ who: "other", name: "小雨", sender: "ding:小雨", channel: "钉钉", body: "你好" });
  await core().idle();
  for (const text of seen) expect(text).not.toContain("看看这份");
  for (const text of seen.slice(0, 2)) expect(text).toMatch(/#1.*装不下.*没看到/);
  expect(seen[2]).not.toContain("装不下"); // 主人还有什么没看，不告诉外人
});

test("R42 别人的信办到一半装不下：只按住这一回合交上去的，别的照旧", async () => {
  const { core } = await start(), { store } = core();
  const add = (turn: number) => store.insert("grants", { kind: "once", action: "send_message", args: "{}", spec: "{}", state: "counting", held: 0, cause: JSON.stringify({ turn }), created_at: 1, updated_at: 1 });
  const mine = add(7), other = add(8), held = () => [mine, other].map(id => core().gate.row(id).held);
  fence(core(), { id: 7, from: "other" } as Turn);
  expect(held()).toEqual([1, 0]);
  fence(core(), { id: 9, from: "owner" } as Turn);
  expect(held()).toEqual([1, 1]);
});

test("R44 取消超长消息：只划掉主人自己装不下的话，别人的、活的结果、排期的和还没看的都不动", async () => {
  const { core } = await start(), { inbox, store } = core();
  const park = (who: Mail["who"], state = "oversize") => { const id = inbox.put({ who, name: who, channel: "手机", body: `${who} ${state}` })!; store.run("update inbox set state=? where id=?", state, id); return id; };
  const mine = [park("owner"), park("owner")];
  for (const who of ["other", "ai", "self", "result", "feed"] as const) park(who);
  park("owner", "scheduled"); park("owner", "new");
  const rest = () => store.all(`select id, state, done_at, read_at from inbox where id not in (${mine.join(",")}) order by id`), before = rest();
  expect(core().loop.discardHeld()).toBe(2);
  expect(store.all(`select state, read_at from inbox where id in (${mine.join(",")})`)).toEqual(Array(2).fill({ state: "done", read_at: null }));
  expect(rest()).toEqual(before);
  expect(inbox.ownerUnread()).toBe(true); // 还有一句没看的，照样拦着
  expect(core().loop.discardHeld()).toBe(0);
});

test("R42 R44 取消超长消息以后，按住的还按着，等多久、重启、换模型都不发；主人再说一声才放行，只发一次", async () => {
  for (const go of [false, true]) {
    const { sim, core, bigger, add, left } = await start(send(), over(), over());
    await sim.owner(ask);
    // 没来得及按住的，也要在划掉的同时按住。
    core().store.run("update grants set held=0");
    expect(core().loop.discardHeld()).toBe(1);
    expect(core().inbox.ownerUnread()).toBe(false);
    const grant = () => core().store.get("select state, held from grants")!;
    expect(grant()).toEqual({ state: "counting", held: 1 });
    bigger();
    await sim.restart();
    await sim.advance("2027-03-08T20:13");
    expect([grant(), sim.effects(), core().loop.retryHeld()]).toEqual([{ state: "counting", held: 1 }, [], 0]);
    if (go) {
      let saw = "";
      add(context => { saw = JSON.stringify(context.messages.filter(m => m.role !== "system")); return say([call("release_action", { id: "A1" })], { stopReason: "toolUse" }); }, say("好"), say(""));
      await sim.owner("那条发吧");
      expect(sim.effects()).toHaveLength(1);
      expect(saw).not.toContain(ask);
      expect(saw).not.toContain("你没看到");
      expect(left()).toBe(0);
    } else {
      add(say(""));
      await sim.advance("2027-03-08T20:40");
      expect([grant().state, sim.effects()]).toEqual(["late", []]);
    }
    open!.dispose(); open = undefined;
  }
});

test("R44 没有装不下的话时说取消，什么都不变，也不去按住别的", async () => {
  const { core } = await start(), { store } = core();
  const id = store.insert("grants", { kind: "once", action: "send_message", args: "{}", spec: "{}", state: "counting", held: 0, cause: "{}", created_at: 1, updated_at: 1 });
  expect(core().loop.discardHeld()).toBe(0);
  expect(core().gate.row(id).held).toBe(0);
});
