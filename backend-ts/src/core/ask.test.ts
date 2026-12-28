import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { AppCard } from "../app/appContract.ts";
import { feedOf } from "./app/feed.ts";
import { fauxBrain } from "./exam/faux.ts";
import { rig, type Rig } from "./exam/sim.ts";
import { subjectsOf } from "./subjects.ts";
import { stateOf } from "./web/state.ts";

/** 玄武来找主人：有几条路就商量，只剩一条路就说清楚再请他点。摆出来的是它说的话，不是活的交代。 */
let open: Rig | undefined;
afterEach(() => { open?.dispose(); open = undefined; });
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
const textOf = (context: { messages: readonly any[] }) => context.messages.map(m => typeof m.content === "string" ? m.content : (m.content ?? []).map((p: any) => p.text ?? "").join("")).join("\n");
async function start(...steps: FauxResponseStep[]) {
  const faux = await fauxBrain(steps);
  open = rig("2027-03-08T20:10", { calendar: [], nights: {}, work: true }, faux.brain);
  return { ...faux, ...open };
}
const cards = (): AppCard[] => feedOf(open!.core(), 0).items.flatMap(item => item.type === "card" ? [item.card] : []);
const web = () => stateOf(open!.core(), { real: true, asks: [], bare: false, browsers: [], skew: 0, forwarding: false, problem: null, devices: [], plugins: [], pages: [], spokeIn: null });
const talk = () => feedOf(open!.core(), 0).items.flatMap(item => item.type === "message" ? [item.text] : []);

const BRIEF = "只读复核会话 sess_3f75 的分辨率，分别列证据，不要新建任务";
const ASK = "下午你反馈的 480p 那个问题，张三说修好了，让你再测一下。旧会话还是 720P，得新建一个才测得出来。是我直接去测，还是先在群里问问怎么测？自己测会花一点积分。";
const WAYS = ["你直接去测", "先在群里问问"];
/** 同事让复测，派活看了一眼，结果回来那一回合照 steps 念。 */
async function looked(...steps: FauxResponseStep[]) {
  const got = await start(uses(call("job_research", { task: BRIEF })), say(""), ...steps);
  got.world.message("张三", "工作单聊", "480p 那个修好了，麻烦再测一下", "other");
  await got.sim.advance("2027-03-08T20:12");
  got.world.jobs.get("J1")!.finish(true, "旧会话仍是 720P，新建的没验");
  await got.sim.advance("2027-03-08T20:14");
  return got;
}

test("有几条路可走：说一句话让他挑，话和按钮是一条，没有卡、编号和活的交代", async () => {
  const { sim, core, left } = await looked(uses(call("tell_owner", { reply: "choose", about: "复测 480p", text: ASK, choices: WAYS })), say(""));
  expect(sim.said().map(one => one.text)).toEqual([ASK]);
  expect(core().gate.open()).toEqual([]);
  const [card, ...more] = cards();
  expect(more).toEqual([]);
  expect(card).toMatchObject({ kind: "decide", intent: "subject_question", tone: "xuanwu", label: "玄武", headline: ASK });
  expect(card.choices!.map(one => one.label)).toEqual(WAYS);
  expect(card.body).toBeUndefined();
  expect(JSON.stringify(card)).not.toContain("sess_3f75");
  expect(talk()).not.toContain(ASK); // 正摆在按钮上面，不再念第二遍
  expect(web().talk.map(one => one.text)).not.toContain(ASK);
  expect(web().talkCount).toBe(web().talk.length); // 不冒出“还有更早的”
  expect(web().todos[0]).toMatchObject({ asking: true, spoken: true, next: ASK });
  expect(sim.todos()).toMatchObject([{ title: "复测 480p", state: "open" }]);
  expect(left()).toBe(0);
});

