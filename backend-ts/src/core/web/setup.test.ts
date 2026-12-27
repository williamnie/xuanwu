import { afterEach, expect, test } from "bun:test";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { closeWeb, openWeb } from "../exam/web.ts";
import { type AccountId, Setup, type SetupDeps } from "./setup.ts";

/** 考题：引导里装工具、登录消息账号、认出本人。程序和账号都是假的，什么都不真装、不真登。 */
afterEach(closeWeb);
const LINK = "https://login.example.com/device?code=ABCD";
const line = (text: string, key = "me-1", name = "小北") => ({ type: "event", text, sender: { key, name } }) as unknown as SourceEventLine;

function make(more: Partial<SetupDeps> = {}) {
  const have = new Map<string, string>([["codex", "0.99.0"]]), ran: string[] = [], log: string[] = [];
  let hear: ((line: SourceEventLine) => void) | undefined, finish: ((ok: boolean) => void) | undefined, signed = false, npm = true;
  const setup = new Setup({
    changed: () => log.push("changed"), refresh: async () => { log.push("refresh"); }, npm: () => npm,
    check: async id => have.has(id) ? { version: have.get(id)!, reason: "" } : { version: "", reason: "missing" },
    install: async (id, say) => { ran.push(id); say("下载中"); await Bun.sleep(5); if (id === "herdr") return "网断了"; have.set(id, "1.0.0"); return ""; },
    signedIn: async () => signed,
    login: (_id, say) => { say(`打开 ${LINK}\n设备码 ABCD`); let over!: (why: string) => void; const done = new Promise<string>(yes => { over = yes; }); finish = ok => { signed = ok; over(ok ? "" : "过期了"); }; return { done, stop: () => { log.push("login stop"); over("停了"); } }; },
    listen: on => { hear = on; log.push("listen"); return { gone: new Promise(() => {}), stop: async () => { hear = undefined; log.push("unlisten"); } }; },
    self: () => "", ...more,
  });
  const until = async (good: () => unknown) => { for (let i = 0; i < 400; i++) { if (good()) return; await Bun.sleep(5); } throw new Error("等不到 " + JSON.stringify(setup.view())); };
  const account = (id: AccountId = "dingtalk") => setup.view().accounts[id]!;
  const tool = (id: string) => setup.view().tools!.find(one => one.id === id)!;
  return { setup, have, ran, log, until, account, tool, hear: (one: SourceEventLine) => hear?.(one), listening: () => !!hear, finish: (ok: boolean) => finish!(ok), sign: () => { signed = true; }, noNpm: () => { npm = false; } };
}

test("工具：没看过之前不说有没有；看了分得清装好的和没装的", async () => {
  const one = make();
  expect(one.setup.view().tools).toBeUndefined();
  await one.setup.look();
  expect(one.setup.view().tools!.map(row => row.id)).toEqual(["codex", "claude", "herdr", "dws", "lark-cli"]);
  expect(one.tool("codex")).toMatchObject({ ready: true, version: "0.99.0" });
  expect(one.tool("claude")).toMatchObject({ ready: false, version: "" });
});

test("点一下就装，连点两下只装一次，装完重新认一遍；不在单子上的不装", async () => {
  const one = make();
  await one.setup.look();
  one.setup.install("claude");
  one.setup.install("claude");
  expect(one.tool("claude").state).toBe("running");
  await one.until(() => one.tool("claude").ready);
  expect(one.ran).toEqual(["claude"]);
  expect(one.log).toContain("refresh");
  expect(one.tool("claude").state).toBeUndefined();
  for (const id of ["rm", "constructor", "codex"]) expect(() => one.setup.install(id)).toThrow();
});

test("没装成说原因，能再点；要靠 npm 的，没有 npm 就先说清楚，不去装", async () => {
  const one = make();
  await one.setup.look();
  one.setup.install("herdr");
  await one.until(() => one.tool("herdr").state === "failed");
  expect(one.tool("herdr").output).toContain("网断了");
  one.setup.install("herdr");
  expect(one.ran).toEqual(["herdr", "herdr"]);
  one.noNpm();
  await one.setup.look();
  expect(one.tool("claude").needsNode).toBe(true);
  expect(() => one.setup.install("claude")).toThrow("Node");
});

