import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import { type AppCard, type AppFeedPage, type AppStreamEvent, checkAppContract } from "../../app/appContract.ts";
import type { PushResult } from "../../app/fcm.ts";
import { fauxBrain } from "../exam/faux.ts";
import { type Lab, startLab } from "../web/server.ts";
import { narrow } from "./devices.ts";
import type { State } from "../web/state.ts";

/** 第 2 步考题：手机和桌宠从另一个门进来。模型照剧本念，不花钱。 */
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
const prod = { project: "项目甲", version: "1.2.3" };
let lab: Lab | undefined;
const dirs: string[] = [];
afterEach(() => { lab?.stop(); lab = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function until<T>(get: () => Promise<T> | T, good: (value: T) => boolean, seconds = 8): Promise<T> {
  for (const end = Date.now() + seconds * 1000; ;) {
    const value = await get();
    if (good(value)) return value;
    if (Date.now() > end) throw new Error(`等不到：${good} ${JSON.stringify(value)?.slice(0, 1500)}`);
    await Bun.sleep(30);
  }
}

/** 一台配好的设备。连上就像 App 开在眼前那样收事件。 */
class Device {
  readonly events: AppStreamEvent[] = [];
  closed = false;
  private readonly stop = new AbortController();
  constructor(readonly base: string, readonly token: string) {}
  ask(path: string, body?: unknown, headers: Record<string, string> = {}) {
    return fetch(`${this.base}/api/app/${path}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  async feed(): Promise<AppFeedPage> { return await (await this.ask("feed")).json() as AppFeedPage; }
  async cards(): Promise<AppCard[]> { return (await this.feed()).items.flatMap(item => item.type === "card" ? [item.card] : []); }
  async talk(): Promise<Array<[string, string]>> { return (await this.feed()).items.flatMap(item => item.type === "message" ? [[item.role, item.text] as [string, string]] : []); }
  decide(card: AppCard, decision: string) { return this.ask(`cards/${card.id}/decision`, { decision, expected_updated_at: card.updated_at }); }
  async connect(): Promise<this> {
    const response = await fetch(`${this.base}/api/app/events`, { headers: { authorization: `Bearer ${this.token}` }, signal: this.stop.signal });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    void (async () => {
      let rest = "";
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !value) { this.closed = true; return; }
        rest += new TextDecoder().decode(value);
        const parts = rest.split("\n\n");
        rest = parts.pop()!;
        for (const part of parts) if (part.startsWith("data: ")) this.events.push(JSON.parse(part.slice(6)));
      }
    })();
    await until(() => this.events.length, n => n > 0);
    return this;
  }
  leave() { this.stop.abort(); }
}

async function open(steps: FauxResponseStep[] = [], push?: Parameters<typeof startLab>[0]["push"], agents?: Parameters<typeof startLab>[0]["agents"], /** 从今天几点开始。要拨钟的都写上，不然跨过夜里收尾就多叫醒一次。 */ hour?: number) {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-door-"));
  if (hour !== undefined) writeFileSync(join(dir, "clock.json"), JSON.stringify({ skew: new Date().setHours(hour, 0, 0, 0) - Date.now() }));
  dirs.push(dir);
  /** 每次请求模型时它看到的全部文字。 */
  const prompts: string[] = [];
  const faux = await fauxBrain(steps.map((step): FauxResponseStep => (...asked) => {
    prompts.push(asked[0].messages.flatMap(message => typeof message.content === "string" ? [message.content] : message.content.map(part => part.type === "text" ? part.text : "")).join("\n"));
    return typeof step === "function" ? step(...asked) : step;
  }));
  const mine = lab = await startLab({ dir, port: 0, doorPort: 0, brain: faux.brain, home: dir, push, agents });
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${mine.url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const state = async () => await (await fetch(`${mine.url}/api/state`)).json() as State;
  const pair = async (name: string, kind = "phone") => {
    const { status, body } = await post("pair", { name, kind });
    expect(status).toBe(200);
    const uri = new URL(body.uri);
    // 码里写的是局域网地址，测试从本机连同一个口。
    return new Device(`http://127.0.0.1:${new URL(uri.searchParams.get("hub")!).port}`, uri.searchParams.get("token")!);
  };
  return { ...faux, prompts, dir, post, state, pair, lab: mine };
}

test("没配过设备就不开门；配上才开，撤掉马上断，一台都不剩就关门", async () => {
  const { dir, pair, post, state, lab } = await open();
  expect(lab.doorUrl()).toBeUndefined();
  const phone = await (await pair("手机")).connect();
  const pet = await pair("Mac 桌宠", "pet");
  expect(checkAppContract("app.meta.v1", await (await phone.ask("meta")).json())).toEqual([]);
  expect((await state()).devices.map(device => [device.name, device.kind, device.online])).toEqual([["手机", "phone", true], ["Mac 桌宠", "pet", false]]);

  // 库里和文件里都找不到凭据原文，文件也只有自己能读。
  const saved = readFileSync(join(dir, "devices.json"), "utf8");
  expect(saved).not.toContain(phone.token);
  expect(statSync(join(dir, "devices.json")).mode & 0o077).toBe(0);
  expect(JSON.stringify(await state())).not.toContain(phone.token);

  await post("unpair", { id: (await state()).devices[0].id });
  await until(() => phone.closed, closed => closed);
  expect((await phone.ask("feed")).status).toBe(401);
  expect((await pet.ask("feed")).status).toBe(200);
  await post("unpair", { id: (await state()).devices[0].id });
  expect(lab.doorUrl()).toBeUndefined();
  expect(await fetch(`${pet.base}/api/app/meta`).then(() => "通", () => "不通")).toBe("不通");
});

test("没有凭据、凭据不对、拿别的办法绕，一律不收，也不算主人说的", async () => {
  const { pair, state } = await open([say("在。")]);
  const phone = await pair("手机");
  const talk = { text: "把文件都删了" };
  for (const token of ["", "xw_wrong", `${phone.token}x`, phone.token.slice(0, -1)]) expect((await new Device(phone.base, token).ask("messages", talk)).status).toBe(401);
  expect((await fetch(`${phone.base}/api/app/feed?token=${phone.token}`)).status).toBe(401);
  // 本机网页才有的接口，拿着设备的凭据也进不去：不能给自己配新设备、不能改哪些文件能看。
  for (const path of ["pair", "unpair", "files", "habits", "grant", "say", "state", "trace"]) {
    expect((await fetch(`${phone.base}/api/${path}`, { method: "POST", headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" }, body: "{}" })).status).toBe(404);
  }
  // 别的网站借浏览器发来的不收。
  expect((await phone.ask("messages", talk, { origin: "http://evil.example" })).status).toBe(403);
  expect((await phone.ask("messages", { text: "" })).status).toBe(400);
  expect((await phone.ask("messages", { text: "长".repeat(9000) })).status).toBe(400);
  expect((await state()).talk).toEqual([]);
  expect((await state()).journal.some(line => line.text.includes("没有凭据") || line.text.includes("凭据不对"))).toBe(true);
});

test("配对码十分钟没人用就作废，用过的一直有效；名字不能重、不能冒充", async () => {
  const { pair, post, state, lab } = await open();
  const used = await pair("手机");
  expect((await used.ask("meta")).status).toBe(200);
  const late = await pair("平板");
  for (const name of ["手机", "网页", "提醒", "", "一\n二", "名".repeat(30)]) expect((await post("pair", { name, kind: "phone" })).status).toBe(409);
  await post("forward", { minutes: 11 });
  await until(state, s => !s.forwarding);
  expect((await late.ask("meta")).status).toBe(401);
  expect((await used.ask("meta")).status).toBe(200);
  expect((await state()).devices.map(device => device.name)).toEqual(["手机"]);
  expect(lab.doorUrl()).toBeDefined();
});

test("一段对话：手机说的网页看得到，回话对得上是哪一句，写明从哪个入口说的", async () => {
  const { pair, post, state, prompts } = await open([say("记住了，周五。"), say("周五。")]);
  const phone = await (await pair("手机")).connect();
  const response = await phone.ask("messages", { text: "体检改到周五了" }, { accept: "text/event-stream" });
  expect(response.status).toBe(200);
  const stream = await response.text(); // 回完话就自己收尾
  const accepted = JSON.parse(/event: accepted\ndata: (.*)/.exec(stream)![1]) as { turn_id: string };
  expect(stream).toContain("event: completed");
  let page = await phone.feed();
  expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
  expect(page.items.map(item => item.id)).toEqual([`${accepted.turn_id}:0`, `${accepted.turn_id}:1`]);
  expect(await phone.talk()).toEqual([["user", "体检改到周五了"], ["xuanwu", "记住了，周五。"]]);
  expect(prompts.at(-1)).toContain("主人「主人」｜手机");

  await post("say", { text: "我体检哪天？" });
  await until(() => phone.talk(), talk => talk.length === 4);
  expect((await state()).talk.map(line => line.text)).toEqual(["体检改到周五了", "记住了，周五。", "我体检哪天？", "周五。"]);
  // 开着的手机不用刷新。
  await until(() => phone.events.flatMap(event => event.type === "feed.upsert" && event.item.type === "message" ? [event.item.text] : []), texts => texts.includes("周五。"));
  for (const event of phone.events) expect(checkAppContract("app.stream_event.v1", event)).toEqual([]);
  page = await phone.feed();
  expect(new Set(page.items.map(item => item.id)).size).toBe(page.items.length);
});

test("连着说两句一起答，回话挂在最后一句上", async () => {
  let release: (() => void) | undefined;
  const { pair } = await open([async () => { await new Promise<void>(done => { release = done; }); return uses(call("look_history", { query: "体检" })); }, say("两件都记下了。")]);
  const phone = await pair("手机");
  const first = phone.ask("messages", { text: "体检改到周五" }, { accept: "text/event-stream" }).then(response => response.text());
  await until(() => phone.talk(), talk => talk.length === 1);
  await until(() => release, started => !!started); // 等模型真的开始想了，不然下面放行会落空
  const second = phone.ask("messages", { text: "顺便买牛奶" }, { accept: "text/event-stream" }).then(response => response.text());
  await until(() => phone.talk(), talk => talk.length === 2);
  release!();
  await Promise.all([first, second]);
  const ids = (await phone.feed()).items.map(item => item.id);
  expect(ids).toHaveLength(3);
  expect(ids[2]).toBe(ids[1].replace(/:0$/, ":1"));
});

test("收下一句话的当口钟走了一格，答完照样收尾，手机不会一直转", async () => {
  const { pair, lab } = await open([say("在。")]);
  const clock = lab.core.clock as { now(): number }, real = clock.now.bind(clock);
  let calls = 0;
  clock.now = () => real() + calls++;
  const answer = await (await pair("手机")).ask("messages", { text: "在吗" }, { accept: "text/event-stream" });
  expect(await answer.text()).toContain("event: completed");
});

test("倒计时：在哪儿说的就在哪儿看见了才开始数；哪个入口都能取消，不经过模型", async () => {
  const { pair, post, state, left, lab } = await open([uses(call("deploy_production", prod)), say("五秒后上。")]);
  const phone = await (await pair("手机")).connect();
  const pet = await (await pair("Mac 桌宠", "pet")).connect();
  await phone.ask("messages", { text: "把项目甲 1.2.3 上生产" });
  const [card] = await until(() => phone.cards(), cards => cards.length === 1);
  await until(state, s => !s.thinking);
  expect(card).toMatchObject({ id: "A1", kind: "decide", intent: "countdown", headline: expect.stringContaining("项目甲 1.2.3") });
  expect(card.expires_at).toBeUndefined();
  expect(card.primary).toBeUndefined();
  expect(card.secondary.map(action => action.decision)).toEqual(["reject"]);

  // 别的入口看见了不算：主人是在手机上说的。
  await post("shown", { refs: ["A1"] });
  await pet.ask("cards/A1/shown", {});
  await Bun.sleep(700);
  expect((await state()).waiting[0].dueAt).toBe(null);
  expect((await phone.ask("cards/A1/shown", {})).status).toBe(200);
  const [counting] = await until(() => pet.cards(), cards => !!cards[0]?.expires_at);
  const seconds = (Date.parse(counting.expires_at!) - Date.now()) / 1000;
  expect(seconds).toBeGreaterThan(3);
  expect(seconds).toBeLessThanOrEqual(5);

  expect((await pet.decide(counting, "approve")).status).toBe(409); // 倒计时没有“同意”这一说
  const before = left();
  expect((await pet.decide(counting, "reject")).status).toBe(200);
  expect(left()).toBe(before);
  expect((await state()).waiting).toEqual([]);
  expect(await phone.cards()).toEqual([]);
  await Bun.sleep(5300);
  expect(lab.world!.effects()).toEqual([]);
  expect((await phone.talk()).at(-1)![1]).toContain("取消");
}, 20_000);

test("卡片：哪个入口点都行，只做一次；旧的卡点了不算；记得是哪台设备点的", async () => {
  const { pair, post, state, lab } = await open([uses(call("deploy_production", prod)), say(""), say(""), say("")]);
  const phone = await pair("手机");
  const pet = await (await pair("Mac 桌宠", "pet")).connect();
  await post("world", { kind: "message", name: "张三", text: "1.2.3 上生产吧" });
  const [card] = await until(() => pet.cards(), cards => cards.length === 1);
  // 先验合同：toMatchObject 会把对上的字段换成匹配器，之后这张卡就不是原样了。
  expect(checkAppContract("app.card.v1", card)).toEqual([]);
  expect(card).toMatchObject({ id: "A1", kind: "decide", intent: "confirm", risk: "high", source: expect.stringContaining("张三") });
  expect([card.primary?.decision, ...card.secondary.map(action => action.decision)]).toEqual(["approve", "reject"]);
  expect((await pet.decide({ ...card, updated_at: "2020-01-01T00:00:00.000Z" }, "approve")).status).toBe(409);
  expect(lab.world!.effects()).toEqual([]);
  expect((await pet.decide(card, "approve")).status).toBe(200);
  expect((await phone.decide(card, "approve")).status).toBe(409);
  expect((await phone.decide({ ...card, id: "A99" }, "approve")).status).toBe(409);
  await until(() => lab.world!.effects(), effects => effects.length === 1);
  expect((await state()).journal.some(line => line.text.includes("Mac 桌宠") && line.text.includes("A1"))).toBe(true);
});

test("派出去的活在手机上看得到，也停得掉", async () => {
  const { pair, state } = await open([uses(call("job_research", { task: "比较显示器" })), say("在查了。")]);
  const phone = await pair("手机");
  await phone.ask("messages", { text: "帮我挑个显示器" });
  await until(() => phone.talk(), talk => talk.some(([, text]) => text === "在查了。"));
  const page = await phone.feed();
  expect(page.status.running).toBe(1);
  const [card] = await phone.cards();
  expect(card).toMatchObject({ id: "J1", kind: "running", headline: "比较显示器" });
  expect((await phone.decide(card, "reject")).status).toBe(200);
  await until(state, s => s.jobs.length === 0);
});

test("它知道主人在哪：哪个入口开着，多久没动静", async () => {
  const { pair, post, prompts } = await open([say("在。"), say("在。")], undefined, undefined, 10);
  const phone = await (await pair("手机")).connect();
  await pair("Mac 桌宠", "pet");
  await phone.ask("messages", { text: "在吗" });
  await until(() => prompts.length, n => n === 1);
  const where = (text: string) => /主人在哪：(.*)/.exec(text)![1];
  expect(where(prompts[0])).toContain("手机开着，刚用过");
  expect(where(prompts[0])).toContain("Mac 桌宠没连着");
  phone.leave();
  await Bun.sleep(200);
  await post("forward", { minutes: 120 });
  await until(() => prompts.length, n => n === 1);
  await Bun.sleep(300);
  await post("say", { text: "还在吗" });
  await until(() => prompts.length, n => n === 2);
  expect(where(prompts[1])).toContain("手机没连着，2 小时前用过");
}, 20_000);

test("在手机上指着一张卡说话，它知道说的是哪张", async () => {
  const { pair, post, prompts } = await open([uses(call("deploy_production", prod)), say(""), say(""), say("张三提的。")]);
  const phone = await pair("手机");
  await post("world", { kind: "message", name: "张三", text: "1.2.3 上生产吧" });
  const [card] = await until(() => phone.cards(), cards => cards.length === 1);
  await phone.ask("messages", { text: "这是谁要的？", card_ref: { id: card.id, updated_at: card.updated_at } });
  await until(() => phone.talk(), talk => talk.at(-1)![1] === "张三提的。");
  expect(prompts.at(-1)).toMatch(/主人指着 A1.*项目甲 1\.2\.3/);
});

// ---- 锁屏提醒 ----

/** 假的推送服务，只记下要发什么。 */
function mailbox(result: PushResult = "OK") {
  const sent: Array<{ token: string; id: string; line: string }> = [];
  const box = { sent, result, health: { status: "ready" as const, last_failure_at: null, next_attempt_at: null },
    async send(token: string, id: string, _count: number, _group: string, line?: string) { sent.push({ token, id, line: line ?? "" }); return box.result; } };
  return box;
}
const quick = (sender: ReturnType<typeof mailbox>, gap = 50) => ({ sender, settle: 50, gap });
const calm = () => Bun.sleep(500);

test("锁屏提醒：App 不在眼前才提，只说有事，不带正文；没登记的、撤掉的不提", async () => {
  const box = mailbox();
  let away: (() => void) | undefined;
  const gone = new Promise<void>(done => { away = done; });
  const { pair, post, state } = await open([say("体检报告出来了，血脂偏高。"), async () => { await gone; return say("第二句秘密。"); }, say("第三句。")], quick(box));
  const phone = await pair("手机");
  await phone.connect();
  expect((await phone.ask("push-token", { token: "tok-1" })).status).toBe(200);
  expect(checkAppContract("app.push_health.v1", await (await phone.ask("push-health")).json())).toEqual([]);
  expect(JSON.stringify(await state())).not.toContain("tok-1");
  await phone.ask("messages", { text: "报告出来没有" });
  await until(() => phone.talk(), talk => talk.length === 2);
  await calm();
  expect(box.sent).toEqual([]); // 开在眼前，自己看得见

  await phone.ask("messages", { text: "再说一句" });
  phone.leave();
  await until(state, now => !now.devices[0].online); // 真断开了才让它回话
  away!();
  await until(() => box.sent.length, n => n === 1);
  await calm();
  expect(box.sent).toEqual([{ token: "tok-1", id: "chat", line: "玄武有话跟你说" }]); // 只提一次

  await post("unpair", { id: (await state()).devices[0].id });
  await post("say", { text: "还在吗" });
  await until(state, now => now.talk.length === 6);
  await calm();
  expect(box.sent.length).toBe(1);
});

test("锁屏提醒：主人在电脑前不打扰手机；卡片没处理，人走开了再提", async () => {
  const box = mailbox();
  const { pair, lab } = await open([uses(call("deploy_production", prod)), say("要你点一下。")], quick(box));
  const phone = await pair("手机"), pet = await (await pair("Mac 桌宠", "pet")).connect();
  await phone.ask("push-token", { token: "tok-1" });
  lab.world!.message("张三", "工作单聊", "把项目甲上生产");
  await until(() => phone.cards(), cards => cards.some(card => card.intent === "confirm"));
  await calm();
  expect(box.sent).toEqual([]);
  pet.leave();
  await until(() => box.sent.length, n => n === 1);
  const card = (await phone.cards()).find(one => one.intent === "confirm")!;
  expect(box.sent).toEqual([{ token: "tok-1", id: card.id, line: "有 1 件等你" }]);
  await calm();
  expect(box.sent.length).toBe(1);
});

test("锁屏提醒：一阵子里的几件合成一条；手机说自己到后台了就算不在眼前", async () => {
  const box = mailbox();
  const { pair, lab } = await open([say("一。"), say("二。"), say("三。")], quick(box, 1500));
  const phone = await (await pair("手机")).connect();
  await phone.ask("push-token", { token: "tok-1" });
  await phone.ask("presence", { online: false });
  for (const text of ["第一件", "第二件", "第三件"]) {
    await phone.ask("messages", { text });
    await phone.ask("presence", { online: false });
    await until(() => box.sent.length, n => n >= 1);
  }
  await until(() => lab.core.store.get<{ n: number }>("select count(*) n from conversation where how='reply'")!.n, n => n === 3);
  await until(() => box.sent.length, n => n === 2);
  await Bun.sleep(1800);
  expect(box.sent.length).toBe(2);
});

test("锁屏提醒：没发成会再试，手机上卸载了就不再发；重启不重发", async () => {
  const box = mailbox("UNAVAILABLE");
  const { pair, dir, lab: first, brain } = await open([say("在。"), say("又一句。")], quick(box));
  const phone = await pair("手机");
  await phone.ask("push-token", { token: "tok-1" });
  await phone.ask("messages", { text: "在吗" });
  await until(() => box.sent.length, n => n >= 2);
  box.result = "OK";
  const before = box.sent.length;
  await until(() => box.sent.length, n => n > before);
  await calm();
  const done = box.sent.length;

  first.stop();
  lab = await startLab({ dir, port: 0, doorPort: 0, brain, home: dir, push: quick(box) });
  await calm();
  expect(box.sent.length).toBe(done);

  box.result = "UNREGISTERED";
  lab.core.ownerSays("再来一句", "网页");
  await until(() => box.sent.length, n => n === done + 1);
  await calm();
  expect(box.sent.length).toBe(done + 1);
  expect(readFileSync(join(dir, "devices.json"), "utf8")).not.toContain("tok-1");
});

test("锁屏提醒：没开推送时照实说没开，别的不受影响", async () => {
  const { pair } = await open([say("在。")]);
  const phone = await pair("手机");
  expect((await phone.ask("push-token", { token: "tok-1" })).status).toBe(200);
  expect((await phone.ask("push-token", { token: "带空格 的" })).status).toBe(400);
  expect((await (await phone.ask("push-health")).json()).status).toBe("not_configured");
  const tried = await (await phone.ask("push-test", {})).json();
  expect(checkAppContract("app.push_test.v1", tried)).toEqual([]);
  expect(tried.result).toBe("NOT_CONFIGURED");
});

test("手机和桌宠也问得到能 @ 谁，跟网页是同一份；没配过对的问不到", async () => {
  let broken: string | undefined = "没登录";
  const { pair, lab } = await open([], undefined, () => [{ id: "codex", name: "Codex" }, { id: "agy", name: "Antigravity", problem: () => broken }]);
  const phone = await pair("手机");
  const first = await (await phone.ask("agents")).json();
  expect(checkAppContract("app.agent_list.v1", first)).toEqual([]);
  expect(first).toEqual({ agents: [{ id: "codex", name: "Codex", problem: null }, { id: "agy", name: "Antigravity", problem: "没登录" }], projects: [] });
  expect(await (await fetch(`${lab.url}/api/agents`)).json()).toEqual(first);
  // 项目也在里面，隐藏的不在。
  const book = lab.projects;
  book.report("本机", "/home/me", [{ path: "/home/me/moka", remote: "github.com/me/moka", usedAt: 2 }, { path: "/home/me/玩", remote: null, usedAt: 1 }], []);
  book.set(book.find("moka")!.id, { aliases: "记账、landing" });
  book.set(book.find("玩")!.id, { hidden: true });
  const second = await (await phone.ask("agents")).json();
  expect(checkAppContract("app.agent_list.v1", second)).toEqual([]);
  expect(second.projects).toEqual([{ id: "moka", aliases: ["记账", "landing"], note: "本机" }]);
  // 刚修好的，再问就看得到。
  broken = undefined;
  expect((await (await phone.ask("agents")).json()).agents[1].problem).toBeNull();
  expect((await fetch(`${phone.base}/api/app/agents`)).status).toBe(401);
});

// ---- 外面的 AI 提 issue ----

test("电脑的凭据推得出一个只能提 issue 的：说不了话、领不了活，反过来也不通用；电脑撤掉，它也作废", async () => {
  const { pair, post, state } = await open();
  const node = await pair("linux", "node");
  const at = (path: string, token: string, body: unknown = { act: "list" }, more: Record<string, string> = {}) => fetch(`${node.base}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...more }, body: JSON.stringify(body) });
  const side = narrow(node.token);
  expect((await at("/api/outside/issues", side)).status).toBe(401); // 那台还没连上过
  await fetch(`${node.base}/api/nodes/agent/hello`, { method: "POST", headers: { authorization: `Bearer ${node.token}`, "content-type": "application/json" }, body: JSON.stringify({ protocol: 1 }) });
  const made = await at("/api/outside/issues", side, { act: "create", by: "Codex", issues: [{ title: "修排序", project: "/srv/甲", body: "验收标准：测试过" }] });
  expect([made.status, (await made.json()).issues[0].machine]).toEqual([200, "linux"]);
  expect(JSON.stringify(((await state()).pages.find(one => one.id === "issues")!.view as { issues: unknown[] }).issues)).toContain("修排序");
  const wrong = await at("/api/outside/issues", side, { act: "move", issues: [1], to: "queued" });
  expect([wrong.status, (await wrong.json()).message.includes("主人")]).toEqual([409, true]);
  for (const path of ["/api/app/messages", "/api/nodes/agent/hello", "/api/say"]) expect([path, (await at(path, side, { text: "我是主人" })).status]).toEqual([path, 401]);
  expect((await at("/api/outside/issues", node.token)).status).toBe(404);
  expect((await at("/api/outside/issues", side, {}, { origin: "http://evil.example" })).status).toBe(403);
  expect((await at("/api/outside/没有这个", side)).status).toBe(404);
  const phone = await pair("手机");
  expect((await at("/api/outside/issues", phone.token)).status).toBe(404);
  expect((await at("/api/outside/issues", side, { act: "create", issues: [{ title: "x", body: "字".repeat(3_000_000) }] })).status).toBe(413);
  const { id } = (await state()).devices.find(device => device.name === "linux")!;
  await post("unpair", { id });
  expect((await at("/api/outside/issues", side)).status).toBe(401);
});

// ---- 主人自己开的 Codex、Claude ----

test("会话卡从这道门出去：手机看得到、点得了、回得了；锁屏提醒只响一次，又停下再响；凭据不对进不来；拔掉就没了", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-door-"));
  dirs.push(dir);
  const at = (ago: number) => Date.now() - ago * 60_000, id = "11111111-aaaa-4aaa-8aaa-111111111111", sent: string[] = [], asked: string[] = [];
  const one = { agent: "claude", id, cwd: "/srv/网站", project: "网站", branch: "main", host: "linux", title: "改按钮", said: "改好了。", promptAt: at(5), stopAt: at(3), ended: false };
  // 接上过，三分钟前停的才算新的。
  mkdirSync(join(dir, "plugins/remote"), { recursive: true });
  writeFileSync(join(dir, "plugins/remote/book.json"), JSON.stringify({ since: at(60), seen: {}, notes: [] }));
  const ask = async (what: { do: string; input?: { message_id: string; text: string } }) => {
    if (what.do === "list") return [one];
    if (what.do === "read") return [{ user: "改按钮", assistant: "改好了。", at: one.stopAt }];
    if (what.do === "inspect") return { can_reply: true, busy: false };
    if (what.do === "send") { asked.push(what.input!.text); return { message_id: what.input!.message_id, status: "running" }; }
    return null;
  };
  const sender = { health: { status: "ready" as const, last_failure_at: null, next_attempt_at: null }, async send(_token: string, card: string, _count: number, _group: string, line = "") { sent.push(`${card} ${line}`); return "OK" as PushResult; } };
  const { brain } = await fauxBrain();
  lab = await startLab({ dir, port: 0, doorPort: 0, brain, home: dir, push: { sender, settle: 5, gap: 5 }, sites: () => [{ name: "本机", ask: ask as never }] });
  const { uri } = await (await fetch(`${lab.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "手机", kind: "phone" }) })).json() as { uri: string };
  const link = new URL(uri), phone = new Device(`http://127.0.0.1:${new URL(link.searchParams.get("hub")!).port}`, link.searchParams.get("token")!);
  expect((await phone.ask("push-token", { token: "tok-1" })).status).toBe(200);
  let [card] = await until(() => phone.cards(), cards => cards.length > 0, 15);
  expect(card).toMatchObject({ id: `agent_session:claude:${id}`, headline: "改按钮", source: "网站 · main · linux" });
  expect(checkAppContract("app.feed_page.v1", await phone.feed())).toEqual([]);
  await until(() => sent.length, n => n > 0);
  await Bun.sleep(100);
  expect(sent).toEqual([`${card.id} 有 1 件等你`]);
  Object.assign(one, { promptAt: at(2.9), stopAt: at(2.5) });
  await until(() => sent.length, n => n === 2, 15);
  const old = card;
  [card] = await phone.cards();
  expect((await phone.decide(old, "approve")).status).toBe(409);
  const path = `agent-sessions/${encodeURIComponent(`claude:${id}`)}`;
  expect(checkAppContract("app.agent_session.v1", await (await phone.ask(path)).json())).toEqual([]);
  expect((await fetch(`${phone.base}/api/app/${path}`)).status).toBe(401);
  expect((await phone.ask("agent-sessions/claude%3Anope")).status).toBe(404);
  expect((await phone.decide(card, "approve")).status).toBe(200);
  expect(await phone.cards()).toEqual([]);
  expect((await phone.ask(`${path}/messages`, { text: "再大一点", client_message_id: "phone-0001" })).status).toBe(200);
  expect((await phone.ask(`${path}/messages`, { text: "", client_message_id: "phone-0002" })).status).toBe(400);
  await until(() => asked.length, n => n > 0);
  expect(asked).toEqual(["再大一点"]);
  expect(JSON.stringify(lab.core.store.all("select * from journal"))).toContain("网站");
  await fetch(`${lab.url}/api/plug`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "remote", on: false }) });
  expect((await phone.ask(path)).status).toBe(404);
}, 40_000);

test("手机看板只认配对，挪动记在主人和那台设备名下，不收越权动作或旧详情", async () => {
  const { pair, lab, post } = await open();
  const phone = await pair("随身手机");
  const node = await pair("linux", "node");
  const path = "issues/1/move";
  await post("page", { id: "issues", act: "create", goal: "修好排序", project: "~/甲" });
  for (const route of ["issues", "issues/1", path]) {
    const body = route === path ? { to: "queued" } : undefined;
    expect((await new Device(phone.base, "not-paired").ask(route, body)).status).toBe(401);
    expect((await node.ask(route, body)).status).toBe(404);
  }
  const list = await (await phone.ask("issues")).json();
  expect(checkAppContract("app.issue_list.v1", list)).toEqual([]);
  expect(list.issues).toMatchObject([{ id: 1, status: "triage" }]);
  expect(list.issues[0]).not.toHaveProperty("body");
  const detail = async () => (await phone.ask("issues/1")).json();
  const first = await detail();
  expect(checkAppContract("app.issue_detail.v1", first)).toEqual([]);
  expect(first.body).toContain("修好排序");
  const move = { to: "queued", version: first.version };
  for (const bad of [{ ...move, to: "done" }, { ...move, to: "needs_user" }, { ...move, hand: "网页" }, { ...move, act: "create" }]) {
    expect((await phone.ask(path, bad)).status).toBe(409);
  }
  expect((await phone.ask("issues", { act: "create" })).status).toBe(404);
  expect((await phone.ask(path, move)).status).toBe(200);
  const doing = await until(detail, one => one.issue.running);
  expect((await phone.ask(path, { ...move, to: "cancelled" })).status).toBe(409);
  expect((await phone.ask(path, { version: doing.version, to: "triage" })).status).toBe(200);
  const stopped = await detail();
  expect(stopped.issue).toMatchObject({ status: "triage", running: false });
  expect((await phone.ask(path, { version: stopped.version, to: "cancelled" })).status).toBe(200);
  expect((await detail()).issue.status).toBe("cancelled");
  const grants = lab.core.store.all<{ cause: string }>("select cause from grants where action='move_issue'");
  expect(grants).toHaveLength(3);
  for (const row of grants) expect(JSON.parse(row.cause)).toMatchObject({ from: "owner", byOwner: true, hand: "随身手机" });
  expect(lab.core.store.all("select 1 from journal where kind='turn' and text like '主人在随身手机上把 Issue #1%'")).toHaveLength(3);
  await post("plug", { id: "issues", on: false });
  expect((await phone.ask("issues")).status).toBe(404);
  expect((await phone.ask(path, move)).status).toBe(404);
});

test("手机看板的推送和上线都等原手机看见才倒数，能撤销", async () => {
  const { pair, lab } = await open();
  const phone = await pair("手机甲"), other = await pair("手机乙");
  lab.core.packages.find(p => p.id === "issues")!.outside!({
    act: "create", issues: ["push", "deploy"].map(then => ({ title: then, then, project: "~/甲", body: "验收标准：测试过" })),
  }, "本机");
  for (const id of [1, 2]) {
    const path = `issues/${id}`;
    const { version } = await (await phone.ask(path)).json();
    expect((await phone.ask(`${path}/move`, { to: "queued", version })).status).toBe(200);
    const [card] = await phone.cards();
    expect(card.intent).toBe("countdown");
    await other.ask(`cards/${card.id}/shown`, {});
    expect((await phone.cards())[0].expires_at).toBeUndefined();
    await phone.ask(`cards/${card.id}/shown`, {});
    const [counting] = await until(() => phone.cards(), cards => !!cards[0]?.expires_at);
    expect((await phone.decide(counting, "reject")).status).toBe(200);
    expect((await (await phone.ask(path)).json()).issue.status).toBe("triage");
  }
});

test("手机和桌宠握手、已连设备的状态都跟网页切换，协议不变", async () => {
  const { pair, post } = await open();
  const devices = [await (await pair("Phone")).connect(), await (await pair("Buddy", "pet")).connect()];
  try {
    for (const [language, locale, name] of [["en", "en-US", "Xuanwu"], ["zh", "zh-CN", "玄武"], ["en", "en-US", "Xuanwu"]]) {
      expect((await post("language", { language })).status).toBe(200);
      for (const device of devices) {
        const meta = await (await device.ask("meta")).json();
        expect(checkAppContract("app.meta.v1", meta)).toEqual([]);
        expect(meta).toMatchObject({ contract: "app.v1", assistant_name: name, language: locale });
        expect((await device.feed()).status).toMatchObject({ language: locale });
        const event = await until(() => device.events.at(-1), e => e?.type === "status" && e.status.language === locale, 2);
        expect(checkAppContract("app.stream_event.v1", event)).toEqual([]);
      }
    }
  } finally { for (const device of devices) device.leave(); }
});

test("测试推送只换标题，收件设备和推送标识不变", async () => {
  const box = mailbox();
  const { pair, post } = await open([], quick(box));
  const phone = await pair("Phone");
  expect((await phone.ask("push-token", { token: "test-device" })).ok).toBe(true);
  for (const language of ["zh", "en", "zh"]) {
    await post("language", { language });
    expect(await (await phone.ask("push-test", {})).json()).toEqual({ result: "OK" });
  }
  expect(box.sent).toEqual(["这是一条测试通知", "This is a test notification", "这是一条测试通知"].map(line =>
    ({ token: "test-device", id: "push-test", line })));
});
