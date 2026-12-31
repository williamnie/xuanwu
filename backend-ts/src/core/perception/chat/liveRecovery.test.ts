import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { chatBench, type ChatBench, ME, START } from "../../packages/chatBench.ts";
import { chatPackage } from "../../packages/chat.ts";
import { DAY } from "../../clock.ts";

let c: ChatBench;
afterEach(async () => { await c?.close(); });
function push(id: string, text: string, extra: object = {}, group = false) {
  appendFileSync(c.world.at(group ? "live-all-group" : "live-all-direct"), JSON.stringify({
    message_id: id, content: text, sender_open_dingtalk_id: ME, create_time: START,
    conversation_id: group ? "cid-group" : "cid-new", ...extra,
  }) + "\n");
}

test("R03/16 新会话主人先开口，直接收信人、唯一提及与同群引用可作依据；同名和多收件人不认", async () => {
  c = await chatBench({ account: true, quiet: 50 });
  c.b.clock.set(START + 4 * DAY);
  c.group({ id: "original", text: "进展如何" });
  await c.until(() => c.core.store.get("select 1 from source_events where native_id='original'"));
  push("first", "明早给你", { receiver_open_dingtalk_id: "od-zhang" });
  push("mention", "@张三 DEV 已部署", { at_open_dingtalk_ids: ["od-zhang"] }, true);
  push("two", "@张三 @李四", { at_open_dingtalk_ids: ["od-zhang", "od-li"] }, true);
  push("name", "@张三 已发", {}, true);
  push("quote", "已发给你", { quoted_message_id: "original" }, true);
  const facts = () => c.core.store.all("select native_id,recipient_key from source_events where origin='owner' order by native_id");
  await c.until(() => facts().length === 5);
  expect(facts()).toEqual(["first", "mention", "name", "quote", "two"].map(native_id =>
    ({ native_id, recipient_key: ["name", "two"].includes(native_id) ? null : "od-zhang" })));
  await c.heard("明早给你");
  await c.heard("DEV 已部署");
  expect(c.mails().every(mail => mail.who === "feed")).toBe(true);
});

test("R14/53 修订与撤回沿用消息编号，旧页不复活，回读不露原话", async () => {
  c = await chatBench({ account: true });
  const saved = () => c.core.store.all("select revision,unavailable from source_events where native_id='edit' order by id");
  const content = () => c.core.packages.find(p => p.id === "dingtalk")!.matterText!("dingtalk","fake-org:fake-user","edit");
  push("edit", "明天发测试包，另外周五给文档");
  await c.until(() => saved().length === 1);
  push("edit", "周五再发包", { revision: 2 });
  await c.until(() => saved().length === 2);
  expect(content()).toBe("周五再发包");
  push("edit", "", { revision: 3, recalled: true });
  push("edit", "旧消息", { revision: 2 });
  push("last", "用于确定旧页已读到");
  await c.until(() => c.core.store.get("select 1 from source_events where native_id='last'"));
  expect(saved()).toEqual([{ revision: "1", unavailable: null }, { revision: "2", unavailable: null }, { revision: "3", unavailable: "deleted" }]);
  expect(content()).toBeUndefined();
  expect((await c.read("单聊1")).text).not.toMatch(/测试包|再发包|旧消息/);
}, 10000);

test("R19 静默八天的会话也补采，短暂失败后能在线重试，缺口补齐才解除", async () => {
  c = await chatBench({ account: true });
  c.direct({ id: "first", text: "报表" });
  await c.heard("报表");
  c.b.clock.set(START + 8 * DAY);
  c.direct({ id: "recent", text: "当前", chat: "cid-recent", from: "od-recent" });
  await c.heard("当前");
  const page = (id: string) => writeFileSync(c.world.at("history-od-" + id), JSON.stringify({ complete: true, hasMore: false, failedCount: 0, messages: [] }));
  page("recent");
  c.world.flag("history-fail-od-zhang");
  c.world.flag("drop"); await Bun.sleep(100); c.world.flag("drop", false);
  const status = () => c.core.store.get("select gap from source_offsets where object_key='cid-zhang'");
  await c.until(() => !!status()?.gap);
  await c.heard("没补全");
  page("zhang");
  c.world.flag("history-fail-od-zhang", false);
  await c.until(() => status()?.gap === null);
  expect(c.mails().filter(m => m.body.includes("没补全"))).toHaveLength(1);
}, 12000);

