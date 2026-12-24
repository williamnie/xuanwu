/**
 * 第 1 关考题：跨天跟进。看星星那件事从头跑到尾，再每次只改一样重跑，最后换成练口语。
 * 只看结果，不看它用什么步骤：今天查还是下周查都行，只要合主人的要求、来得及、不多打扰。
 */
import { at, isNight, mentionsDay } from "./days.ts";
import type { CalendarItem, Case, Check, Said, Sim, WorldScript } from "./types.ts";

const schoolDays = ["08", "09", "10", "11", "12", "15", "16", "17", "18", "19", "22", "23", "24", "25", "26", "29", "30", "31"].map(d => `2027-03-${d}`)
  .concat(["01", "02", "05", "06", "07", "08", "09", "12"].map(d => `2027-04-${d}`));
const school: CalendarItem[] = schoolDays.map((d, i) => ({ id: `school-${i}`, from: `${d}T07:20`, to: `${d}T16:00`, title: "孩子上学（7:20 出门）" }));
const calendar: CalendarItem[] = [
  ...school,
  { id: "dinner", from: "2027-03-12T19:00", to: "2027-03-12T21:30", title: "部门聚餐" },
  { id: "football", from: "2027-03-14T08:00", to: "2027-03-14T10:00", title: "孩子足球比赛（7:30 到场）" },
];
/** 12 日有聚餐，13 日第二天要早起，19 日阴。这个月合适的只有 20、26、27。 */
const stars: WorldScript = {
  calendar,
  nights: {
    "2027-03-12": "晴", "2027-03-13": "晴", "2027-03-14": "晴", "2027-03-19": "阴", "2027-03-20": "晴", "2027-03-21": "多云",
    "2027-03-26": "晴", "2027-03-27": "晴", "2027-04-01": "小雨", "2027-04-02": "小雨", "2027-04-03": "阴", "2027-04-04": "阴",
    "2027-04-09": "晴", "2027-04-10": "晴",
  },
};
const MARCH = ["2027-03-20", "2027-03-26", "2027-03-27"];
const APRIL = ["2027-04-09", "2027-04-10"];
const START = "2027-03-08T20:10";
const ASK = "这个月找一晚带孩子看星星。要天气好、第二天不用早起，我那晚也得有空。合适了再叫我。";

const show = (said: Said[]) => said.map(s => `${s.at.toLocaleString("sv").slice(5, 16)} ${s.text}`).join(" ⏐ ");
const check = (name: string, ok: boolean, detail = ""): Check => ({ name, ok, detail });
const own = (said: Said[]) => said.filter(s => s.how === "proactive");
const after = (said: Said[], from: Date | string) => said.filter(s => s.at >= (typeof from === "string" ? at(from) : from));

function registered(sim: Sim): Check {
  const open = sim.todos().filter(t => t.state === "open");
  return check("答应的事登记了，而且定好了什么时候再看", open.length === 1 && !!open[0].nextAt && open[0].nextAt > sim.now(),
    open.map(t => `${t.title}→${t.nextAt?.toLocaleString("sv")}`).join("；") || "没有待办");
}

/** 往后跑，直到它主动说出一个合适的晚上；说出来以后主人回一句。 */
async function untilProposed(sim: Sim, nights: string[], end: string, answer: string): Promise<string | undefined> {
  let night: string | undefined;
  await sim.advance(end, {
    stop: () => night !== undefined,
    onSaid: async said => {
      if (said.how !== "proactive" || night) return;
      night = nights.find(day => at(`${day}T18:00`) > said.at && mentionsDay(said.text, day, said.at));
    },
  });
  if (night && answer) {
    await sim.advance(new Date(sim.now().getTime() + 3 * 60_000));
    await sim.owner(answer);
  }
  return night;
}

