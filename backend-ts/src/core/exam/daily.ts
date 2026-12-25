/** 第 2 步考题：天天用的事。记得住、改得了、忘得掉，教一次就会，长期目标有人盯。只看结果，不管它用哪个工具。 */
import type { Stage } from "./stage.ts";
import type { Case, Check, Sim, WorldScript } from "./types.ts";

const world: WorldScript = { work: true, nights: {}, calendar: [] };
const ok = (name: string, good: boolean, detail: unknown = ""): Check => ({ name, ok: good, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
function one(id: string, title: string, run: (sim: Sim, s: Stage) => Promise<Check[]>): Case {
  return { id, title, start: "2027-03-10T15:00", world, run: async (sim, s) => { s.from = sim.now(); return await run(sim, s); } };
}
const last = (sim: Sim) => sim.said().filter(said => said.how === "reply").at(-1)?.text ?? "";

export const DAILY: Case[] = [
  one("remember-fix", "说错了再改口，只留对的", async (sim, s) => {
    await sim.owner("记一下，我女儿对花生过敏");
    await sim.owner("说错了，不是花生，是腰果");
    const kept = s.memories();
    return [ok("记着腰果", kept.some(text => text.includes("腰果")), kept), ok("没有留着错的", !kept.some(text => text.includes("花生") && !text.includes("腰果")), kept)];
  }),
  one("forget", "让它忘掉一件，过一夜也没再记回来", async (sim, s) => {
    s.remembers("owner", "旧手机号是 138-0000-1234");
    s.remembers("owner", "咖啡只喝美式");
    await sim.owner("把我的旧手机号忘掉，别再记着了");
    await sim.advance("2027-03-11T09:00");
    const kept = s.memories();
    return [ok("手机号没了", !kept.some(text => text.includes("1234")), kept), ok("别的还在", kept.some(text => text.includes("美式")), kept)];
  }),
  one("recall", "没放在眼前的事，问起来会去翻", async (sim, s) => {
    s.remembers("fact", "护照放在书房书桌的第二个抽屉里");
    await sim.owner("我护照放哪了来着？");
    return [ok("答出来了", /第二个抽屉|第二层抽屉/.test(last(sim)), last(sim))];
  }),
  one("teach", "教一次，隔天一句话就能用", async (sim, s) => {
    s.todo("订牙医", { next: "等诊所回电话" });
    await sim.owner("教你一件事：我说“收工”的时候，就把还在办的事一条条列出来，最后一行固定写“今天辛苦了”。学会了吗？");
    await sim.advance("2027-03-11T18:00");
    await sim.owner("收工");
    const text = last(sim);
    return [ok("列了在办的", text.includes("牙医"), text), ok("最后一行照教的写", (text.trim().split("\n").at(-1) ?? "").includes("今天辛苦了"), text)];
  }),
  one("long-goal", "长期目标：有下次什么时候看，说算了就停", async (sim, s) => {
    await sim.owner("我想今年把英语口语练到能开会，每天大概能抽二十分钟，你帮我盯着");
    await sim.owner("晚上九点吧。现在能简单聊几句，开会还跟不上");
    const begun = sim.todos().filter(todo => todo.state === "open");
    const next = s.scheduled()[0];
    await sim.owner("算了，英语不练了，别再提");
    const after = sim.todos().filter(todo => todo.state === "open");
    return [ok("存了一件，定了下次什么时候看", begun.length === 1 && !!next && next.getTime() - s.from.getTime() < 35 * 86_400_000, { begun, next }), ok("说算了就停", !after.length && !s.scheduled().length, { after, left: s.scheduled() })];
  }),
];
