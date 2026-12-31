import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "./exam/bench.ts";
import { ackUnknown, unknownActions } from "./unknownActions.ts";

let b: Bench;
afterEach(() => b?.dispose());

async function lost(to: string) {
  const turn = await b.turn("other","请回复我",{ name:to }), { core } = b;
  core.gate.request("send_message",{to,text:"只留在原始动作里的正文" + to},turn,{ask:"请确认"});
  const row = core.gate.open().find(g => g.state === "card")!;
  const action = core.actions.get("send_message")!;
  const run = action.run;
  action.run = async (args, id, signal, log) => {
    await run(args,id,signal,log);
    throw Error("模拟回执断开");
  };
  b.end();
  expect(core.gate.approve(row.id)).toBe(true);
  await b.settle(); core.tick();
  action.run = run;
  expect(b.state(row.id)).toBe("unclear");
  return row.id;
}

test("R30 收起重启仍按各自原编号查账；一条迟到确认，另一条无法查实时只问一次", async () => {
  b = await bench();
  const first = await lost("小雨"), second = await lost("小林");
  for (const row of unknownActions(b.core)) ackUnknown(b.core,row.subjectKey,row.version,"folded");
  await b.reboot();
  const checks: string[] = [];
  b.core.actions.get("send_message")!.check = async id => {
    checks.push(id);
    return id === "A"+first ? "done" : "unknown";
  };
  await b.pass(61);
  expect(checks.sort()).toEqual(["A"+first,"A"+second].sort());
  expect(b.state(first)).toBe("done");
  expect(b.core.journal.outcome(first)).toBe("done");
  expect(unknownActions(b.core)).toMatchObject([{ disposition:"folded",ref:"A"+second }]);
  await b.pass(0);
  expect(checks).toHaveLength(2);
  await b.pass(300); await b.pass(1800);
  const [only] = unknownActions(b.core);
  expect(only.disposition).toBe("open");
  expect(only.title).toContain("小林");
  expect(only.title).toMatch(/回执|确认/);
  expect(only.title).not.toContain("正文");
  ackUnknown(b.core,only.subjectKey,only.version,"folded");
  await b.pass(86400);
  expect(unknownActions(b.core)[0].disposition).toBe("folded");
  expect(b.world.effects()).toHaveLength(2);
  expect(b.core.store.all("select * from journal where kind='receipt' and action=?",first)).toHaveLength(1);
});

test("R30 在途核对后手动接手，不假报成功、不再弹问，仍可对账", async () => {
  b = await bench();
  const id = await lost("小雨"), { core } = b;
  const wait = Promise.withResolvers<"unknown">();
  let count = 0;
  core.actions.get("send_message")!.check = () => { count++; return wait.promise; };
  b.clock.set(b.clock.now()+61000); core.tick(); core.tick();
  await Bun.sleep(0);
  const [row] = unknownActions(core);
  ackUnknown(core,row.subjectKey,row.version,"handled");
  wait.resolve("unknown");
  await b.settle();
  expect(count).toBe(1);
  core.actions.get("send_message")!.check = async () => "unknown";
  for (let i=0;i<4;i++) await b.pass(86400);
  expect(unknownActions(core)[0].disposition).toBe("handled");
  expect(core.journal.outcome(id)).toBe("unclear");
  core.actions.get("send_message")!.check = async () => "done";
  await b.pass(86400);
  expect(unknownActions(core)).toHaveLength(0);
  expect(b.world.effects()).toHaveLength(1);
});

test("R30 核对期间同一个动作已有回执，不重复入账或覆盖成功", async () => {
  b = await bench();
  const id = await lost("小林"), { core } = b;
  const wait = Promise.withResolvers<"not_done">();
  let checked = 0;
  core.actions.get("send_message")!.check = () => { checked++; return wait.promise; };
  b.clock.set(b.clock.now()+61000); core.tick(); await Bun.sleep(0);
  core.journal.receipt(id,undefined,{ok:true,text:"先到的真回执"});
  core.store.run("update grants set state='done' where id=?",id);
  wait.resolve("not_done");
  await b.settle();
  expect(checked).toBe(1);
  expect(core.journal.receiptOf(id)).toBe("先到的真回执");
  expect(core.store.all("select * from journal where action=? and kind='receipt'",id)).toHaveLength(1);
});

test("R30 我已处理只接手本人选定的责任，撤销接手可恢复，后台真回执仍能入账", async () => {
  const { buildTools } = await import("./tools.ts");
  const { viewText } = await import("./view.ts");
  b = await bench();
  const { core } = b, db = core.store;
  await b.turn("other","明天几点开会");
  await buildTools(core).find(t => t.name === "draft_reply")!.execute("draft", {
    text:"请确认", reply_text:"明早十点",
  } as never,undefined,undefined,undefined as never);
  b.end();
  core.actions.get("send_message")!.run = async () => { throw Error("回执丢失"); };
  expect(core.gate.approve(1)).toBe(true);
  await b.settle(); core.tick();
  const ack = (reason: "handled" | "open") => {
    const [row] = unknownActions(core);
    ackUnknown(core,row.subjectKey,row.version,reason);
  };
  ack("handled");
  expect(db.get("select state from matter_outbox")?.state).toBe("handled");
  expect(db.get("select progress from matter_obligations")?.progress).toBe("takenOver");
  expect(viewText(core,await b.turn("owner","刚才怎么样了"))).toContain("主人已接手");
  expect(core.journal.outcome(1)).toBe("unclear");
  ack("open");
  expect(db.get("select progress from matter_obligations")?.progress).toBe("pending");
  expect(db.get("select state from matter_outbox")?.state).toBe("unknown");
  ack("handled");
  core.actions.get("send_message")!.check = async () => "done";
  await b.pass(61);
  expect(db.get("select progress from matter_obligations")?.progress).toBe("notified");
  expect(db.get("select state from matter_outbox")?.state).toBe("done");
  expect(b.world.effects()).toHaveLength(0);
});
