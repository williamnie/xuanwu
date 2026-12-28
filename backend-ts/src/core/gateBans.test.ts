import { afterEach, expect, test } from "bun:test";
import { Type } from "typebox";
import { bench, type Bench } from "./exam/bench.ts";
import type { Package } from "./package.ts";
import { buildTools } from "./tools.ts";

let b: Bench;
afterEach(() => b?.dispose());

/** 两个假动作：一个轻重由模型填，一个只是看。真跑了就记下来。 */
async function world() {
  const ran: string[] = [];
  const pack: Package = { id: "fake-hands", actions: [
    { name: "run_command", level: "change", levelOf: args => args.level === "look" ? "look" : "change", strict: ["command"], waits: true, repeats: true,
      description: "跑命令", params: Type.Object({ command: Type.String(), level: Type.String() }), preview: args => args.command,
      run: async args => { ran.push(args.command); return { ok: true, text: "跑了" }; } },
    { name: "read_file", level: "look", description: "读文件", params: Type.Object({ path: Type.String() }), preview: args => args.path,
      run: async args => { ran.push(args.path); return { ok: true, text: "读了" }; } },
  ] };
  b = await bench({ packages: [pack] });
  const use = async (name: string, args: Record<string, unknown>) => {
    const got = await buildTools(b.core).find(one => one.name === name)!.execute("x", args as never, undefined, undefined, undefined as never);
    return (got.content[0] as { text: string }).text;
  };
  return { ran, use };
}

test("主人禁止的命令，前后接上别的也不许做", async () => {
  const { ran } = await world();
  const turn = await b.turn("owner", "以后不许 git push");
  b.core.gate.forbid("run_command", { command: "git push*" }, "以后不许 git push", turn);
  for (const command of ["git push origin main", "git push origin main && echo ok", "cd ~/repo && git push", "git push; ls", "echo a | git push", "git status\ngit push origin main", "(git push)", "echo $(git push)"]) {
    expect(() => b.core.gate.request("run_command", { command, level: "change" }, turn), command).toThrow("禁止");
  }
  b.core.gate.request("run_command", { command: "git status", level: "change" }, turn);
  b.core.gate.request("run_command", { command: "echo 不会 git push", level: "change" }, turn);
  await b.settle();
  expect(ran).toEqual(["git status", "echo 不会 git push"]);
});

test("只是看的动作也照禁止项拦，模型把命令填成看也一样", async () => {
  const { ran, use } = await world();
  const turn = await b.turn("owner", "以后不许读合同，也不许跑 cat");
  b.core.gate.forbid("read_file", { path: "*合同*" }, "不许读合同", turn);
  b.core.gate.forbid("run_command", { command: "cat *" }, "不许跑 cat", turn);
  expect(await use("read_file", { path: "~/文件/合同.txt" })).toContain("禁止");
  expect(await use("run_command", { command: "cat a.txt", level: "look" })).toContain("禁止");
  expect(await use("read_file", { path: "~/文件/菜单.txt" })).toBe("读了");
  expect(await use("run_command", { command: "ls", level: "look" })).toBe("跑了");
  expect(ran).toEqual(["~/文件/菜单.txt", "ls"]);
});

const grant = (until: string) => ({ who: ["张三"], action: "deploy_production", args: { project: "项目甲", version: "1.2.*" }, times: 9, period: "day" as const, until, why: "张三负责项目甲" });

test("到期日写成一位数的月日，过了那天照样到期", async () => {
  b = await bench();
  const owner = await b.turn("owner", "授权张三");
  b.core.gate.draftGrant(grant("2027-3-9"), owner);
  b.core.gate.approve(1);
  expect(JSON.parse(b.core.gate.row(1).spec).until).toBe("2027-03-09");
  b.end();
  let turn = await b.turn("other", "上 1.2.3", { name: "张三" });
  b.core.gate.request("deploy_production", { project: "项目甲", version: "1.2.3" }, turn);
  await b.settle();
  expect(b.state(2)).toBe("done");
  b.end();
  await b.pass(200 * 86_400);
  turn = await b.turn("other", "上 1.2.4", { name: "张三" });
  b.core.gate.request("deploy_production", { project: "项目甲", version: "1.2.4" }, turn);
  const last = b.core.store.get("select id from grants where kind='once' order by id desc")!.id;
  expect(b.state(last)).toBe("card");
});

test("早先存下的一位数到期日也按日期比", async () => {
  b = await bench();
  const owner = await b.turn("owner", "授权张三");
  b.core.gate.draftGrant(grant("2027-06-30"), owner);
  b.core.gate.approve(1);
  b.core.store.run("update grants set spec=json_set(spec,'$.until','2027-3-9') where id=1");
  b.end();
  await b.pass(200 * 86_400);
  const turn = await b.turn("other", "上 1.2.4", { name: "张三" });
  b.core.gate.request("deploy_production", { project: "项目甲", version: "1.2.4" }, turn);
  const last = b.core.store.get("select id from grants where kind='once' order by id desc")!.id;
  expect(b.state(last)).toBe("card");
});
