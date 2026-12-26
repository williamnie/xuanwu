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

const { PATH, HOME } = process.env;
let dir: string, b: Bench | undefined;
const at = (name: string) => join(dir, name);
const read = (name: string) => existsSync(at(name)) ? readFileSync(at(name), "utf8").trim() : "";
const flag = (name: string) => writeFileSync(at(name), "");
const messages = (kind: string, ...messages: object[]) => writeFileSync(at(kind), JSON.stringify({ ok: true, data: { messages } }));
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
  "auth status") echo '{"identities":{"user":{"openId":"ou_me"}}}' ;;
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
const pack = (clock: Clock) => chatPackage({ plugin: id, name: "飞书", dir, work: dir, clock, quiet: [30, 150], backoff: [100], pollEvery: 120, settings: { set: {} } });
async function until(ok: () => boolean) {
  for (const end = Date.now() + 4000; !ok(); ) {
    if (Date.now() > end) throw new Error(`等不到 ${ok}，${b?.core.packages.find(one => one.id === id)?.now?.().rows}`);
    await Bun.sleep(15);
  }
}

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
  expect(await action.check!("A1")).toBe("done");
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
  expect(seen[1].text).toContain("主人看到后自己已经回了他");
  expect(seen[1].text).toContain("稍等");
}, 8000);
