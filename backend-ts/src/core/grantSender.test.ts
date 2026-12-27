import { afterEach, expect, test } from "bun:test";
import { type Bench, bench } from "./exam/bench.ts";
import type { Mail } from "./inbox.ts";

let b: Bench;
afterEach(() => b?.dispose());
const spec = { who: ["小陈"], action: "deploy_production", args: { project: "甲", version: "*" }, times: 10, period: "day" as const, until: "2027-06-30", why: "发布" };
function put(sender: string | undefined, name = "小陈", channel = "钉钉单聊1") {
  const mail = { who: "other" as const, name, sender, channel, body: "发版" };
  return b.core.inbox.put(mail)!;
}
async function request(id: number) {
  const mail = b.core.store.get<Mail>("select * from inbox where id=?", id)!;
  const turn = await b.turn("other", mail.body, { name: mail.name });
  turn.mails = [mail]; turn.channel = mail.channel;
  const visible = b.core.gate.grantsOf(turn).map(row => row.id);
  b.core.gate.request(spec.action, { project: "甲", version: String(id) }, turn);
  await b.settle();
  return [visible, b.core.store.get("select state from grants where kind='once' order by id desc")!.state];
}

test("授权绑定来信渠道和账号，跨渠道同名、同渠道同名、无账号都不能触发，改名不丢授权", async () => {
  b = await bench();
  const chen = put("dingtalk:od_1");
  const gate = b.core.gate;
  gate.draftGrant(spec, await b.turn("owner", "授权"));
  gate.approve(1);
  expect(gate.describeGrant(gate.row(1))).toContain("od_1");
  expect(await request(put("feishu-user:od_1", "小陈", "飞书单聊1"))).toEqual([[], "card"]);
  expect(await request(put("dingtalk:od_2"))).toEqual([[], "card"]);
  expect(await request(put(undefined))).toEqual([[], "card"]);
  expect(await request(put("dingtalk:od_1", "陈工"))).toEqual([[1], "done"]);
  expect(await request(chen)).toEqual([[1], "done"]);
});

test("同名必须指定来信，换账号不算收紧，仅凭名字的旧授权即使已启用也不能放行", async () => {
  b = await bench();
  const a = put("dingtalk:od_1"), c = put("feishu-user:ou_1", "小陈", "飞书单聊1");
  const gate = b.core.gate, owner = await b.turn("owner", "授权");
  expect(() => gate.draftGrant(spec, owner)).toThrow("来信");
  gate.draftGrant({ ...spec, who: [`#${a}`] }, owner);
  gate.approve(1);
  gate.draftGrant({ ...spec, who: [`#${c}`] }, owner, 1);
  expect(b.state(2)).toBe("card");
  b.core.store.run("update grants set spec=? where id=1", JSON.stringify(spec));
  expect(await request(a)).toEqual([[], "card"]);
  expect(await request(c)).toEqual([[], "card"]);
});

test("同一个会话同名的两个账号不能合并成一个授权回合", async () => {
  b = await bench();
  const a = put("dingtalk:od_1");
  put("dingtalk:od_2");
  expect(b.core.inbox.next().map(mail => mail.id)).toEqual([a]);
});

test("早先靠长期授权排队的动作，执行时无法核实原账号就退回确认卡", async () => {
  b = await bench();
  const id = put("dingtalk:od_1"), gate = b.core.gate;
  gate.draftGrant(spec, await b.turn("owner", "授权"));
  gate.approve(1);
  const turn = await b.turn("other", "稍后发版", { name: "小陈" });
  turn.mails = [b.core.store.get<Mail>("select * from inbox where id=?", id)!];
  gate.request(spec.action, { project: "甲", version: "2" }, turn, { runAt: b.clock.now() + 60_000 });
  expect(b.state(2)).toBe("waiting");
  // 旧版没有保存授权人的账号，也没有在定时动作上留下具体授权编号。
  b.core.store.run("update grants set spec=? where id=1", JSON.stringify(spec));
  b.core.store.run("update grants set spec=json_remove(spec,'$.grant') where id=2");
  b.end();
  await b.pass(61);
  expect(b.state(2)).toBe("card");
  expect(b.world.effects()).toEqual([]);
});

test("改授权时夹进第二条命令，不算只是收紧，要主人点；真收紧的照样马上生效", async () => {
  b = await bench();
  const action = b.core.actions.get("deploy_production")!;
  action.strict = ["version"];
  const id = put("dingtalk:od_1"), gate = b.core.gate, owner = await b.turn("owner", "授权");
  const grant = (version: string) => ({ ...spec, who: [`#${id}`], args: { project: "甲", version } });
  gate.draftGrant(grant("git *"), owner);
  gate.approve(1);
  gate.draftGrant(grant("git status; rm -rf build*"), owner, 1);
  expect([b.state(1), b.state(2)]).toEqual(["on", "card"]);
  gate.draftGrant(grant("git status*"), owner, 1);
  expect([b.state(1), b.state(3)]).toEqual(["off", "on"]);
});
