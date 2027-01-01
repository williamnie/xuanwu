import { afterEach, expect, test } from "bun:test";
import type { Bench } from "../exam/bench.ts";
import { chatDesk } from "../exam/chatDesk.ts";
import type { ChatFact } from "./contracts.ts";
import { answeredQuestionHints } from "./answeredQuestion.ts";

let b: Bench;
afterEach(() => b?.dispose());
const me = { origin: "owner" as const };

/** 同一单聊里：排查的事还开着，对方另问要不要语音，主脑替他摆了一道选择题。 */
async function scene(options: { request?: string; text?: string; choices?: string[]; about?: string } = {}) {
  const x = await chatDesk(); b = x.b;
  const { db } = x, quote = (id: number) => {
    const row = db.get("select * from source_events where id=?", id)!;
    return { source: row.source, accountKey: row.account_key, kind: "chat", nativeId: row.native_id, revision: row.revision } as ChatFact["replyTo"];
  };
  const { ids: [fault] } = await x.receive(["导出页面一直卡住"]);
  await x.track(fault, "排查导出卡住"); await x.save("排查导出卡住", { sourceId: fault });
  const { ids: [earlier] } = await x.receive(["最后有提示吗"], me);
  const { ids: [ask] } = await x.receive([options.request ?? "你还在修问题，还是先语音聊一下？"]);
  await x.track(ask, "确认沟通方式");
  const row = db.get("select lower(hex(o.matter_id)) mid,o.id from matter_obligations o where o.request_id=?", ask)!, oid = String(row.id), matterId = "matter:v1:" + row.mid;
  const asked = await x.use("tell_owner", { reply: "choose", text: options.text ?? "甲问你是接着修，还是先语音聊一下？", choices: options.choices ?? ["先语音聊", "先修问题"], about: options.about ?? "沟通方式", sourceId: ask, obligationId: oid });
  expect(asked).not.toContain("没做");
  const card = () => db.get("select id,state,next_kind,by_owner from todos where id=(select max(id) from todos)")!;
  expect(card()).toMatchObject({ state: "open", next_kind: "ask_owner" });
  const say = async (text: string, extra: Partial<ChatFact> = me) => { const got = await x.receive([text], extra); return { ...got, id: got.ids[0] }; };
  const respond = (sourceId: number, more = {}) => x.use("update_matter", { operation: "respond", sourceId, matterId, rev: 1, obligationId: oid, reason: "主人已在原单聊回了", ...more });
  const rest = () => ({ fault: x.all("select * from todos where id=1"), faultMatter: x.all(`select * from matters where lower(hex(id))<>'${row.mid}'`), grants: x.all("select * from grants"), jobs: x.all("select * from jobs"), said: x.all("select * from inbox where who='owner' or key like 'answer/%'") });
  const progress = () => db.get("select progress from matter_obligations where id=?", oid)!.progress;
  return { ...x, fault, earlier, ask, oid, matterId, card, say, respond, rest, progress, quote };
}

test("主人在原单聊答应语音，主脑只记回应、漏带问题编号，问卡也收起来；排查的事和审批都不动", async () => {
  const x = await scene();
  await x.say("并没有", { replyTo: x.quote(x.earlier) });
  const before = x.rest(), reply = await x.say("行，等我找个耳机");
  expect(await x.respond(reply.id)).not.toContain("没做");
  expect(x.card()).toMatchObject({ state: "open", next_kind: "wait_for", by_owner: 0 });
  expect(x.progress()).toBe("responded");
  expect(x.rest()).toEqual(before);
  expect(x.all("select * from journal where kind='mark' and text like 'external-answer:%'")).toHaveLength(1);
  // 后面再应一声，不会重开，也不会再收一次。
  const again = await x.say("好，来吧");
  expect(answeredQuestionHints(x.core, again.turn)).toEqual([]);
  expect(await x.respond(again.id)).not.toContain("没做");
  expect(x.card()).toMatchObject({ next_kind: "wait_for" });
  expect(x.all("select * from journal where kind='mark' and text like 'external-answer:%'")).toHaveLength(1);
});

