import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Clock } from "../clock.ts";
import { type Bench, bench } from "../exam/bench.ts";
import { fauxBrain } from "../exam/faux.ts";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import type { Unsorted } from "../sort.ts";
import { chatPackage } from "./chat.ts";
import { readSubjects, writeSubject } from "../subjectRoutes.ts";

const { PATH, HOME } = process.env;
let dir: string, b: Bench | undefined;
const at = (name: string) => join(dir, name);
const read = (name: string) => existsSync(at(name)) ? readFileSync(at(name), "utf8").trim() : "";
const flag = (name: string) => writeFileSync(at(name), "");
const messages = (kind: string, ...messages: object[]) => writeFileSync(at(kind), JSON.stringify({ ok: true, data: { messages, has_more: false } }));
const said = (id: string, content: string, group = false, me = false) => ({
  message_id: id, content, chat_id: group ? "oc_team" : "oc_chen", chat_type: group ? "group" : "p2p",
  chat_name: group ? "项目组" : "小陈", sender: { id: me ? "ou_me" : "ou_chen", name: me ? "本人" : "小陈", sender_type: "user" },
  create_time: String(new Date("2027-03-08T09:59").getTime() + (me ? 1000 : 0)),
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xw-feishu-"));
  process.env.HOME = dir;
  process.env.PATH = dir + ":/usr/bin:/bin";
  for (const kind of ["direct", "mentions", "group", "history"]) messages(kind);
  writeFileSync(at("dws"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(at("lark-cli"), `#!/bin/sh
cd "$HOME" || exit 1
case "$1 $2" in
  "--version "|"config show") exit 0 ;;
  "auth check") [ ! -e logout ] ;;
  "auth status") if [ -e switched ]; then echo '{"identities":{"user":{"openId":"ou_new_account"}}}'; else echo '{"identities":{"user":{"openId":"ou_me"}}}'; fi ;;
  "api GET") echo '{}' ;;
  "im +messages-search")
    case "$*" in
      *--chat-type=p2p*) echo "$*" >> searches; [ -e offline ] && exit 4; cat direct ;;
      *--is-at-me*) cat mentions ;;
      *) cat group ;;
    esac ;;
  "im +chat-messages-list") echo "$*" >> lookups; cat history ;;
  "im +messages-send")
    echo "$*" >> sent
    cat >> body
    [ -e unknown ] && exit 4
    [ -e empty ] && { echo '{"ok":true,"data":{}}'; exit 0; }
    [ -e malformed ] && { echo '{"ok":false,"error":{"message_id":"om_old"}}'; exit 0; }
    echo '{"ok":true,"data":{"message_id":"om_sent"}}' ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
});
afterEach(() => {
  b?.dispose(); b = undefined;
  closeWeb();
  process.env.PATH = PATH; process.env.HOME = HOME;
  rmSync(dir, { recursive: true, force: true });
});
const id = "feishu-user";
const pack = (clock: Clock, quiet = 30) => chatPackage({ plugin: id, name: "飞书", dir, work: dir, clock, quiet: [quiet, Math.max(quiet, 150)], backoff: [100], pollEvery: 120, settings: { set: {} } });
async function until(ok: () => boolean) {
  for (const end = Date.now() + 4000; !ok(); ) {
    if (Date.now() > end) throw new Error(`等不到 ${ok}，${b?.core.packages.find(one => one.id === id)?.now?.().rows}`);
    await Bun.sleep(15);
  }
}

test("飞书没点名的群信仍能确认已跟进的事，换账号后不能补查旧群", async () => {
  messages("group", said("om_group", "之前的群消息", true));
  b = await bench(clock => ({ packages: [pack(clock)] }));
  const rig = b;
  await until(() => rig.core.watches.sources().length > 0);
  const [source] = rig.core.watches.sources(), [actor] = source.actors;
  const turn = await rig.turn("owner", "等项目群小陈确认时间单位，只起草。");
  const todo = rig.core.watches.open({ title: "时间单位", waitingFor: "等时间单位", sourceKeys: [source.key], objectKey: source.objectKey!,
    reportBy: rig.clock.now() + 120_000, finishWhen: "确认后交还草稿", criteria: [
      { id: "unit", label: "时间单位", actorKey: actor.key, accepted: ["确认用秒", "确认用毫秒"] },
    ], ownerStep: { title: "交付说明", day: "2027-03-12" } }, turn);
  rig.end();
  messages("group", { ...said("om_in_watch", "确认用秒", true), create_time: String(rig.clock.now() + 1000) });
  await rig.pass(1);
  await until(() => rig.core.store.get("select who from todos where id=?", todo)?.who === "owner");
  expect(rig.core.store.get("select key from inbox where key like '%om_in_watch%'")).toBeUndefined();
  flag("switched");
  await until(() => rig.core.watches.sources(source.key).length === 0);
  messages("history", { ...said("om_other_account", "确认用毫秒", true), create_time: String(rig.clock.now() + 1000) });
  const owner = { actor: "browser:fixture", current: () => true };
  const detail = await (await readSubjects(rig.core, "subjects", new URL(`http://localhost/api/subjects?key=todo:${todo}&view=watch`), owner)).json();
  await writeSubject(rig.core, { op: "checkNow", subjectKey: `todo:${todo}`, version: detail.version, requestId: "feishu-new-account" }, owner);
  expect(rig.core.store.get("select count(*) n from todo_events where todo=? and applied_at is not null", todo)?.n).toBe(1);
  expect(read("lookups")).toBe("");
  expect(read("sent")).toBe("");
}, 9000);

test("飞书私聊先分拣，草稿点头才往原会话发，结果不明只查不重发", async () => {
  const faux = await fauxBrain([
    fauxAssistantMessage(fauxToolCall("tell_owner", { text: "小陈问时间", reply: "draft", reply_text: "三点" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(""), fauxAssistantMessage(""),
  ]);
  const seen: Unsorted[] = [];
  messages("direct", said("om_q", "几点？"));
  flag("unknown");
  b = await bench(clock => ({ packages: [pack(clock)], brain: faux.brain, sorter: async rows => { seen.push(...rows); return new Map(); } }));
  await until(() => b!.state(1) === "card");
  await b.core.idle();
  expect(seen.map(row => row.body)).toEqual(["几点？"]);
  expect(b.core.gate.row(1).action).toBe("feishu-user_send");
  expect(read("sent")).toBe("");
  b.core.gate.approve(1);
  await until(() => b!.state(1) === "unclear");
  const action = b.core.actions.get("feishu-user_send")!;
  expect(await action.check!("A1")).toBe("unknown");
  messages("history", said("om_sent", "三点", false, true));
  expect(await action.check!("A1")).toBe("unknown");
  const same = { ...said("om_manual", "三点", false, true), create_time: String(b.clock.now() + 1000) };
  messages("history", same);
  await b.core.actions.get("feishu-user_read")!.run({ chat: "单聊1" }, "");
  expect(await action.check!("A1")).toBe("unknown");
  messages("direct", same);
  await until(() => seen.some(row => row.body.includes("主人自己说：三点")));
  expect(await action.check!("A1")).toBe("unknown");
  expect(read("sent").split("\n")).toHaveLength(1);
  expect(read("sent")).toContain("--chat-id=oc_chen");
  expect(read("body")).toBe("三点");
});

test("群里只分拣 @，重复拉取不重复送，主人自己回的也交给分拣", async () => {
  const seen: Unsorted[] = [];
  const ask = said("om_group", "看一下", true);
  messages("mentions", ask);
  messages("group", ask, { ...said("om_bg", "闲聊", true), sender: { id: "ou_other", name: "小王", sender_type: "user" } });
  b = await bench(clock => ({ packages: [pack(clock)], sorter: async rows => { seen.push(...rows); return new Map(); } }));
  await until(() => seen.length > 0);
  messages("group", ask, said("om_self", "我看过了", true, true));
  await until(() => seen.length >= 2);
  expect(seen.map(row => row.body)).toEqual(["看一下", "主人自己说：我看过了"]);
  expect(seen[0].text).toContain("群里@了主人");
  expect(seen[1].text).toContain("是说给对方听的");
  expect(b.core.actions.has("feishu-user_file")).toBe(false);
  expect(b.core.actions.has("feishu-user_person")).toBe(false);
  expect(b.core.packages[0].now!().rows[0]).toContain("连着");
});

test("重开沿用上次成功的游标，断网不推进，恢复时连陌生会话也补收，不用钉钉的逐个翻历史", async () => {
  b = await bench(clock => ({ packages: [pack(clock)] }));
  await until(() => read("searches").split("\n").length >= 2);
  b.core.pull(id);
  const db = new Database(at(id + ".db"));
  const cursor = new Date(Date.now() - 60 * 60_000).toISOString();
  expect(db.query("update meta set value=? where key='cursor'").run(cursor).changes).toBe(1);
  flag("offline");
  const next = pack(b.clock);
  b.core.plug(next);
  await until(() => next.now!().rows[0].includes("没连上"));
  expect(db.query("select value from meta where key='cursor'").get()).toEqual({ value: cursor });
  messages("direct", said("om_lost", "断线时说的"));
  rmSync(at("offline"));
  await until(() => !!b!.core.store.get("select 1 from inbox where body='断线时说的'"));
  const start = /--start=(\S+)/.exec(read("searches").split("\n").at(-1)!)![1];
  expect(Math.abs(Date.parse(start) - Date.parse(cursor) + 300_000)).toBeLessThan(1000);
  expect(db.query("select value from meta where key='cursor'").get()).not.toEqual({ value: cursor });
  expect(read("lookups")).toBe("");
  db.close();
});

test("插件页能同时开关两个渠道，没登录和没装都告诉主人怎么做", async () => {
  flag("logout");
  const web = await openWeb([], dir, true);
  const flip = async (plugin: string, on: boolean) => expect((await web.post("plug", { id: plugin, on })).status).toBe(200);
  writeFileSync(at("settings.json"), JSON.stringify({ chats: { dingtalk: { set: { DWS_SELF_ID: "od_self" } } } }));
  await flip("dingtalk", true);
  await flip(id, true);
  await web.until(s => s.plugins.some(one => one.id === id && one.state.includes("lark-cli auth login")));
  await flip(id, false);
  expect(lab!.core.actions.has("dingtalk_send")).toBe(true);
  expect(lab!.core.actions.has("feishu-user_send")).toBe(false);
  rmSync(at("lark-cli"));
  await flip(id, true);
  await web.until(s => s.plugins.some(one => one.id === id && one.state.includes("npm install -g @larksuite/cli")));
  await flip("dingtalk", false);
  expect(lab!.core.actions.has("feishu-user_send")).toBe(true);
  expect(JSON.parse(read("settings.json")).chats).toMatchObject({ dingtalk: { on: false }, [id]: { on: true } });
}, 15000);

test("轮询前先翻到的新私聊和本人的回话，正式收到时仍要分拣一次", async () => {
  const seen: Unsorted[] = [];
  messages("direct", said("om_first", "在吗"));
  b = await bench(clock => ({ packages: [pack(clock)], sorter: async rows => { seen.push(...rows); return new Map(); } }));
  await until(() => seen.length === 1);
  const question = said("om_next", "现在方便吗"), answer = said("om_reply", "稍等", false, true);
  messages("history", question, answer);
  const history = await b.core.actions.get("feishu-user_read")!.run({ chat: "单聊1" }, "");
  expect(history.text).toContain("现在方便吗");
  expect(seen).toHaveLength(1);
  messages("direct", question, answer);
  await until(() => seen.length === 2);
  expect(seen[1].body).toBe("现在方便吗");
  expect(seen[1].text).toContain("本人发言");
  expect(seen[1].text).not.toContain("已经回了");
  expect(seen[1].text).toContain("稍等");
}, 8000);

async function ready() {
  messages("direct", said("om_1", "在吗"));
  b = await bench(clock => ({ packages: [pack(clock)] }));
  await until(() => !!b!.core.store.get("select 1 from inbox where who='other'"));
  await b.core.idle();
  return b;
}

test("主人说过原文也逐条出卡，不能给飞书代发长期授权，有本次回执才算发出", async () => {
  const rig = await ready(), { gate } = rig.core;
  const owner = await rig.turn("owner", "发三点，再发四点");
  const action = rig.core.actions.get("feishu-user_send")!;
  for (const text of ["三点", "四点"]) gate.request(action.name, { chat: "单聊1", text }, owner);
  expect([rig.state(1), rig.state(2)]).toEqual(["card", "card"]);
  expect(() => gate.draftGrant({ who: ["小陈"], action: action.name, args: { chat: "*", text: "*" },
    times: 2, period: "day", until: "2027-04-01", why: "自动发" }, owner)).toThrow("逐条");
  expect(read("sent")).toBe("");
  gate.approve(1);
  await rig.settle();
  expect(await action.check!("A1")).toBe("done");
  expect(rig.state(2)).toBe("card");
  expect(read("body")).toBe("三点");
});

for (const mode of ["empty", "malformed"]) test(`飞书命令退出成功但回执不可信（${mode}），保持未确认，同一动作不能再次发送`, async () => {
  const rig = await ready(), { gate } = rig.core;
  flag(mode);
  const action = rig.core.actions.get("feishu-user_send")!, args = { chat: "单聊1", text: "好的" };
  gate.request(action.name, args, await rig.turn("other", "在吗"));
  gate.approve(1);
  await rig.settle();
  expect(rig.state(1)).toBe("unclear");
  expect(await action.check!("A1")).toBe("unknown");
  await expect(action.run(args, "A1")).rejects.toThrow();
  expect(read("sent").split("\n")).toHaveLength(1);
});

test("第一轮断线前就留下起点，重开仍从那里补收", async () => {
  flag("offline");
  const start = Date.now();
  b = await bench(clock => ({ packages: [pack(clock)] }));
  await until(() => !!read("searches"));
  b.core.pull(id);
  const db = new Database(at(id + ".db"));
  try {
    const row = db.query("select value from meta where key='cursor'").get() as { value: string } | null;
    expect(row).not.toBeNull();
    expect(Date.parse(row!.value)).toBeGreaterThanOrEqual(start - 60_000);
    expect(Date.parse(row!.value)).toBeLessThanOrEqual(Date.now());
    rmSync(at("offline"));
    messages("direct", said("om_missed", "第一轮"));
    b.core.plug(pack(b.clock));
    await until(() => !!b!.core.store.get("select 1 from inbox where body='第一轮'"));
    const from = read("searches").split("\n").map(line => /--start=(\S+)/.exec(line)?.[1]);
    expect(from[1]).toBe(from[0]);
    expect(Math.abs(Date.parse(from[1]!) - Date.parse(row!.value) + 300_000)).toBeLessThan(1000);
  } finally { db.close(); }
});

test("翻到的后一句不能抢走前一句的去重编号，分批拉到本人的回复也要标明", async () => {
  const rig = await ready();
  const question = said("om_second", "几点"), next = { ...said("om_third", "在哪"), create_time: String(rig.clock.now() - 500) };
  const answer = said("om_answer", "我回过了", false, true);
  messages("direct", answer);
  await until(() => !!rig.core.store.get("select 1 from inbox where body like '%我回过了%'"));
  messages("direct", question, answer);
  await until(() => !!rig.core.store.get("select 1 from inbox where body='几点'"));
  expect(rig.core.store.get("select note from inbox where body='几点'")!.note).toContain("我回过了");
  messages("history", next);
  await rig.core.actions.get("feishu-user_read")!.run({ chat: "单聊1" }, "");
  messages("direct", question, answer, next);
  await until(() => !!rig.core.store.get("select 1 from inbox where body='在哪'"));
  expect(rig.core.store.get("select sender from inbox where body='在哪'")!.sender).toBe("feishu-user:ou_chen");
});

test("正在攒信时翻到后一句，不提前夹带，随后正式收到也不能被去重吞掉", async () => {
  const seen: Unsorted[] = [];
  messages("direct", said("om_a", "第一句"));
  b = await bench(clock => ({ packages: [pack(clock, 600)], sorter: async rows => { seen.push(...rows); return new Map(); } }));
  await until(() => b!.core.packages[0].now!().rows[0] === "连着");
  const later = { ...said("om_b", "第二句"), create_time: String(b.clock.now()) };
  messages("history", later);
  const result = await b.core.actions.get("feishu-user_read")!.run({ chat: "单聊1" }, "");
  expect(result.text).toContain("第二句");
  await until(() => seen.length > 0);
  expect(seen[0].body).toBe("第一句");
  messages("direct", later);
  await until(() => seen.length === 2);
  expect(seen[1].body).toBe("第二句");
});

test("同一条先翻到的历史缺账号，正式收信以核实过的发送账号为准", async () => {
  const rig = await ready();
  const q = said("om_who", "再问一句");
  messages("history", { ...q, sender: { sender_type: "user", name: "同名" } });
  const got = await rig.core.actions.get("feishu-user_read")!.run({ chat: "单聊1" }, "");
  expect(got.text).toContain(q.content);
  messages("direct", q);
  await until(() => !!rig.core.store.get("select 1 from inbox where body=?", q.content));
  expect(rig.core.store.get("select name, sender from inbox where body=?", q.content)).toEqual({ name: "小陈", sender: "feishu-user:ou_chen" });
});

test("R19 已有会话飞书断线，原账号的完整游标跨过断点后才能释放缺页", async () => {
  messages("direct", said("om_before", "断线前"));
  b = await bench(clock => ({ packages: [pack(clock)] }));
  const db = b.core.store;
  const state = () => db.get("select gap from source_offsets where source='feishu-user' and object_key='oc_chen'");
  await until(() => !!db.get("select 1 from inbox where body='断线前'"));
  flag("offline");
  await until(() => !!state()?.gap);
  messages("direct", said("om_after", "补采回来"));
  rmSync(at("offline"));
  await until(() => !!db.get("select 1 from inbox where body='补采回来'"));
  expect(state()).toEqual({ gap: null });
  expect(read("lookups")).toBe("");
});

test("R03/16 飞书首次本人主动单聊须有真人标记，群提及只认平台 ID", async () => {
  messages("direct", { ...said("om_first", "明早给你", false, true), chat_partner: { open_id: "ou_chen", sender_type: "user" } });
  messages("group", { ...said("om_at", "@小陈 已发送报告", true, true), mentions: [{ id: { open_id: "ou_chen" } }] },
    said("om_name", "@小陈 今天见", true, true));
  b = await bench(clock => ({ packages: [pack(clock)] }));
  const db = b.core.store;
  await until(() => !!db.get("select 1 from source_events where native_id='om_name'"));
  expect(db.all("select native_id,recipient_key from source_events order by native_id")).toEqual([
    { native_id: "om_at", recipient_key: "ou_chen" }, { native_id: "om_first", recipient_key: "ou_chen" },
    { native_id: "om_name", recipient_key: null },
  ]);
  await until(() => !!db.get("select 1 from inbox where who='feed' and body like '%明早给你%'"));
});

test("R19 飞书离线两天从旧游标分窗读，搜索缺页不推进也不释放原聊天", async () => {
  const rig = await ready();
  rig.core.pull(id);
  const db = new Database(at(id + ".db"));
  const cursor = new Date(Date.now() - 2 * 86400_000).toISOString();
  const saved = () => db.query("select value from meta where key='cursor'").get();
  try {
    db.query("update meta set value=? where key='cursor'").run(cursor);
    const count = read("searches").split("\n").length;
    writeFileSync(at("direct"), JSON.stringify({ ok: true, data: { messages: [], has_more: true } }));
    const next = pack(rig.clock);
    rig.core.plug(next);
    await until(() => read("searches").split("\n").length > count);
    const first = read("searches").split("\n")[count];
    expect(Date.parse(/--start=(\S+)/.exec(first)![1])).toBeLessThanOrEqual(Date.parse(cursor));
    await until(() => next.now!().rows[0].includes("没连上"));
    expect(saved()).toEqual({ value: cursor });
    messages("direct", said("om_new", "补齐后继续"));
    await until(() => !!rig.core.store.get("select 1 from inbox where body='补齐后继续'"));
    expect(saved()).not.toEqual({ value: cursor });
    expect(rig.core.store.all("select id from source_events where native_id='om_new'")).toHaveLength(1);
  } finally { db.close(); }
}, 12000);