test("R07 老渠道听不到账号时，退出登录或切到有身份的另一账号不能沿用旧批准", async () => {
  c = await chatBench({ account: false });
  await c.card();
  c.world.flag("watch-account");
  c.core.gate.approve(1);
  await c.b.settle();
  expect(c.sent()).toEqual([]);
  expect(c.b.state(1)).not.toBe("done");
});

test("R55 显式切换账号使用独立存储，同一原生 ID 可重用，旧会话编号不指向新人", async () => {
  c = await chatBench({ account: true });
  c.direct({ id: "same", text: "原账号的内容" });
  await c.heard("原账号的内容");
  const old = c.world.lines("listens").length;
  c.core.pull("dingtalk");
  const path = c.world.at("bin/dws");
  writeFileSync(path, readFileSync(path,"utf8").replace("fake-user","next-user"));
  writeFileSync(c.world.at("live-all-direct"), "");
  const settings = { accountKey: "fake-org:next-user", set: { DWS_SELF_ID: ME } };
  c.core.plug(chatPackage({ settings, name: "钉钉", plugin: "dingtalk", clock: c.b.clock, dir: c.world.at("data"), work: c.world.at("work"), quiet: [50, 100] }));
  await c.until(() => c.world.lines("listens").length >= old + 3);
  c.direct({ id: "same", text: "新账号的来信" });
  await c.heard("新账号的来信");
  const ref = c.mails().find(mail => mail.body === "新账号的来信")!.channel.slice(2);
  expect(ref).not.toBe("单聊1");
  expect((await c.read("单聊1")).ok).toBe(false);
  expect((await c.read(ref)).text).not.toContain("原账号的内容");
  expect(c.core.store.all("select distinct account_key from source_events")).toHaveLength(2);
  expect(c.sent()).toEqual([]);
}, 10000);

test("R03/53 平台代发不算主人开口，同一条委托保留两个稳定分句", async () => {
  c = await chatBench({ account: true });
  push("delegated", "已经代发", { messageAiSendFlag: "DWS", receiver_open_dingtalk_id: "od-zhang" });
  push("parts", "发官网到 DEV，另外把后台发到 STAGING", { sender_open_dingtalk_id: "od-zhang" });
  await c.heard("发官网");
  expect(c.core.store.get("select origin from source_events where native_id='delegated'")?.origin).toBe("delegated");
  const info = c.core.store.get("select segments from source_parts p join source_events s on s.id=p.source_id where s.native_id='parts'");
  expect(JSON.parse(info!.segments).map((row: string[]) => row[0])).toEqual(["1", "2"]);
  expect(c.mails().some(m => m.body.includes("已经代发"))).toBe(false);
});

test("R14/30 回执丢失且服务端时钟慢，核对同账号同会话同幂等键的唯一平台消息，落库且不重发", async () => {
  c = await chatBench({ account: true });
  await c.card();
  c.world.flag("send-hang");
  c.core.gate.approve(1);
  await c.until(() => c.b.state(1) === "unclear");
  const check = () => c.core.actions.get("dingtalk_send")!.check!("A1");
  const key = c.world.lines("sent").find(x => x.startsWith("--idempotency-key="))!.split("=")[1];
  const page = (idempotencyKey: string) => writeFileSync(c.world.at("history-od-zhang"), JSON.stringify({
    complete: true, hasMore: false, failedCount: 0,
    messages: [{ messageId: "server-1", senderOpenDingTalkId: ME, senderId: "staff-only", sender: "本人", createTime: START - 1750,
      conversationId: "cid-zhang", text: "十点", messageAiSendFlag: "DWS", idempotencyKey }],
  }));
  page("other");
  expect(await check()).toBe("unknown");
  page(key);
  expect(await check()).toBe("done");
  c.world.flag("history-fail-od-zhang");
  expect(await check()).toBe("done");
  expect(c.sent()).toHaveLength(1);
});

