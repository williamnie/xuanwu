import { expect, test } from "bun:test";
import { chatBench, ME } from "../packages/chatBench.ts";
import { bench } from "./bench.ts";
import { viewText } from "../view.ts";

test("R07 原件先到主库，合批逐条关联，追问和暂停不需要等普通消息聚合", async () => {
  const c = await chatBench({ quiet: 1100, account: true });
  try {
    const db = c.core.store;
    c.direct({ id: "msg1", text: "部署" });
    c.direct({ id: "msg2", text: "分支 A 到 DEV" });
    const find = () => db.all("select id,source,native_id,actor_key from source_events");
    await c.until(() => find().length === 2, 950);
    expect(c.mails()).toEqual([]);
    const [mail] = await c.letters(1);
    expect(db.all("select * from source_inbox where inbox_id=?", mail.id)).toHaveLength(2);
    const turn = await c.b.turn("other", mail.body);
    turn.mails = [mail];
    c.core.requester.bindTurn(turn);
    const job = c.core.jobs.reserve("code", "部署 DEV", { byOwner: false, turn: turn.id });
    c.b.end();
    c.direct({ id: "msg3", text: "等等，先别部署" });
    await c.until(() => c.mails().some(m => m.key?.endsWith(":msg3")), 950);
    const next = await c.b.turn("other", "追加");
    next.mails = c.mails().filter(m => m.key?.endsWith(":msg3"));
    expect(c.core.requester.matches(job, next)).toBe(true);
    expect(viewText(c.core, next)).toContain("J" + job);
    expect(db.all("select * from matter_links where entity_type='job'")).toHaveLength(1);
    expect(db.all("select * from matter_events")).toHaveLength(2);
    expect(c.sent()).toEqual([]);
  } finally { await c.close(); }
});

test("R16 主人主动开口照样保留来源，没有旧来信也不当成给玄武的授权", async () => {
  const c = await chatBench({ account: true });
  try {
    c.direct({ id: "first", text: "明早我把结果给你", from: ME });
    const fact = await c.until(() => c.core.store.get("select * from source_events where origin='owner'"));
    expect(fact.direction).toBe("outgoing");
    expect(JSON.stringify(fact)).not.toContain("明早");
    expect(c.core.packages.find(p => p.id === fact.source)?.matterText?.(fact.source, fact.account_key, fact.native_id)).toBe("明早我把结果给你");
    expect(c.mails().some(m => m.who === "owner")).toBe(false);
    expect(c.core.gate.open()).toHaveLength(0);
  } finally { await c.close(); }
});

test("R17 原任务无待办也有稳定关联，只有同一原发件人和渠道能请求暂缓", async () => {
  const lab = await bench();
  try {
    const { core } = lab;
    const turn = await lab.turn("other", "帮我查一下");
    core.requester.bindTurn(turn);
    const id = core.jobs.reserve("research", "调查", { turn: turn.id, byOwner: false });
    core.requester.bindJob(id, { turn: turn.id });
    const jobs = () => core.store.all("select * from matter_links where entity_type='job'");
    expect(jobs()).toHaveLength(1);
    expect(core.requester.matches(id, await lab.turn("other", "等一下", { name: "李四" }))).toBe(false);
    const later = await lab.turn("other", "再查一下");
    expect(core.requester.matches(id, later)).toBe(true);
    expect(viewText(core, later)).toContain("相关事项");
    later.mails[0].channel = "另一个群";
    expect(core.requester.matches(id, later)).toBe(false);
    expect(core.store.all("select * from matter_obligations")).toHaveLength(1);
  } finally { lab.dispose(); }
});

test("R46 外部来信的眼前情况不能带出其他事项和待办正文", async () => {
  const b = await bench();
  try {
    b.todo(true, "隔壁私聊的项目预算");
    const current = await b.turn("other", "你好");
    expect(viewText(b.core, current)).not.toContain("隔壁私聊的项目预算");
    expect(viewText(b.core, await b.turn("owner", "今天忙什么"))).toContain("隔壁私聊的项目预算");
  } finally { b.dispose(); }
});