test("挑了就算主人吩咐的：替他发的话先摆几秒，不再出一张卡；那句话回到对话里", async () => {
  let picked = "";
  const { sim, core, left } = await looked(
    uses(call("tell_owner", { reply: "choose", about: "复测 480p", text: ASK, choices: WAYS })), say(""),
    context => { picked = textOf(context); return uses(call("send_message", { to: "张三", text: "旧会话还是 720P，要新建一个才测得出来吗？" })); },
    say("去问了。"), say(""),
  );
  const question = subjectsOf(core()).rows.flatMap(row => row.pending)[0];
  core().todos.answer(question.subjectKey, question.version, { choiceId: question.choices![1].id }, "桌宠");
  await core().idle();
  expect(picked).toContain(WAYS[1]);
  expect(picked).toContain(ASK);
  expect(core().gate.row(1)).toMatchObject({ action: "send_message", state: "counting" });
  expect(cards().map(card => card.intent)).toEqual(["countdown"]);
  expect(talk()).toContain(ASK);
  await sim.advance("2027-03-08T20:16");
  expect(sim.effects().map(one => one.args)).toEqual([{ to: "张三", text: "旧会话还是 720P，要新建一个才测得出来吗？" }]);
  expect(left()).toBe(0);
});

test("没挑过的，替主人写的话照旧先给他看", async () => {
  const { sim, core } = await start(uses(call("send_message", { to: "张三", text: "明天见" })), say("写好了"));
  await sim.owner("帮我跟张三约明天");
  expect(core().gate.row(1).state).toBe("card");
});

test("让他挑就要给两三个能挑的；没说让他挑的不能带", async () => {
  const refused: string[] = [];
  const again = (args: Parameters<typeof call>[1]): FauxResponseStep => context => { refused.push(textOf(context)); return uses(call("tell_owner", args)); };
  const { sim, core } = await start(
    uses(call("tell_owner", { reply: "choose", text: ASK })),
    again({ reply: "choose", text: ASK, choices: ["你直接去测"] }),
    again({ reply: "just_fyi", text: ASK, choices: WAYS }),
    context => { refused.push(textOf(context)); return say(""); },
  );
  open!.world.message("张三", "工作单聊", "再测一下", "other");
  await sim.advance("2027-03-08T20:12");
  expect(refused).toHaveLength(3);
  for (const text of refused) expect(text).toContain("choices");
  expect(sim.said()).toEqual([]);
  expect(core().store.all("select 1 from todos")).toEqual([]);
});

test("只剩一条路的：说清楚以前主人看不到，说了以后话在上、要做的在下", async () => {
  let before: AppCard[] | undefined, waiting = -1;
  const said = "张三说测过了，想今天把项目甲 1.2.5 上生产。我看了，测试都过。上吗？";
  await looked(
    uses(call("deploy_production", { project: "项目甲", version: "1.2.5" })),
    () => { before = cards(); waiting = subjectsOf(open!.core()).counts.waiting; return uses(call("tell_owner", { reply: "wants_action", text: said })); },
    say(""),
  );
  expect(before).toEqual([]);
  expect(waiting).toBe(0);
  const [card] = cards();
  expect(card).toMatchObject({ intent: "confirm", tone: "xuanwu", label: "玄武", headline: said });
  expect(card.body).toContain("1.2.5");
  expect(card.source).toBeUndefined();
  expect(JSON.stringify(card)).not.toMatch(/sess_3f75|J1/);
  expect(talk()).not.toContain(said);
  expect(web().waiting[0]).toMatchObject({ kind: "card", said, cause: "" });
  expect(web().talk.map(one => one.text)).not.toContain(said);
});

test("交了动作却没跟主人说是什么事：提醒它一次；还不说也不把活的交代摆出来", async () => {
  let told = "";
  const { left } = await looked(
    uses(call("deploy_production", { project: "项目甲", version: "1.2.5" })), say(""),
    context => { told = textOf(context); return say(""); },
  );
  expect(told).toContain("tell_owner");
  expect(told).toContain("还没跟主人说");
  const [card] = cards();
  expect(card.headline).toContain("1.2.5");
  expect(JSON.stringify(card)).not.toMatch(/sess_3f75|J1/);
  expect(left()).toBe(0);
});

test("别人提的撤不回的事：说的话下面还留着是谁、原话是什么", async () => {
  const { sim, world } = await start(
    uses(call("deploy_production", { project: "项目甲", version: "1.2.5" }), call("tell_owner", { reply: "wants_action", text: "张三要上 1.2.5，上吗？" })), say(""));
  world.message("张三", "工作单聊", "1.2.5 上生产吧", "other");
  await sim.advance("2027-03-08T20:12");
  expect(cards()[0]).toMatchObject({ headline: "张三要上 1.2.5，上吗？", risk: "high" });
  expect(cards()[0].body).toContain("张三：1.2.5 上生产吧");
});
