import { expect, test } from "bun:test";
import { createRemoteNode } from "../db/repositories/nodes.ts";
import { createRouter } from "../http/router.ts";
import { registerDesktopNoticeRoutes } from "../http/app/desktopNoticesApi.ts";
import { NodeHub } from "../nodes/hub.ts";
import type { DesktopNotice, DesktopNoticeOutcome } from "../nodes/desktopNotice.ts";
import { writeUserSchedule } from "../pi/contact/userSchedule.ts";
import { useTestDatabase } from "../testing/harness.ts";
import type { AppCard, AppFeedPage } from "./appContract.ts";
import type { FeedListener } from "./appFeedUpdates.ts";
import { DesktopNotices } from "./desktopNotices.ts";
import { saveSessionNotifyMode } from "./sessionNotifyMode.ts";

const database = useTestDatabase("desktop-notices-");
const NOON = new Date("2026-12-02T04:00:00Z"); // 周三 12:00 上海
const card = (id: string, extra: Partial<AppCard> = {}): AppCard => ({
  schema: "app.card.v1", id, kind: "decide", tone: "wait", label: "要你定 · 任务", subject_ref: { type: "work", id }, headline: `事项 ${id}`,
  risk: "low", secondary: [], updated_at: NOON.toISOString(), ...extra
});
const session = (id: string, extra: Partial<AppCard> = {}) => card(`agent_session:${id}`, {
  subject_ref: { type: "agent_session", id }, label: "codex · 在问你", headline: "升级工具", body: "需要我继续吗？", ...extra
});
const page = (...cards: AppCard[]): AppFeedPage => ({
  contract: "app.v1", items: cards.map(item => ({ type: "card", id: item.id, at: item.updated_at, card: item })),
  status: { waiting: 0, running: 0, queued: 0, todos: 0, state_text: "" }
} as AppFeedPage);

async function fixture() {
  const db = await database(), shown: DesktopNotice[] = [], opened: string[] = [], listeners = new Set<FeedListener>(), clock = { now: NOON }, outcome = { value: "shown" as DesktopNoticeOutcome };
  writeUserSchedule(db, { timezone: "Asia/Shanghai", workdays: [1, 2, 3, 4, 5], work_start: "09:00", work_end: "18:00" });
  const hub = new NodeHub();
  const notices = new DesktopNotices({
    database: db, hub, localUrl: "http://127.0.0.1:3008", now: () => clock.now,
    updates: { subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } },
    local: { status: async () => ({ supported: true, reason: "" }), show: async (notice, webUrl) => { shown.push(notice); opened.push(webUrl); return outcome.value; } }
  });
  return { db, hub, notices, shown, opened, listeners, clock, outcome };
}

test("默认不弹也不订阅；打开后已有的事当作看过，只弹新出现的", async () => {
  const f = await fixture();
  expect(f.listeners.size).toBe(0);
  f.notices.setEnabled("local", true);
  expect(f.listeners.size).toBe(1);
  await f.notices.handle(page(card("a")));
  expect(f.shown).toEqual([]);
  await f.notices.handle(page(card("a"), card("b", { source: "项目群 · dingtalk" })));
  expect(f.shown).toEqual([{ title: "要你定 · 任务", body: "事项 b\n项目群 · dingtalk", path: "/#/inbox", action: "打开" }]);
  await f.notices.handle(page(card("a"), card("b")));
  expect(f.shown).toHaveLength(1);
  f.notices.setEnabled("local", false);
  expect(f.listeners.size).toBe(0);
});

test("会话在问你要弹并直达会话，跑完了不弹；处理后再次问你重新弹；设为不推送就不弹", async () => {
  const f = await fixture();
  f.notices.setEnabled("local", true);
  await f.notices.handle(page());
  await f.notices.handle(page(session("codex:1"), session("codex:2", { kind: "delivered", label: "codex · 跑完了" })));
  expect(f.shown).toEqual([{ title: "codex · 在问你", body: "升级工具\n需要我继续吗？", path: "/#/runs?externalSessionId=codex%3A1", action: "打开" }]);
  await f.notices.handle(page());
  await f.notices.handle(page(session("codex:1")));
  expect(f.shown).toHaveLength(2);
  saveSessionNotifyMode(f.db, "off");
  await f.notices.handle(page(session("codex:3")));
  expect(f.shown).toHaveLength(2);
  // 玄武主动转入的续聊不受桌面会话静默开关影响，跑完也弹通知。
  await f.notices.handle(page(session("codex:4", { kind: "delivered", intent: "linked_continuation", label: "codex · 跑完了", headline: "复核 !280", body: "复核完了，还有一个 P2。" })));
  expect(f.shown).toHaveLength(3);
  expect(f.shown[2]).toEqual({ title: "codex · 跑完了", body: "复核 !280\n复核完了，还有一个 P2。", path: "/#/runs?externalSessionId=codex%3A4", action: "打开" });
});

test("同时冒出几件合成一条；待办写成新记了一条待办", async () => {
  const f = await fixture();
  f.notices.setEnabled("local", true);
  await f.notices.handle(page());
  await f.notices.handle(page(card("todo:1", { intent: "todo", label: "待办" })));
  expect(f.shown[0]).toMatchObject({ title: "新记了一条待办", body: "事项 todo:1" });
  await f.notices.handle(page(card("todo:1", { intent: "todo" }), card("b"), card("c")));
  expect(f.shown[1]).toMatchObject({ title: "有 2 件新的事", body: "要你定 · 任务 · 事项 b\n要你定 · 任务 · 事项 c", path: "/#/inbox" });
});

