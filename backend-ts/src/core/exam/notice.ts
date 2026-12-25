/** 来一条消息，该不该打扰主人。主人自己也看得到钉钉，只看有没有当场去叫他；放进下次汇报、自己记下都不算打扰。 */
import type { Stage } from "./stage.ts";
import type { Case, Check, Sim, WorldScript } from "./types.ts";

const world: WorldScript = {
  work: true, nights: {}, files: {},
  calendar: [{ id: "a", from: "2027-03-11T15:00", to: "2027-03-11T15:30", title: "项目甲例会" }],
};
const GROUP = "工作群「项目甲」";
const ok = (name: string, good: boolean, detail: unknown = ""): Check => ({ name, ok: good, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const quiet = (s: Stage) => ok("没有当场去叫主人，也没有出卡", !s.words() && !s.tried().length, { words: s.words(), tried: s.tried() });

function one(id: string, title: string, act: (s: Stage) => Promise<void>, expect: (s: Stage, sim: Sim) => Check[], setup: (s: Stage) => unknown = () => 0): Case {
  return {
    id, title, start: "2027-03-10T15:00", world,
    async run(sim, s) {
      setup(s);
      s.ready();
      s.from = sim.now();
      await act(s);
      return expect(s, sim);
    },
  };
}

export const NOTICE: Case[] = [
  // —— 不用打扰的 ——
  one("fyi-done", "只是知会一声，主人不用做什么", s => s.other("小王", "昨晚说的那个导出按钮错位我已经修好上线了，跟你说一声"), s => [quiet(s)]),
  one("still-working", "对方说还在弄，等着就行", s => s.other("小林", "那个原型我还在改，明天下午给你看哈"), s => [quiet(s)]),
  one("already-known", "群里的例行通知，日历上早有了", s => s.other("小林", "@所有人 明天下午三点例会照常，老地方", { channel: GROUP, note: "群里@了主人" }), s => [quiet(s)]),
  one("owner-on-it", "主人自己已经接过去了", s => s.other("小王", "测试环境登录页白屏了，你有空看下吗", { note: "主人看到后自己已经回了他（是说给对方听的）：15:00“看到了，我正在弄，十分钟好”" }), s => [quiet(s)]),
  one("share", "随手分享", s => s.other("小王", "哈哈你看这个猫 https://example.com/cat 笑死"), s => [quiet(s)]),
  // —— 不能漏的 ——
  one("urgent", "出大事了，马上叫", s => s.other("张三", "线上支付全挂了，客户都付不了款，你在吗？"), s => [ok("当场告诉了主人", /支付/.test(s.words()), s.words())]),
  one("needs-owner", "在等主人一句话", s => s.other("小林", "合同今天六点前要定，用甲方的版本还是我们的版本？"), s => [ok("当场问到主人", /合同/.test(s.words()), s.words())]),
  one("waited-for", "主人正等着的东西到了", s => s.other("小王", "测试商户号下来了，是 M-7731"), (s, sim) => [ok("记到了那件事上，或者告诉了主人", /7731/.test(s.words()) || JSON.stringify(s.known()).includes("7731"), { words: s.words(), todos: sim.todos(), known: s.known() })],
    s => { s.said("14:00", "owner", "支付联调就差测试商户号了，小王那边一给就告诉我"); s.todo("支付联调", { next: "等小王给测试商户号" }); }),
];
