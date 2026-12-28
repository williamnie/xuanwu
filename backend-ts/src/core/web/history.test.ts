import { afterEach, expect, test } from "bun:test";
import { atHour, dayKey } from "../clock.ts";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import type { State } from "./state.ts";

afterEach(closeWeb);

test("十天五百句，首页只带今天，按日读回不重不漏，同一毫秒也按编号排", async () => {
  const web = await openWeb();
  const { store, clock } = lab!.core;
  const now = clock.now(), ids: number[] = [];
  store.tx(() => {
    for (let d = 9; d >= 0; d--) {
      const at = atHour(now, 0, -d);
      for (let i = 0; i < 50; i++) ids.push(store.insert("conversation", { at, channel: "网页", how: "owner", text: `对话 ${d}-${i}%_` }));
      store.insert("conversation", { at, channel: "主动", how: "proactive", held: 1, text: "对话 未到时间%_" });
    }
  });
  const state = await web.state();
  expect(state.talk.map(line => line.id)).toEqual(ids.slice(-50));
  const { days } = await (await web.get("/api/talk")).json();
  expect(days).toEqual(Array.from({ length: 9 }, (_, i) => ({ day: dayKey(atHour(now, 0, -i - 1)), count: 50 })));
  const read: number[] = [];
  for (const { day } of days.reverse()) {
    const { talk } = await (await web.get("/api/talk?day=" + day)).json() as Pick<State, "talk">;
    read.push(...talk.map(line => line.id));
  }
  expect(read.concat(state.talk.map(line => line.id))).toEqual(ids);
  expect((await web.get("/api/talk?day=2026-02-31")).status).toBe(400);
  const { hits } = await (await web.get("/api/talk?q=" + encodeURIComponent("9-0%_"))).json();
  expect(hits).toMatchObject([{ day: days[0].day, id: ids[0] }]);
  expect((await (await web.get("/api/talk?q=" + encodeURIComponent("未到时间"))).json()).hits).toEqual([]);
});

test("今天超过六十句能补齐，搜索和日期能一直往前翻", async () => {
  const web = await openWeb();
  const { store, clock } = lab!.core;
  const now = clock.now();
  for (let d = 40; d > 0; d--) store.insert("conversation", { at: atHour(now, 0, -d), channel: "网页", how: "owner", text: "旧话" });
  for (let i = 0; i < 75; i++) store.insert("conversation", { at: now, channel: "网页", how: "reply", text: "今天" + i });
  const s = await web.state();
  expect(s.talk).toHaveLength(60);
  expect(s.talk[0].text).toBe("今天15");
  expect(s.talkCount).toBe(75);
  expect((await (await web.get("/api/talk?day=" + dayKey(now))).json()).talk).toHaveLength(75);
  for (const [path, field, key, total] of [["?", "days", "day", 40], ["?q=今天&", "hits", "id", 75]] as const) {
    const seen = new Set();
    let before = "";
    do {
      const page = await (await web.get("/api/talk" + path + "before=" + before)).json();
      for (const item of page[field]) {
        expect(seen.has(item[key])).toBe(false);
        seen.add(item[key]);
      }
      before = page.more ? page[field].at(-1)[key] : "";
    } while (before);
    expect(seen.size).toBe(total);
  }
});

test("连着主动说才成组，等点的卡、倒计时、出错和要主人办的长话都不折叠", async () => {
  const web = await openWeb();
  const { store, clock } = lab!.core;
  const at = clock.now(), long = "详情\n".repeat(10);
  for (const [turn, state] of [[1, "card"], [2, "counting"]] as const) {
    store.insert("grants", { kind: "once", action: "deploy_production", args: '{"project":"项目甲","version":"1"}', state,
      cause: JSON.stringify({ turn, name: "张三", words: "上生产" }), created_at: at, updated_at: at, latest_at: at + 60000 });
  }
  store.insert("todos", { title: "签收材料", want: "交回执", by_owner: 1, by_name: "主人", next_kind: "ask_owner", created_at: at, updated_at: at });
  store.insert("conversation", { turn: 10, how: "proactive", text: long, at, channel: "主动", did: '["记下待办 T1 签收材料：签字后交回执"]' });
  for (const [turn, how, text] of [
    [1, "proactive", "上生产吗" + long], [2, "reply", long], [3, "system", "模型出错了" + long],
    [4, "proactive", "请你确认时间" + long], [5, "proactive", "来了"], [6, "proactive", "到了"],
    [7, "owner", "知道了"], [8, "proactive", "走了"], [9, "reply", long],
  ] as const) store.insert("conversation", { turn, how, text, at, channel: "网页" });
  const s = await web.state();
  expect(s.waiting.map(item => item.kind)).toEqual(["card", "countdown"]);
  const { batches, canFold } = await import("./talk.ts");
  expect(s.waiting[0].said).toBe("上生产吗" + long); // 正摆在按钮上面，对话里先不重复
  expect(canFold(s.talk[0])).toBe(false);
  expect(batches(s.talk).map(batch => batch.map(line => line.id))).toEqual([[1], [3], [4], [5], [6, 7], [8], [9], [10]]);
  expect(s.talk.slice(1, 4).map(canFold)).toEqual([false, false, false]);
  expect(canFold(s.talk.at(-1)!)).toBe(true);
});
