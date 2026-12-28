import { phrases, words } from "../words.ts";
import { waiting } from "../packages/issues/quota.ts";
import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { ownerError } from "../ownerError.ts";
import { feedOf } from "../app/feed.ts";
import { closeWeb, lab, openWeb, talk } from "../exam/web.ts";
import { CHATGPT_QUOTA, KEY_QUOTA } from "../modelFailure.ts";

afterEach(closeWeb);
const english = (data: unknown) => expect(JSON.stringify(data)).not.toMatch(/\p{Script=Han}/u);
test("英文设置下，看不了过程的原因也是英文，带着电脑的名字", () => {
  for (const why of ["linux 没连着，过程存在那台上，连上再看", "linux 上的玄武是老版本，更新以后才看得到过程", "linux 没回音，过一会儿再看"]) {
    expect(ownerError("en", why)).toContain("linux");
    english(ownerError("en", why));
  }
  expect(ownerError("en", "这次的对话记录找不到了，过程看不了，结果还在")).toContain("transcript");
});

const deploy = (version: string) => say([call("deploy_production", { project: "Demo", version })], { stopReason: "toolUse" });

test("网页切英文，待点的卡、倒计时、手机和桌宠、停止都跟着切，重开保留，旧对话不翻", async () => {
  const web = await openWeb([deploy("1.0"), say(""), say(""), deploy("2.0"), say("OK")]);
  lab!.core.record("system", "已存的提醒", "程序");
  await web.post("world", { kind: "message", name: "Sam", text: "Deploy Demo 1.0" });
  const before = await web.until(s => s.waiting.length === 1 && !s.thinking);
  expect(before.waiting[0].text).toContain("上生产");
  expect((await web.post("language", { language: "en" })).ok).toBe(true);
  english((await web.state()).waiting);
  const cards = () => feedOf(lab!.core, 0).items.filter(item => item.type === "card");
  english(cards());
  await web.post("say", { text: "Deploy Demo 2.0" });
  const state = await web.until(s => s.waiting.some(row => row.kind === "countdown") && !s.thinking);
  english([state.waiting, cards(), state.talk.at(-1)?.did]);
  expect(JSON.stringify(cards())).toContain("Demo 2.0");
  const stopped = await web.post("stop", { ref: "all" });
  expect(stopped.ok).toBe(true);
  english(await stopped.json());
  const lines = talk(await web.state(), "system");
  expect(lines[0]).toBe("已存的提醒");
  expect(lines.at(-1)).toContain("Demo");
  english(lines.slice(1));
  await web.stop();
  const again = await openWeb([], web.dir);
  english(await (await again.post("stop", { ref: "all" })).json());
  expect(talk(await again.state(), "system").slice(0, lines.length)).toEqual(lines);
});

for (const why of ["model_not_found", "codex_login_expired", CHATGPT_QUOTA, KEY_QUOTA, "ChatGPT usage limit. Try again in ~42 min."]) {
  test("英文模型停用或额度提醒 " + why, async () => {
    const web = await openWeb([say("", { stopReason: "error", errorMessage: why })]);
    lab!.core.options.simulated = true;
    await web.post("language", { language: "en" });
    await web.post("say", { text: "Hi" });
    const state = await web.until(s => !!s.problem && talk(s, "system").length > 0);
    english([state.problem, talk(state, "system"), feedOf(lab!.core, 0)]);
    expect(talk(state, "system")[0]).toContain(state.problem!);
    if (why.includes("42")) expect(state.problem).toContain("42");
    if (why === CHATGPT_QUOTA) expect(state.problem).toMatch(/resume/i);
  });
}

test("英文设置下中文来信，提示词和眼前情况仍用中文，主人收到英文，对方草稿保留中文", async () => {
  let seen = "";
  const web = await openWeb([context => {
    seen = JSON.stringify(context.messages);
    return say([call("tell_owner", { text: "Lin needs a decision.", reply: "draft", reply_text: "明天下午三点可以。" })], { stopReason: "toolUse" });
  }, say("")]);
  await web.post("language", { language: "en" });
  await web.post("world", { kind: "message", name: "小林", text: "明天下午三点可以吗？" });
  await lab!.core.idle();
  expect(seen).toContain("眼前情况");
  expect(seen).toContain("Lead with the answer");
  expect(seen).toContain("Preserve qualifiers");
  expect(seen).toContain("本人第一人称");
  expect(seen).toContain("保留真实提醒");
  expect(seen).toMatch(/主人.{0,30}英文/);
  expect(seen).toContain("主人本人换了语言");
  expect(seen).toMatch(/对方.{0,15}语言/);
  const state = await web.state();
  expect(state.waiting[0].said).toBe("Lin needs a decision.");
  expect(state.waiting[0].text).toContain("明天下午三点可以。");
  expect(web.world.effects()).toEqual([]);
});

test("词条不丢参数，原文里的占位符不再替换", () => {
  const slots = (value: string) => value.match(/\{\d+\}/g)?.sort() ?? [];
  for (const [key, value] of Object.entries(phrases)) {
    english(value);
    expect(slots(value), key).toEqual(slots(key));
  }
  expect(words("en")("发给{0}：“{1}”", "{1}", "原文 $&")).toBe("Send to {1}: “原文 $&”");
});

test("英文提醒保留正文，花费、按钮错误和插件额度提示走同一语言", async () => {
  const web = await openWeb();
  expect((await web.post("language", { language: "fr" })).status).toBe(409);
  await web.post("language", { language: "en", followBrowser: true });
  const core = lab!.core;
  core.alarms.set({ at: core.clock.now() - 10 * 60_000, why: "test", say: "Check in", byOwner: true });
  core.tick();
  core.options.brain.onUsage!({ input: 1, cached: 0, output: 2, calls: 1, usd: 21 });
  const state = await web.state();
  expect(state.followBrowser).toBe(true);
  expect(talk(state, "reminder")[0]).toContain("Check in");
  expect(talk(state, "system")[0]).toContain("21.00");
  const gone = await web.post("card", { ref: "A99", ok: false });
  expect(gone.status).toBe(409);
  const quota = waiting({ agent: "codex", probe: null, known: 0, until: Date.now() }, Date.now(), core.t);
  expect(quota).toContain("30 minutes");
  english([quota, await gone.json(), feedOf(core, 0)]);
});

test("cron 闹钟在网页上说成人话，跟着语言走", async () => {
  const web = await openWeb([]);
  lab!.core.alarms.set({ at: new Date("2099-01-01T09:00").getTime(), why: "看报表", repeat: "0 9 * * 1-5", byOwner: true });
  expect((await web.state()).alarms[0].repeat).toBe("周一到周五 09:00");
  await web.post("language", { language: "en" });
  expect((await web.state()).alarms[0].repeat).toBe("Mon–Fri 09:00");
});