test("钉钉：先登录，再让主人发一句带码的话，收到那句才认出是谁", async () => {
  const one = make();
  one.have.set("dws", "1.0.0");
  await one.setup.signIn("dingtalk");
  expect(one.account()).toMatchObject({ step: "login", link: LINK });
  one.finish(true);
  await one.until(() => one.account().step === "code" && one.listening());
  const { code } = one.account();
  expect(code).toMatch(/\d{6}/);
  one.hear(line("在吗", "other-1", "张三"));
  one.hear(line(code!, "name:小北"));
  expect(one.account().step).toBe("code");
  one.hear(line(`${code} `));
  await one.until(() => one.account().step === "found");
  expect(one.account()).toMatchObject({ self: "me-1", name: "小北" });
  expect(one.log).toContain("unlisten");
  expect(one.account().code).toBeUndefined();
});

test("别人先看到码再抄一句也没用：只认第一个发出来的人", async () => {
  const one = make();
  one.have.set("dws", "1.0.0");
  one.sign();
  await one.setup.signIn("dingtalk");
  await one.until(() => one.listening());
  const { code } = one.account();
  one.hear(line(code!));
  one.hear(line(code!, "other-1", "张三"));
  await one.until(() => one.account().step === "found");
  expect(one.account().self).toBe("me-1");
});

test("登过的不再登，认过的不再问；飞书登好就能接，不用发码", async () => {
  const known = make({ self: id => id === "dingtalk" ? "me-1" : "" });
  known.have.set("dws", "1.0.0").set("lark-cli", "1.0.0");
  known.sign();
  await known.setup.signIn("dingtalk");
  await known.until(() => known.account().step === "ready");
  await known.setup.signIn("feishu-user");
  await known.until(() => known.account("feishu-user").step === "ready");
  expect(known.log).not.toContain("listen");
});

test("登录时先后给两条链接，用最新那条", async () => {
  const one = make({ login: (_id, say) => { say(LINK); say("再打开 https://login.example.com/second"); return { done: new Promise(() => {}), stop() {} }; } });
  one.have.set("lark-cli", "1.0.0");
  await one.setup.signIn("feishu-user");
  expect(one.account("feishu-user").link).toBe("https://login.example.com/second");
});

test("没装工具先说要装哪个；登录没成说原因；中途取消要停干净", async () => {
  const one = make();
  await one.setup.signIn("dingtalk");
  expect(one.account()).toMatchObject({ step: "tool", tool: "dws" });
  one.have.set("dws", "1.0.0");
  await one.setup.signIn("dingtalk");
  one.finish(false);
  await one.until(() => one.account().step === "failed");
  expect(one.account().output).toContain("过期了");
  await one.setup.signIn("dingtalk");
  one.setup.cancel("dingtalk");
  expect(one.account()).toBeUndefined();
  expect(one.log).toContain("login stop");
  one.sign();
  await one.setup.signIn("dingtalk");
  await one.until(() => one.listening());
  one.setup.cancel("dingtalk");
  await one.until(() => !one.listening());
  await expect(one.setup.signIn("gmail")).rejects.toThrow();
});

test("收消息的断了要说，不让主人干等", async () => {
  const one = make({ listen: () => ({ gone: Promise.resolve("连接断了"), stop: async () => {} }) });
  one.have.set("dws", "1.0.0");
  one.sign();
  await one.setup.signIn("dingtalk");
  await one.until(() => one.account().step === "failed");
  expect(one.account().output).toContain("连接断了");
});

test("试用时网页上不装东西也不登录", async () => {
  const web = await openWeb([]);
  expect((await web.state()).setup).toBeUndefined();
  for (const body of [{ act: "look" }, { act: "install", id: "claude" }, { act: "sign", id: "dingtalk" }]) expect((await web.post("setup", body)).status).toBe(409);
});
