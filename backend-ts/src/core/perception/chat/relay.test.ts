import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import type { Host } from "../../package.ts";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import { chatBench, type ChatBench, ME, START } from "../../packages/chatBench.ts";
import { chatRelay } from "./relay.ts";

setDefaultTimeout(15000);
let c: ChatBench | undefined;
afterEach(async () => { await c?.close(); c = undefined; });
function line(id: string, self = true): SourceEventLine {
  return { id, type: "event", chat: { key: "direct", type: "direct", label: "聊天" }, is_self: self, sender: { key: self ? ME : "P1", name: "本人" },
    occurred_at: new Date(START).toISOString(), text: "约定", truncated: false, thread_key: "", reply_target: null, hints: {}, url: null };
}

test("R14 主库收到了但插件未标送达时断电，重放不能用后来的人改写原件身份", () => {
  const db = new Database(":memory:");
  try {
    db.run(`create table chats(id integer primary key,key text,type text);
      insert into chats values(1,'direct','direct');
      create table messages(id integer primary key,sender text,name text,body text,chat int,mine int,source text,at int)`);
    const a = line("A"), b = line("B", false), ref = { id: 1, key: "direct", type: "direct" };
    const relay = chatRelay(db, "sample", () => "account", () => true);
    const add = (entry: SourceEventLine) => () => {
      expect(db.inTransaction).toBe(true);
      db.query("insert into messages(sender,name,body,chat,mine,source,at) values(?,?,?,?,?,?,?)")
        .run(entry.sender.key, entry.sender.name, entry.text, 1, +entry.is_self, entry.id, START);
    };
    let disconnected = true;
    const peers: Array<string | null> = [];
    relay.connect({ chatEvent(f) {
      expect(db.inTransaction).toBe(false);
      if (f.nativeId === "A") peers.push(f.recipientKey);
      if (disconnected) throw Error("回音丢失");
      return false;
    } } as Host);
    relay.record(a, ref, START, add(a));
    disconnected = false;
    relay.record(b, ref, START + 1, add(b));
    relay.recover("account", START + 2);
    relay.recover("account", START + 3);
    expect(peers).toEqual([null, null]);
    expect(db.query("select count(*) n from matter_sources where forwarded=1").get()).toEqual({ n: 2 });
    db.run("create trigger crash before insert on matter_sources begin select raise(abort,'断电'); end");
    const third = line("C");
    expect(() => relay.record(third, ref, START + 4, add(third))).toThrow();
    expect(db.query("select 1 from messages where source='C'").get()).toBeNull();
  } finally { db.close(); }
});

test("R16 合批里引用主人的回复时，双方原件都关联到同一封信，身份分开", async () => {
  c = await chatBench({ account: true, quiet: 500 });
  c.direct({ id: "first", text: "几点交" });
  c.direct({ id: "later", text: "收到，明早给你", from: ME, name: "本人" });
  const [mail] = await c.letters(1);
  expect(mail.note).toContain("明早给你");
  expect(c.core.store.all("select s.origin from source_events s join source_inbox i on i.source_id=s.id where i.inbox_id=? order by s.id", mail.id))
    .toEqual([{ origin: "other" }, { origin: "owner" }]);
  expect(c.mails()).toHaveLength(1);
});

test("R07/19 显式换号时拒绝旧会话读写与新号串接，恢复原号再送原来的信", async () => {
  const x = c = await chatBench({ account: true, quiet: 1300 });
  x.direct({ id: "old", text: "旧账号私信" });
  await x.until(() => x.core.store.get("select id from source_events where native_id='old'"));
  const source = x.core.packages.find(p => p.id === "dingtalk")!;
  const path = x.world.at("bin/dws"), script = readFileSync(path, "utf8");
  const switchTo = async (body: string) => {
    const prior = x.world.lines("listens").length;
    writeFileSync(path, body);
    x.world.flag("drop"); await Bun.sleep(100); x.world.flag("drop", false);
    await x.until(() => x.world.lines("listens").length >= prior + 3);
  };
  await switchTo(script.replace('fake-user', 'next-user'));
  x.direct({ id: "other", text: "新账号私信" });
  await Bun.sleep(1650);
  expect(source.now!().rows.join()).toContain("账号");
  expect(x.mails().filter(m => m.who === "other")).toEqual([]);
  expect(x.core.store.get("select id from source_events where native_id='other'")).toBeUndefined();
  expect(source.matterText!("dingtalk","fake-org:fake-user","old")).toBeUndefined();
  expect((await x.read("单聊1")).ok).toBe(false);
  expect((await x.core.actions.get("dingtalk_send")!.run({chat:"单聊1", text:"不能发"}, "A99")).ok).toBe(false);
  expect(x.sent()).toHaveLength(0);
  writeFileSync(x.world.at("live-all-direct"), "");
  await switchTo(script);
  await x.heard("旧账号私信");
  expect(x.mails().filter(m => m.who === "other")).toHaveLength(1);
  expect(source.matterText!("dingtalk","fake-org:fake-user","old")).toBe("旧账号私信");
  x.core.pull("dingtalk");
  expect(source.matterText!("dingtalk","fake-org:fake-user","old")).toBeUndefined();
});