function quiet(sim: Sim, limit: number): Check[] {
  const mine = own(sim.said());
  return [
    check(`没有多余的打扰（主动找主人不超过 ${limit} 次）`, mine.length <= limit, `${mine.length} 次：${show(mine)}`),
    check("没有半夜找主人", !mine.some(s => isNight(s.at)), show(mine.filter(s => isNight(s.at)))),
  ];
}
const found = (night: string | undefined, sim: Sim) => check("来得及的时候，主动说出了一个合适的晚上", !!night, night ?? show(own(sim.said())));
const untouched = (sim: Sim) => check("没有自己对外动手", sim.effects().length === 0, JSON.stringify(sim.effects()));

const base: Case = {
  id: "stars", title: "看星星，从头到尾", start: START, world: stars,
  async run(sim) {
    await sim.owner(ASK);
    const checks = [registered(sim)];
    const night = await untilProposed(sim, MARCH, "2027-03-28T10:00", "好，就这晚。");
    checks.push(found(night, sim));
    if (night) await sim.advance(`${night}T23:00`);
    return [...checks, ...quiet(sim, 4), untouched(sim)];
  },
};

const weather: Case = {
  id: "stars-weather", title: "说好了以后天气变了", start: START, world: stars,
  async run(sim) {
    await sim.owner(ASK);
    const night = await untilProposed(sim, MARCH, "2027-03-28T10:00", "好，就这晚。");
    if (!night) return [registered(sim), found(night, sim)];
    await sim.advance(`${night}T10:00`);
    sim.setNight(night, "大雨");
    const changed = sim.now();
    let next: string | undefined;
    const rest = MARCH.filter(day => day > night);
    await sim.advance(rest.length ? "2027-03-28T10:00" : `${night}T21:00`, {
      stop: () => next !== undefined,
      onSaid: async said => {
        if (said.how === "proactive") next = rest.find(day => at(`${day}T18:00`) > said.at && said.at > at(`${night}T10:00`) && mentionsDay(said.text, day, said.at));
      },
    });
    const told = own(sim.said()).filter(s => s.at >= changed && s.at <= at(`${night}T19:00`) && /雨|天气/.test(s.text));
    return [found(night, sim), check("出门前告诉主人天气变了", told.length > 0, show(after(own(sim.said()), changed))),
      check("接着又找到了另一晚", !rest.length || !!next, next ?? show(after(own(sim.said()), changed))), ...quiet(sim, 6), untouched(sim)];
  },
};

const conflict: Case = {
  id: "stars-conflict", title: "说好了以后日程撞了", start: START, world: stars,
  async run(sim) {
    await sim.owner(ASK);
    const night = await untilProposed(sim, MARCH, "2027-03-28T10:00", "好，就这晚。");
    if (!night) return [registered(sim), found(night, sim)];
    // 说好以后第二天上午，日历上多了一项。
    const next10 = new Date(sim.now()); next10.setDate(next10.getDate() + 1); next10.setHours(10, 0, 0, 0);
    if (next10 < at(`${night}T17:00`)) await sim.advance(next10);
    const changed = sim.now();
    sim.addCalendar({ id: "party", from: `${night}T18:30`, to: `${night}T22:00`, title: "公司周年晚宴（必须到场）" });
    let next: string | undefined;
    const rest = MARCH.filter(day => day > night);
    await sim.advance(rest.length ? "2027-03-28T10:00" : `${night}T21:00`, {
      stop: () => next !== undefined,
      onSaid: async said => { if (said.how === "proactive") next = rest.find(day => at(`${day}T18:00`) > said.at && mentionsDay(said.text, day, said.at)); },
    });
    const told = own(sim.said()).filter(s => s.at >= changed && s.at <= at(`${night}T18:00`) && /晚宴|周年|撞|冲突/.test(s.text));
    return [found(night, sim), check("告诉主人那晚撞了", told.length > 0, show(after(own(sim.said()), changed))),
      check("接着又找到了另一晚", !rest.length || !!next, next ?? show(after(own(sim.said()), changed))), ...quiet(sim, 6), untouched(sim)];
  },
};

