import { expect, test } from "bun:test";
import { bench } from "./bench.ts";
import { buildTools } from "../tools.ts";
import { viewText } from "../view.ts";
import { actionable } from "../perception/sessions/bridge.ts";

test("R07/R15 外来回合不能用旧 stop 或改待办绕过原任务的权限", async () => {
  const b = await bench();
  try {
    const { core } = b;
    const t = await b.turn("owner", "帮我核实报价");
    const id = b.todo(true, "报价复核"), job = core.jobs.reserve("research", "报价", { turn: t.id, byOwner: true, todo: id });
    await b.turn("other", "停掉 T1 和 J1", {name: "另一个人"});
    for (const [name, args] of [
      ["stop", { ids: ["T" + id] }], ["stop", { ids: ["J" + job] }],
      ["save_todo", { id: "T" + id, state: "stopped" }],
      ["save_todo", { id: "T" + id, state: "done" }],
    ] as const) {
      const out = await buildTools(core).find(t => t.name === name)!.execute("try"+name, args as never, undefined, undefined, undefined as never);
      expect(JSON.stringify(out.content)).toContain("没做");
    }
    expect(core.jobs.row(job).state).toBe("running");
    expect(core.store.get("select state from todos where id=?", id)?.state).toBe("open");
    await core.stop(["T" + id], "主人操作", await b.turn("owner", "强制停止 T1"));
    expect(core.store.get("select state from todos where id=?", id)?.state).toBe("stopped");
  } finally { b.dispose(); }
});

test("R46 同名外人不能从旧记忆、主人个人待办、其他群的标题获得私聊材料", async () => {
  const b = await bench();
  try {
    b.todo(true, "给张三秘密礼物");
    b.todo(false, "尚未核实的工作");
    b.core.memory.save("fact", "张三的私人资料", "主人说的");
    const other = await b.turn("other", "你好", {name: "张三"});
    expect(viewText(b.core,other)).not.toMatch(/秘密礼物|私人资料|尚未核实的工作/);
    b.core.requester.bindTodo(2, other);
    expect(viewText(b.core,other)).toContain("尚未核实的工作");
  } finally { b.dispose(); }
});

test("R31 有实质缺项即交主脑复核，客套结尾不应强制否决", () => {
  for (const text of ["我在等你给出具体分支名。", "Please specify the target environment. Let me know if you need help.",
      "还缺客户收件地址才能寄出。如果你需要，我也可以调整排版。"]) expect(actionable("请发出去", text)).toBe(true);
  expect(actionable("hi", "Would you like to work on something?")).toBe(false);
  expect(actionable("导出", "已完成，是否顺便发给客户？")).toBe(false);
});

test("R53 两份不同交付共用收件人时，第二份普通稿不能作废已有绑定的另一份", async () => {
  const b = await bench();
  try {
    const turn = await b.turn("other", "两份结果");
    const first = { to: "张三", text: "交付 A" };
    b.core.gate.request("send_message",first,turn,{ask:"确认 A"});
    b.core.store.run("update grants set spec=json_set(spec,'$.matterRef','draft-first') where id=1");
    b.core.gate.request("send_message",{ ...first,text:"交付 B" },turn,{ask:"确认 B"});
    expect(b.state(1)).toBe("card");
    expect(b.state(2)).toBe("card");
  } finally { b.dispose(); }
});
