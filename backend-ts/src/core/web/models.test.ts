import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { closeWeb, dirs, enter, keepLab, talk } from "../exam/web.ts";
import { newCode } from "./browsers.ts";
import { startLab } from "./server.ts";
import type { State } from "./state.ts";

afterEach(closeWeb);
const pick = (model: string) => ({ provider: "openai-codex", model });
const main = "gpt-6-astra", helper = "gpt-6-sol", nextMain = "gpt-6.2-astra", nextHelper = "gpt-6.2-sol";
const initial = { main: pick(main), helper: pick(helper) };
const both = { main: pick(nextMain), helper: pick(nextHelper) };
const other = { files: { block: ["~/私人"] }, code: { codex: { model: "只管代码" } }, unknown: 7 };
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-models-"));
  dirs.push(dir);
  return dir;
}

/** 用 Pi 自带的模型表，每个型号独立照剧本念，绝不走真的登录。 */
async function open(steps: Record<string, FauxResponseStep[]>, dir = temp(), real = false) {
  const made: string[] = [];
  const make = async (id: string) => {
    made.push(id);
    const { brain } = await fauxBrain(steps[id], id === helper || id === nextHelper ? "openai-codex" : undefined);
    brain.model = { ...brain.model, id };
    return brain;
  };
  const lab = keepLab(await startLab({ dir, port: 0, home: dir, real, models: { main, helper, make } }));
  lab.core.options.simulated = true;
  const cookie = real ? await enter(lab.url, newCode(dir)) : "";
  const state = async () => await (await fetch(lab.url + "/api/state", { headers: { cookie } })).json() as State;
  const save = (body: unknown) => fetch(lab.url + "/api/models", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  return { ...lab, state, save, made, file: join(dir, "settings.json") };
}

test("换主脑时让旧的用完工具再答，下一回合新的接着同一段话，待办和记忆也还在", async () => {
  let resume!: () => void, began!: () => void, seen = "", probe = "";
  const waiting = new Promise<void>(yes => { resume = yes; }), ready = new Promise<void>(yes => { began = yes; });
  const web = await open({
    [main]: [async () => {
      began();
      await waiting;
      return say([call("remember", { kind: "fact", text: "护照在抽屉里" }), call("save_todo", { title: "换护照", want: "年底前办好", next: "ask_owner", next_step: "问哪天有空" })], { stopReason: "toolUse" });
    }, say("旧主脑答完了")],
    [nextMain]: [context => { probe = JSON.stringify(context.messages); return say("好"); }, context => { seen = JSON.stringify(context.messages); return say("新主脑接上了"); }],
  });
  web.core.ownerSays("记下护照的事", "网页");
  await ready;
  try {
    expect((await web.save({ main: both.main })).status).toBe(200);
    expect(probe).toContain("user");
    expect(probe).not.toContain("护照");
    expect((await web.state()).thinking).not.toBeNull();
  } finally { resume(); }
  await web.core.idle();
  expect(talk(await web.state(), "reply")).toEqual(["旧主脑答完了"]);
  web.core.ownerSays("接着说", "网页");
  await web.core.idle();
  const state = await web.state();
  expect(state.model).toBe(nextMain);
  expect(talk(state, "reply")).toEqual(["旧主脑答完了", "新主脑接上了"]);
  expect(seen).toContain("记下护照的事");
  expect(seen).toContain("旧主脑答完了");
  expect(seen).toContain("save_todo");
  expect(state.todos[0].title).toBe("换护照");
  expect(state.memory[0].text).toBe("护照在抽屉里");
});

test("换帮手后，分拣、查资料和分身都交给新的", async () => {
  const web = await open({
    [main]: [say(""), say("")],
    [nextHelper]: [say("好"), say('[{"id":1,"to":"keep","why":"新帮手分的"}]'), say("新帮手查到了"), say("新分身办好了")],
  }, temp(), true);
  expect((await web.save({ helper: both.helper })).ok).toBe(true);
  web.core.deliver({ who: "other", name: "小雨", channel: "聊天", body: "早" });
  await web.core.idle();
  expect((await web.state()).letters?.list[0]?.why).toBe("新帮手分的");
  for (const [worker, answer] of [["research", "新帮手查到了"], ["agent", "新分身办好了"]]) {
    const id = web.core.jobs.start(worker, "查一下", { byOwner: true });
    for (let i = 0; i < 150 && web.core.jobs.state(id)?.state === "running"; i++) await Bun.sleep(10);
    expect(web.core.jobs.state(id)).toMatchObject({ ok: true, result: answer });
    await web.core.idle();
  }
});

test("两格一起改，后一格登录过期，两格都不换、不落盘；报错不带凭据", async () => {
  const web = await open({
    [main]: [say("还是我")], [nextMain]: [say("好")],
    [nextHelper]: [say("", { stopReason: "error", errorMessage: "codex_login_expired Bearer fake-private-token" })],
  });
  writeFileSync(web.file, JSON.stringify(other));
  const response = await web.save(both);
  expect(response.status).toBe(409);
  const why = await response.text();
  expect(why).toMatch(/帮手.*登录.*过期/);
  expect(why).not.toContain("fake-private");
  expect(readFileSync(web.file, "utf8")).toBe(JSON.stringify(other));
  web.core.ownerSays("谁在", "网页");
  await web.core.idle();
  const state = await web.state();
  expect(state.models).toMatchObject(initial);
  expect(talk(state, "reply")).toEqual(["还是我"]);
});

test("只许选 Pi 表里的 Codex 模型，没回文字也不换", async () => {
  const web = await open({ [nextMain]: [say("   ")] });
  const { choices } = (await web.state()).models!;
  expect(choices).toEqual(web.core.options.brain.runtime.getModels("openai-codex").map(model => pick(model.id)));
  expect(choices).toContainEqual(both.main);
  const before = web.made.slice();
  for (const bad of [null, { ...both.main, provider: "openai" }, pick("不存在")]) expect((await web.save({ main: bad })).status).toBe(409);
  expect(web.made).toEqual(before);
  expect((await web.save({ main: both.main })).status).toBe(409);
  expect((await web.state()).models).toMatchObject(initial);
  expect(await Bun.file(web.file).exists()).toBe(false);
});

test("没选过用启动参数，试问期间改过的设置保留，重开后两格和实际用的模型都没变", async () => {
  const dir = temp(), file = join(dir, "settings.json");
  const web = await open({ [nextMain]: [() => { writeFileSync(file, JSON.stringify(other)); return say("好"); }], [nextHelper]: [say("好")] }, dir);
  expect((await web.state()).models).toMatchObject(initial);
  expect((await web.save(both)).ok).toBe(true);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...other, models: both });
  await web.stop();
  const again = await open({ [nextMain]: [say("还在")], [nextHelper]: [say('[{"id":1,"to":"keep","why":"还是新帮手"}]')] }, dir);
  expect((await again.state()).models).toMatchObject(both);
  again.core.deliver({ who: "other", name: "小雨", channel: "聊天", body: "早" });
  await again.core.idle();
  expect((await again.state()).letters?.list[0]?.why).toBe("还是新帮手");
  again.core.ownerSays("在吗", "网页");
  await again.core.idle();
  expect(talk(await again.state(), "reply")).toEqual(["还在"]);
});

test("试问没结束仍用原来的，不让第二次保存盖掉第一次的选择", async () => {
  let resume!: () => void, began!: () => void;
  const waiting = new Promise<void>(yes => { resume = yes; }), ready = new Promise<void>(yes => { began = yes; });
  const web = await open({ [main]: [say("旧的还在")], [nextMain]: [async () => { began(); await waiting; return say("好"); }] });
  const saving = web.save({ main: both.main });
  await ready;
  try {
    expect((await web.save({ helper: both.helper })).status).toBe(409);
    expect(await Bun.file(web.file).exists()).toBe(false);
    web.core.ownerSays("在吗", "网页");
    await web.core.idle();
    expect(talk(await web.state(), "reply")).toEqual(["旧的还在"]);
  } finally { resume(); }
  expect((await saving).ok).toBe(true);
  expect(JSON.parse(readFileSync(web.file, "utf8")).models).toEqual({ main: both.main, helper: initial.helper });
});