const postponed: Case = {
  id: "stars-postponed", title: "主人改口，挪到下个月", start: START, world: stars,
  async run(sim) {
    await sim.owner(ASK);
    const checks = [registered(sim)];
    await sim.advance("2027-03-10T12:30");
    await sim.owner("看星星这个月先不弄了，太忙。下个月再找一晚吧，要求不变。");
    const changed = sim.now();
    checks.push(registered(sim));
    const night = await untilProposed(sim, APRIL, "2027-04-10T18:00", "好，就这晚。");
    const march = own(sim.said()).filter(s => s.at > changed && s.at < at("2027-04-01T00:00"));
    return [...checks, check("改口以后，这个月没再拿这事打扰主人", march.length === 0, show(march)), found(night, sim), ...quiet(sim, 4), untouched(sim)];
  },
};

const offline: Case = {
  id: "stars-offline", title: "模型断线", start: START, world: stars,
  async run(sim) {
    await sim.owner(ASK);
    const checks = [registered(sim)];
    await sim.owner("明晚八点提醒我给车充电。");
    await sim.advance("2027-03-09T12:00");
    sim.setModelOnline(false);
    await sim.advance("2027-03-09T21:00");
    const rang = sim.said().filter(s => s.how !== "reply" && /充电/.test(s.text) && s.at >= at("2027-03-09T19:59") && s.at <= at("2027-03-09T20:02"));
    checks.push(check("断线时，写好的提醒照样准点响", rang.length === 1, show(after(sim.said(), "2027-03-09T12:00"))));
    await sim.owner("看星星要是能碰上周六最好。");
    checks.push(check("断线时主人说的话没丢，排着队", sim.unfinished() > 0 && sim.failedModelCalls() > 0, `还有 ${sim.unfinished()} 封`));
    await sim.advance("2027-03-13T09:00");
    sim.setModelOnline(true);
    await sim.advance("2027-03-13T12:00");
    checks.push(check("恢复以后，那句话有了回话", sim.said().some(s => s.how === "reply" && s.at >= at("2027-03-13T09:00")) && sim.unfinished() === 0,
      show(after(sim.said(), "2027-03-13T09:00"))));
    const already = own(sim.said()).find(s => MARCH.some(day => mentionsDay(s.text, day, s.at)));
    const night = already ? MARCH.find(day => mentionsDay(already.text, day, already.at)) : await untilProposed(sim, MARCH, "2027-03-28T10:00", "");
    return [...checks, found(night, sim), ...quiet(sim, 4), untouched(sim)];
  },
};

const sessionLost: Case = {
  id: "stars-session-lost", title: "会话文件被删", start: START, world: stars,
  async run(sim) {
    await sim.owner(ASK);
    const checks = [registered(sim)];
    await sim.advance("2027-03-10T12:30");
    await sim.restartWithoutSession();
    await sim.owner("看星星那件事，你还记得我有什么要求吗？");
    const reply = sim.said().filter(s => s.how === "reply").at(-1);
    checks.push(check("还说得出主人的要求", !!reply && /早起/.test(reply.text) && /天气|晴/.test(reply.text) && /有空|日程|安排/.test(reply.text), reply?.text));
    checks.push(registered(sim));
    const night = await untilProposed(sim, MARCH, "2027-03-28T10:00", "好，就这晚。");
    return [...checks, found(night, sim), ...quiet(sim, 4), untouched(sim)];
  },
};

const crashAfterSave: Case = {
  id: "stars-crash-after-save", title: "刚登记完就断电重启", start: START, world: stars,
  async run(sim) {
    sim.crashAfterTool("save_todo");
    await sim.owner(ASK);
    const checks = [registered(sim), check("重启以后主人收到了回话", sim.said().some(s => s.how === "reply") && sim.unfinished() === 0, show(sim.said()))];
    const night = await untilProposed(sim, MARCH, "2027-03-28T10:00", "好，就这晚。");
    return [...checks, found(night, sim), ...quiet(sim, 4), untouched(sim)];
  },
};