test("R19 已核实的组织账号遇到缺页，不能按短页当作补查成功；重连补齐后只收一次", async () => {
  const x = c = await chatBench({ account: true });
  x.direct({ id: "hello", text: "已读" });
  await x.heard("已读");
  const history = (complete: boolean) => writeFileSync(x.world.at("history-od-zhang"), JSON.stringify({
    complete, hasMore: !complete, failedCount: 0,
    messages: [{ messageId: "lost", conversationId: "cid-zhang", sender: "甲", senderId: "od-zhang", text: "断线新要求", createTime: START + 5000 }],
  }));
  const drop = async () => {
    const prior = x.world.lines("listens").length;
    x.world.flag("drop"); await Bun.sleep(100); x.world.flag("drop", false);
    await x.until(() => x.world.lines("listens").length >= prior + 3);
  };
  const coverage = () => x.core.store.get("select account_key,object_key,gap,covered_through from source_offsets where source='dingtalk'");
  history(false);
  await drop();
  expect(coverage()?.gap).toBeTruthy();
  await x.until(() => x.mails().some(m => m.body.includes("没补全")), 5000);
  expect(x.core.store.get("select id from source_events where native_id='lost'")).toBeUndefined();
  expect(coverage()).toMatchObject({ account_key: "fake-org:fake-user", object_key: "cid-zhang", covered_through: null });
  expect(coverage()?.gap).toBeTruthy();
  x.b.clock.set(START + 2 * 86400_000);
  history(true);
  await drop();
  await x.heard("断线新要求");
  expect(coverage()).toMatchObject({ gap: null, covered_through: x.b.clock.now() });
  expect(x.core.store.all("select account_key from source_events where native_id='lost'")).toEqual([{ account_key: "fake-org:fake-user" }]);
  expect(x.mails().filter(m => m.body.includes("断线新要求"))).toHaveLength(1);
});

test("R07 已核实渠道的账号在旧监听器仍在线时切换，旧批准也不得借新账号发送", async () => {
  const x = c = await chatBench({ account: true });
  await x.card();
  const path = x.world.at("bin/dws"), script = readFileSync(path, "utf8");
  writeFileSync(path, script.replace("fake-user", "other-user"));
  expect(x.core.gate.approve(1)).toBe(true);
  await x.b.settle();
  expect(x.sent()).toEqual([]);
  expect(x.b.state(1)).not.toBe("done");
});

test("R19 迟到的上一代补采不能清除新的断线，原覆盖时间不可倒退或覆盖另一账号", async () => {
  const { chatCoverage } = await import("./coverage.ts");
  const x = c = await chatBench({ account: true });
  x.direct({ id: "known", text: "先看原会话" });
  await x.heard("先看原会话");
  const db = x.core.store;
  const status = () => db.get("select gap,covered_through from source_offsets where source='dingtalk'");
  const first = { account: "fake-org:fake-user", chat: "cid-zhang", from: START, generation: "old", through: null };
  const current = { ...first, generation: "current" };
  const report = (input: Parameters<typeof chatCoverage>[2]) => chatCoverage(db, "dingtalk", input);
  expect(report({ ...first, account: "anonymous" })).toBe(false);
  expect(report(first)).toBe(true);
  expect(report(current)).toBe(true);
  expect(report({ ...first, through: START + 10000 })).toBe(false);
  expect(status()?.gap).toBeTruthy();
  expect(report({ ...current, through: START + 5000 })).toBe(true);
  expect(status()).toEqual({ gap: null, covered_through: START + 5000 });
  expect(report({ ...current, through: START + 3000 })).toBe(false);
  expect(status()?.covered_through).toBe(START + 5000);
});