test("先只说去准备、后来才答应的，答应那句记回应时收起", async () => {
  const x = await scene();
  const ready = await x.say("等我一下");
  await x.respond(ready.id);
  expect(x.card()).toMatchObject({ next_kind: "ask_owner" }); b.dispose();
  const y = await scene();
  const wait = await y.say("好，我先找个设备");
  await y.respond(wait.id);
  expect(y.card()).toMatchObject({ next_kind: "ask_owner" });
  const yes = await y.say("好，来吧");
  expect(await y.respond(yes.id)).not.toContain("没做");
  expect(y.card()).toMatchObject({ next_kind: "wait_for" });
});

for (const text of ["行，等我找个耳机哈", "好，我去戴下耳机呀", "好的，我拿个耳机哦～", "可以，我先连一下耳麦啦", "ok，我戴上耳机就来哈", "好，来吧呀", "现在语音吧哈"])
  test("句末带语气词的答应也算：" + text, async () => {
    const x = await scene(), before = x.rest();
    if (text.includes("来吧")) await x.say("好，我先找个设备哈");
    expect(await x.respond((await x.say(text)).id)).not.toContain("没做");
    expect(x.card()).toMatchObject({ state: "open", next_kind: "wait_for" });
    expect(x.rest()).toEqual(before);
  });

for (const text of ["行哈", "好呀", "行，等我找个耳机吗", "行，等我找个耳机吧？", "行，我找个设备哈", "不行哈，耳机坏了", "先不聊了哈", "行，等我找个耳机哈，先把线上发了", "收到", "行", "我找个耳机", "等我找个耳机再说", "行，等我找个耳机，顺便把权限给你", "行，等我找个耳机，先把线上发了", "不行，耳机坏了", "行，等我找个文件", "耳机在哪？"])
  test("含糊、拒绝、夹着别的事的话不收问卡：" + text, async () => {
    const x = await scene(), before = x.rest(), reply = await x.say(text);
    await x.respond(reply.id);
    expect(x.card()).toMatchObject({ next_kind: "ask_owner" });
    expect(x.rest()).toEqual(before);
  });

test("不是沟通问题、对方中途改了主意、换了会话或改记别的，都留着问卡", async () => {
  const pay = await scene({ request: "先语音聊，还是直接付款？", text: "甲问先聊还是付款？", choices: ["先语音聊", "直接付款"] });
  await pay.respond((await pay.say("行，等我找个耳机")).id);
  expect(pay.card()).toMatchObject({ next_kind: "ask_owner" }); b.dispose();

  const changed = await scene();
  await changed.say("算了先别聊，帮我看看付款");
  await changed.respond((await changed.say("行，等我找个耳机")).id);
  expect(changed.card()).toMatchObject({ next_kind: "ask_owner" }); b.dispose();

  const elsewhere = await scene();
  await elsewhere.respond((await elsewhere.say("行，等我找个耳机", { ...me, chatKey: "other" })).id);
  expect(elsewhere.card()).toMatchObject({ next_kind: "ask_owner" }); b.dispose();

  const x = await scene(), reply = await x.say("行，等我找个耳机");
  const other = x.db.get("select lower(hex(matter_id)) mid,id from matter_obligations where request_id=?", x.fault)!;
  await x.respond(reply.id, { matterId: "matter:v1:" + other.mid, obligationId: other.id });
  expect(x.card()).toMatchObject({ next_kind: "ask_owner" });
  // 拿主人这句去结单、改待办，仍然不行。
  expect(await x.use("save_todo", { id: "T" + x.card().id, sourceId: reply.id, state: "done" })).toContain("没做");
  expect(await x.respond(reply.id, { operation: "resolve" })).toContain("没做");
  expect(x.card()).toMatchObject({ state: "open", next_kind: "ask_owner" });
});
