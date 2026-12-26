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
