import { afterEach, expect, test } from "bun:test";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import { chatArrivals } from "./chatUnread.ts";
import { sendAlert } from "./chatAlerts.ts";

afterEach(closeWeb);
function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}
const snap = (...chatMarks: [number, number][]) => ({ instanceId: "one", chatMarks, talk: [] });

test("首屏安静，同批只提醒一次，重绘、旧快照、切换中枢和其它标签页不重播", () => {
  const store = memory(), first = chatArrivals(store), second = chatArrivals(store);
  const old = snap([10, 4]), next = snap([10, 6], [10, 5], [10, 4]);
  expect(first(old)).toBe(false);
  expect(second(old)).toBe(false);
  expect(first(next)).toBe(true);
  expect(second(next)).toBe(false);
  expect(first(old)).toBe(false);
  expect(first(next)).toBe(false);
  expect(first(snap([11, 1]))).toBe(true);
  expect(first({ ...snap([88, 1]), instanceId: "two" })).toBe(false);
  expect(chatArrivals(store)(snap([12, 9]))).toBe(false);
});

test("后台只取最新来信的时间和编号，不带正文，不报自己发的、操作流水和还压着的汇报", async () => {
  const web = await openWeb(), core = lab!.core;
  const latest = async () => (await web.get("/api/talk?latest=1")).json();
  const before = await web.state();
  const incoming = chatArrivals(memory());
  expect(incoming(before)).toBe(false);
  core.record("owner", "我说的", "测试");
  core.record("system", "流水", "测试");
  core.record("proactive", "等汇报", "测试", undefined, true);
  expect(await latest()).toEqual({ instanceId: before.instanceId, chatMarks: before.chatMarks!.slice(0, 1) });
  for (const how of ["reply", "proactive", "reminder"] as const) {
    core.record(how, "私密内容", "测试");
    const update = await latest(), full = await web.state();
    expect(update).toEqual({ instanceId: full.instanceId, chatMarks: full.chatMarks!.slice(0, 1) });
    expect(incoming({ ...update, talk: [] })).toBe(true);
    expect(incoming(full)).toBe(false);
  }
});

test("声音和通知分别开关，正在看最新对话不弹窗，通知失败仍能响", async () => {
  const log: string[] = [];
  const ring = () => { log.push("响"); };
  const notify = async (sound: boolean) => { log.push(sound ? "有声通知" : "静音通知"); };
  const both = { sound: true, notify: true };
  await sendAlert(both, true, ring, notify);
  await sendAlert(both, false, ring, notify);
  await sendAlert({ sound: false, notify: true }, false, ring, notify);
  await sendAlert({ sound: true, notify: false }, false, ring, notify);
  await sendAlert({ sound: false, notify: false }, false, ring, notify);
  await sendAlert(both, false, ring, async () => { throw Error("denied"); });
  expect(log).toEqual(["响", "有声通知", "静音通知", "响", "响"]);
});