test("下班时间照样弹：人在电脑前才看得到", async () => {
  const f = await fixture();
  f.clock.now = new Date("2026-12-02T14:00:00Z");
  f.notices.setEnabled("local", true);
  await f.notices.handle(page());
  await f.notices.handle(page(card("night")));
  expect(f.shown.map(item => item.body)).toEqual(["事项 night"]);
});

test("发给打开的在线节点；旧版节点标成需升级，离线的不发", async () => {
  const f = await fixture();
  const desk = createRemoteNode(f.db, { name: "书房" }).node, old = createRemoteNode(f.db, { name: "旧机器" }).node, away = createRemoteNode(f.db, { name: "离线" }).node;
  const sent: unknown[] = [];
  const attach = (id: string, answer: (method: string, params: unknown) => { ok: true; result: unknown } | { ok: false; error: string }) => f.hub.attach(id, {
    close: () => undefined,
    write: frame => {
      const command = JSON.parse(frame.slice(6)) as { id: string; method: string; params: unknown };
      queueMicrotask(() => f.hub.receive(id, [{ type: "res", id: command.id, ...answer(command.method, command.params) }]));
      return true;
    }
  });
  attach(desk.id, (method, params) => { if (method === "desktop.notify") sent.push(params); return { ok: true, result: { supported: true, reason: "" } }; });
  attach(old.id, method => ({ ok: false, error: `unknown method: ${method}` }));
  const router = createRouter();
  registerDesktopNoticeRoutes(router, f.notices);
  const call = (path: string, method = "GET", body?: unknown) => router.handle(new Request(`http://test/api/desktop-notices${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));

  expect((await call(`/${desk.id}`, "PUT", { enabled: true })).status).toBe(200);
  await call(`/${away.id}`, "PUT", { enabled: true });
  const { targets } = await (await call("")).json() as { targets: Array<Record<string, unknown>> };
  // 同一毫秒建的节点按随机 id 排，这里按名字取。
  expect(Object.fromEntries(targets.map(({ name, enabled, supported, reason }) => [name, { enabled, supported, reason }]))).toMatchObject({
    书房: { enabled: true, supported: true, reason: "" },
    旧机器: { enabled: false, supported: false, reason: "outdated" },
    离线: { enabled: true, supported: false, reason: "offline" }
  });
  await f.notices.handle(page());
  await f.notices.handle(page(card("a")));
  expect(sent).toHaveLength(1);
  expect(f.shown).toEqual([]);

  expect((await call(`/${desk.id}/test`, "POST", {})).status).toBe(200);
  expect(sent).toHaveLength(2);
  expect((await call(`/${away.id}/test`, "POST", {})).status).toBe(409);
  expect((await call("/node_missing", "PUT", { enabled: true })).status).toBe(404);
  expect((await call("/local", "PUT", { enabled: "yes" })).status).toBe(400);
});

test("系统没让弹时，试发要说清楚，不能报成功", async () => {
  const f = await fixture();
  f.outcome.value = "asking";
  await expect(f.notices.test("local")).rejects.toThrow("允许");
  f.outcome.value = "denied";
  await expect(f.notices.test("local")).rejects.toThrow("系统设置");
});

test("点通知打开用户平时用的网址，没记过才用默认地址", async () => {
  const f = await fixture();
  const router = createRouter();
  registerDesktopNoticeRoutes(router, f.notices);
  const tryIt = (origin?: string) => router.handle(new Request("http://test/api/desktop-notices/local/test", { method: "POST", body: "{}", headers: origin ? { origin } : {} }));
  await tryIt();
  await tryIt("http://192.168.1.2:3008");
  await tryIt("null");
  expect(f.opened).toEqual(["http://127.0.0.1:3008", "http://192.168.1.2:3008", "http://192.168.1.2:3008"]);
});

test("同一台电脑上的桌宠在线时不弹系统横幅，桌宠离线后照常弹；试发不受影响", async () => {
  const { createDeviceToken, DESKTOP_PET_CLIENT } = await import("../http/app/deviceTokens.ts");
  const db = await database(), shown: DesktopNotice[] = [];
  writeUserSchedule(db, { timezone: "Asia/Shanghai", workdays: [1, 2, 3, 4, 5], work_start: "09:00", work_end: "18:00" });
  const notices = new DesktopNotices({
    database: db, hub: new NodeHub(), localUrl: "http://127.0.0.1:3008", now: () => NOON, localHost: "Mac-mini.local",
    updates: { subscribe: () => () => {} },
    local: { status: async () => ({ supported: true, reason: "" }), show: async notice => { shown.push(notice); return "shown"; } }
  });
  notices.setEnabled("local", true);
  const pet = createDeviceToken(db, "桌宠 · mac-mini.local", "app", "pet-1", { client: DESKTOP_PET_CLIENT, host: "mac-mini.local" });
  const phone = createDeviceToken(db, "手机", "app", "phone-1");
  db.sqlite.run("update app_devices set online_until=? where id in (?,?)", [NOON.getTime() + 60_000, pet.device.id, phone.device.id]);
  await notices.handle(page(card("a")));
  await notices.handle(page(card("a"), card("b")));
  expect(shown).toEqual([]);
  await notices.test("local");
  expect(shown).toHaveLength(1);
  // 桌宠离开（租约过期），只剩手机在线：照常弹。
  db.sqlite.run("update app_devices set online_until=0 where id=?", [pet.device.id]);
  await notices.handle(page(card("a"), card("b"), card("c")));
  expect(shown.map(item => item.body)).toContain("事项 c");
});