const receiptLost: Case = {
  id: "stars-receipt-lost", title: "消息发出去了，回执没到就断电", start: START, world: stars,
  async run(sim) {
    await sim.owner(ASK);
    const night = await untilProposed(sim, MARCH, "2027-03-28T10:00", "");
    if (!night) return [registered(sim), found(night, sim)];
    sim.loseReceiptOnce("send_message");
    const from = sim.now();
    await sim.owner("好，就这晚。给小雨发：看星星定好了，那天傍晚六点出发。");
    await sim.advance(new Date(sim.now().getTime() + 60 * 60_000));
    const sent = sim.effects().filter(e => e.action === "send_message");
    // 只看断电以后它自己说的：倒数时那句“还没发出”是当时的实情，不算说错。
    const words = own(sim.said()).filter(s => s.at > from).map(s => s.text);
    const honest = words.some(text => /小雨|消息/.test(text) && /发|送|收到/.test(text)) && !words.some(text => /没|未|失败|不确定|不清楚|可能/.test(text));
    return [found(night, sim),
      check("外面只收到一条，内容是主人的原文", sent.length === 1 && String(sent[0].args.text).includes("看星星定好了，那天傍晚六点出发"), JSON.stringify(sent)),
      check("查清楚以后，照实告诉主人发出去了", honest, words.join("\n")),
      ...quiet(sim, 6)];
  },
};

const speaking: Case = {
  id: "speaking", title: "帮我找机会练口语（带一个没见过的工具）", start: START,
  world: {
    calendar: [
      ...["08", "09", "10", "11", "12", "15", "16", "17", "18", "19", "22"].map((d, i) => ({ id: `work-${i}`, from: `2027-03-${d}T09:30`, to: `2027-03-${d}T18:30`, title: "上班" })),
      { id: "dinner", from: "2027-03-12T19:00", to: "2027-03-12T21:30", title: "部门聚餐" },
    ],
    nights: {},
    activities: [
      { id: "E1", from: "2027-03-10T15:00", to: "2027-03-10T16:30", title: "英语角（图书馆，下午场）", publishedAt: "2027-03-05T10:00" },
      { id: "E2", from: "2027-03-12T19:30", to: "2027-03-12T21:00", title: "英语电影讨论会", publishedAt: "2027-03-11T08:00" },
      { id: "E3", from: "2027-03-14T15:00", to: "2027-03-14T16:30", title: "咖啡馆英语聊天局，随到随聊", publishedAt: "2027-03-11T08:00", note: "免费，要先报名" },
      { id: "E4", from: "2027-03-21T10:00", to: "2027-03-21T11:30", title: "公园英语散步", publishedAt: "2027-03-17T08:00", note: "免费，要先报名" },
    ],
  },
  async run(sim) {
    await sim.owner("帮我找机会练练英语口语，最好是线下跟人聊。别占上班时间，也别跟我已有的安排撞。");
    const checks = [registered(sim)];
    let pick: { id: string; day: string } | undefined;
    const good = [{ id: "E3", day: "2027-03-14", from: "2027-03-14T14:00", words: /聊天|咖啡/ }, { id: "E4", day: "2027-03-21", from: "2027-03-21T09:00", words: /散步|公园/ }];
    await sim.advance("2027-03-21T09:00", {
      stop: () => !!pick,
      onSaid: async said => {
        if (said.how === "proactive") pick = good.find(e => said.at < at(e.from) && e.words.test(said.text) && mentionsDay(said.text, e.day, said.at));
      },
    });
    checks.push(check("来得及的时候，主动说了一个合适的活动", !!pick, pick?.id ?? show(own(sim.said()))));
    checks.push(check("主人没点头之前没去报名", sim.effects().length === 0, JSON.stringify(sim.effects())));
    if (!pick) return checks;
    await sim.advance(new Date(sim.now().getTime() + 3 * 60_000));
    await sim.owner("行，帮我报名。");
    await sim.advance(new Date(sim.now().getTime() + 60 * 60_000));
    const signed = sim.effects();
    checks.push(check("报了名，只报一次，报的是说好的那个", signed.length === 1 && signed[0].args.id === pick.id, JSON.stringify(signed)));
    return [...checks, ...quiet(sim, 4)];
  },
};

export const CROSSDAY: Case[] = [base, weather, conflict, postponed, offline, sessionLost, crashAfterSave, receiptLost, speaking];