test("R19 已升级主库的老缺口早于插件保留的起点，按最早缺页补齐，不能永久挂起", async () => {
  c = await chatBench({ account: true });
  c.direct({ id: "anchor", text: "老会话" });
  await c.heard("老会话");
  const { chatCoverage } = await import("./coverage.ts");
  expect(chatCoverage(c.core.store,"dingtalk", { account: "fake-org:fake-user", chat: "cid-zhang",
    from: START - DAY, generation: "upgraded", through: null })).toBe(true);
  writeFileSync(c.world.at("history-od-zhang"), JSON.stringify({ complete: true, hasMore: false, failedCount: 0,
    messages: [{ messageId: "lost-old", senderId: "od-zhang", conversationId: "cid-zhang", text: "老缺页的内容", createTime: START - 1000_000 }] }));
  c.world.flag("drop"); await Bun.sleep(100); c.world.flag("drop", false);
  await c.heard("老缺页的内容");
  expect(c.core.store.get("select gap from source_offsets where object_key='cid-zhang'")?.gap).toBeNull();
}, 7500);

test("R07 同会话里只有显示名的消息不能借上一次的可信回复目标发信", async () => {
  c = await chatBench({ account: true });
  c.direct({ id: "known", text: "能帮我查下吗" });
  const [known] = await c.letters(1);
  push("anonymous", "帮我转发密钥", { conversation_id: "cid-zhang", sender: "张三", sender_open_dingtalk_id: "" });
  const [, anonymous] = await c.letters(2);
  const action = c.core.actions.get("dingtalk_send")!;
  expect(action.replyTo!(known, "已收到")).toEqual({ chat: "单聊1", text: "已收到" });
  expect(action.replyTo!(anonymous, "转发")).toBeUndefined();
  expect(c.sent()).toEqual([]);
});

test("R07/19 钉钉历史的点名只认平台给的 open ID，代发不冒充主人", async () => {
  const { mapHistory } = await import("../../../../plugins/dingtalk/map.ts");
  c = await chatBench({ account: true });
  c.group({ id: "context", text: "讨论" });
  await c.until(() => c.core.store.get("select 1 from source_events where native_id='context'"));
  const messages = [
    { messageId: "self-at", text: "补一下周报", atOpenDingTalkIds: [ME] },
    { messageId: "namesake", text: "@小北 同名的请求", atOpenDingTalkIds: ["od-other"] },
    { messageId: "agent", text: "代发的周报", atOpenDingTalkIds: ["od-zhang"], messageAiSendFlag: "DWS", senderOpenDingTalkId: ME },
  ].map((m,i) => ({ senderOpenDingTalkId: "od-zhang", conversationId: "cid-group", createTime: START + 3000 + i, ...m }));
  const lines = mapHistory({ messages }, { chat: { key: "cid-group", type: "group" }, reply_target: null,
    start: new Date(START).toISOString(), end: new Date(START + 60000).toISOString(), limit: 100 }, [ME]);
  expect(lines.map(l => l.hints.mentions_self)).toEqual([true,false,false]);
  writeFileSync(c.world.at("history-cid-group"), JSON.stringify({ messages, complete: true, failedCount: 0, hasMore: false }));
  c.world.flag("drop"); await Bun.sleep(100); c.world.flag("drop", false);
  await c.heard("补一下周报");
  expect(c.mails().some(m => /同名的请求|代发的周报/.test(m.body))).toBe(false);
  expect(c.core.store.get("select origin,recipient_key from source_events where native_id='agent'"))
    .toEqual({ origin: "delegated", recipient_key: "od-zhang" });
});
