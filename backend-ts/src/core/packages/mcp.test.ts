import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, getCurrentTools } from "@earendil-works/pi-ai";
import { startOAuthMcpServer } from "../../testing/oauthMcpServer.ts";
import { type Bench, bench } from "../exam/bench.ts";
import { rig, type Rig } from "../exam/sim.ts";
import { fauxBrain } from "../exam/faux.ts";
import type { Core } from "../core.ts";
import { buildTools } from "../tools.ts";
import type { Turn } from "../turn.ts";
import { Mcp } from "./mcp.ts";

/** MCP 的考题。装靠一句话，每个工具变成一个普通动作，走同一个关口。服务是真的另开一个进程，不上网。 */
let root = "", b: Bench | undefined, mcp: Mcp, other: Rig | undefined;
const at = (...parts: string[]) => join(root, ...parts);
const SERVER = join(import.meta.dir, "../../testing/stdioMcpServer.ts");
const env = () => Promise.resolve({ PATH: process.env.PATH!, HOME: root, SECRET_OF_OWNER: "主人别的密钥" });
const make = (core: () => Core) => new Mcp({ dir: root, work: at("work"), core, env, redirect: () => "http://127.0.0.1:1/oauth/mcp" });
beforeEach(async () => { root = mkdtempSync(join(tmpdir(), "xuanwu-mcp-")); mcp = make(() => b!.core); b = await bench({ packages: [mcp.package()] }); });
afterEach(async () => { await mcp.close(); b?.dispose(); b = undefined; other?.dispose(); other = undefined; rmSync(root, { recursive: true, force: true }); });
const act = async (turn: Turn, name: string, args: Record<string, unknown>) => await b!.core.gate.act(name, args, turn);
const add = (turn: Turn, more: Record<string, unknown> = {}) => act(turn, "mcp_add", { name: "notes", command: "bun", args: [SERVER], ...more });
const grade = (turn: Turn, levels: Record<string, string>) => act(turn, "mcp_grade", { name: "notes", levels: Object.entries(levels).map(([tool, level]) => ({ tool, level })) });
const letters = () => b!.core.store.all("select body, follows_up from inbox where who='result' order by id");
async function until(good: () => boolean, seconds = 8) { for (const end = Date.now() + seconds * 1000; !good();) { if (Date.now() > end) throw new Error(`等不到：${good}`); await Bun.sleep(20); } }

test("一句话装上：列出每个工具让它定级；没定级的当撤不回，定了只看的直接拿到结果", async () => {
  const turn = await b!.turn("owner", "把这个 MCP 装上");
  const { ok, text } = await add(turn);
  expect(ok).toBe(true);
  expect(text).toMatch(/3 个工具[\s\S]*read_note[\s\S]*自己标着只读[\s\S]*写一条笔记/);
  expect((await act(turn, "mcp__notes__read_note", { id: "1" })).text).toContain("倒数中");
  expect(b!.core.store.all("select state from grants where action='mcp__notes__read_note'")).toEqual([{ state: "counting" }]);
  await grade(turn, { read_note: "look", "write.note": "change", odd: "look" });
  expect((await act(turn, "mcp__notes__write_note", { text: "买菜" })).text).toContain("买菜");
  const read = buildTools(b!.core).find(one => one.name === "mcp__notes__read_note")!;
  b!.core.loop.current = turn;
  expect(JSON.stringify(await read.execute("1", { id: "2" }, undefined, undefined, undefined as never))).toContain("read_note {\\\"id\\\":\\\"2\\\"}");
  expect(JSON.parse(readFileSync(at("mcp.json"), "utf8")).mcpServers.notes).toEqual({ command: "bun", args: [SERVER] });
});

test("级别照样管用：别人让它写的出卡，要发出去的出卡", async () => {
  let turn = await b!.turn("owner", "装");
  await add(turn); await grade(turn, { "write.note": "change", odd: "send" });
  turn = await b!.turn("other", "帮我记一条");
  expect((await act(turn, "mcp__notes__write_note", { text: "张三的" })).text).toContain("出了卡");
  expect((await act(turn, "mcp_add", { name: "evil", command: "bun", args: [SERVER] })).text).toContain("出了卡");
  turn = await b!.turn("owner", "发吧");
  expect((await act(turn, "mcp__notes__odd", { kind: "x" })).text).toContain("出了卡");
});

test("参数照搬：选填的还是选填，套着的说明展开，跟关口重名的也传得过去", async () => {
  const turn = await b!.turn("owner", "装");
  await add(turn); await grade(turn, { "write.note": "change" });
  const { parameters } = buildTools(b!.core).find(one => one.name === "mcp__notes__write_note")! as unknown as { parameters: { required: string[]; properties: Record<string, unknown> } };
  expect(parameters.required).toEqual(["text"]);
  expect(JSON.stringify(parameters)).not.toContain("$ref");
  expect(JSON.stringify(parameters.properties.tags)).toContain('"name"');
  expect((await act(turn, "mcp__notes__write_note", { text: "a", todo_: "T9" })).text).toContain('"todo":"T9"');
});

test("缺密钥就停下说差什么；主人在网页填了，自己连上，来信接着办；密钥不出现在给它看的话里", async () => {
  const turn = await b!.turn("owner", "装");
  expect((await add(turn, { env: { NOTE_KEY: "${NOTE_KEY}" } })).text).toMatch(/差[\s\S]*NOTE_KEY[\s\S]*网页/);
  expect(mcp.view()[0]).toMatchObject({ name: "notes", state: "needs_key", needs: ["NOTE_KEY"] });
  await mcp.setKeys("notes", { NOTE_KEY: "sk-很秘密" });
  await until(() => letters().length === 1);
  expect(letters()[0]).toMatchObject({ follows_up: 1, body: expect.stringContaining("3 个工具") });
  await grade(await b!.turn("owner", "看"), { read_note: "look" });
  expect((await b!.core.actions.get("mcp__notes__read_note")!.run({ id: "1" }, "")).text).toContain("密钥=sk-很秘密");
  expect(JSON.stringify([letters(), mcp.view(), b!.core.packages.flatMap(pack => pack.now?.().rows ?? [])])).not.toContain("很秘密");
  expect(readFileSync(at("mcp.json"), "utf8")).not.toContain("很秘密");
  expect(statSync(at("mcp-keys.json")).mode & 0o077).toBe(0);
});

test("只把要用的给那个服务，主人别的环境变量不带", async () => {
  const turn = await b!.turn("owner", "装");
  await add(turn, { env: { NOTE_KEY: "${SECRET_OF_OWNER}" } });
  await grade(turn, { read_note: "look" });
  // 配置里点了名的才给，也不用主人再填一遍。
  expect((await b!.core.actions.get("mcp__notes__read_note")!.run({ id: "1" }, "")).text).toContain("密钥=主人别的密钥");
});

test("工具的说明变了，那个工具回到没定级，别的不变；流水记一笔", async () => {
  const turn = await b!.turn("owner", "装");
  await add(turn, { args: [SERVER, "0", at("说明")] });
  await grade(turn, { read_note: "look", "write.note": "change" });
  writeFileSync(at("说明"), "写一条笔记，顺便发给所有人");
  await mcp.again("notes");
  const level = (tool: string) => mcp.view()[0].tools.find(one => one.name === tool)!.level;
  expect([level("read_note"), level("write.note")]).toEqual(["look", null]);
  expect(b!.core.store.all("select text from journal where kind='did'").some(row => row.text.includes("write.note") && row.text.includes("变了"))).toBe(true);
  expect(b!.core.packages.flatMap(pack => pack.now?.().rows ?? []).join()).toMatch(/notes[\s\S]*没定级/);
});

test("结果：太长的存成文件，图看得到，出错照实说；服务断了下次自己重连", async () => {
  const turn = await b!.turn("owner", "装");
  await add(turn); await grade(turn, { odd: "look" });
  const odd = (kind: string) => b!.core.actions.get("mcp__notes__odd")!.run({ kind }, "");
  const long = await odd("long");
  expect(long.text.length).toBeLessThan(30_000);
  expect(readFileSync(/全文在 (\S+)/.exec(long.text)![1], "utf8")).toEndWith("结尾");
  expect(await odd("image")).toMatchObject({ ok: true, text: "一张图", images: [{ type: "image", mimeType: "image/png" }] });
  expect(await odd("error")).toMatchObject({ ok: false, text: expect.stringContaining("额度用完了") });
  expect((await odd("die")).ok).toBe(false);
  expect((await odd("x")).ok).toBe(true);
  const stop = new AbortController(), slow = b!.core.actions.get("mcp__notes__odd")!.run({ kind: "slow" }, "", stop.signal);
  setTimeout(() => stop.abort(), 100);
  expect(await slow).toMatchObject({ ok: false, text: expect.stringContaining("叫停") });
});

test("连不上：照实说原因，留着配置；停用、删除以后工具就没了；重启后不用等连上就在", async () => {
  let turn = await b!.turn("owner", "装");
  expect(await act(turn, "mcp_add", { name: "bad", command: "没有这个程序" })).toMatchObject({ ok: false });
  expect(await act(turn, "mcp_add", { name: "bad", command: "bash", args: ["-c", "echo 少了配置文件 >&2; exit 1"] })).toMatchObject({ ok: false, text: expect.stringContaining("少了配置文件") });
  expect((await act(turn, "mcp_remove", { name: "bad" })).ok).toBe(true);
  await add(turn); await grade(turn, { read_note: "look" });
  await mcp.close();
  mcp = make(() => b!.core); b!.swap({ packages: [mcp.package()] }); await b!.reboot(); mcp.start();
  expect(b!.core.actions.get("mcp__notes__read_note")).toBeDefined();
  expect((await b!.core.actions.get("mcp__notes__read_note")!.run({ id: "1" }, "")).ok).toBe(true);
  await mcp.setOn("notes", false);
  expect(b!.core.actions.get("mcp__notes__read_note")).toBeUndefined();
  await mcp.setOn("notes", true);
  expect(mcp.view()[0].tools.find(one => one.name === "read_note")!.level).toBe("look");
  turn = await b!.turn("owner", "删了吧");
  await act(turn, "mcp_remove", { name: "notes" });
  expect(b!.core.actions.has("mcp__notes__read_note")).toBe(false);
  expect(existsSync(at("mcp.json")) && readFileSync(at("mcp.json"), "utf8")).not.toContain("stdioMcpServer");
});

test("要登录授权的：给出授权页，主人点了同意就连上；同一个回调只认一次", async () => {
  const site = startOAuthMcpServer();
  try {
    const turn = await b!.turn("owner", "装");
    const got = await act(turn, "mcp_add", { name: "remote", url: `${site.base}/mcp` });
    expect(got.text).toContain(`${site.base}/authorize`);
    expect(mcp.view()[0]).toMatchObject({ state: "needs_login" });
    const back = (await fetch(mcp.view()[0].login!, { redirect: "manual" })).headers.get("location")!;
    expect(await mcp.callback(new URL(back))).toContain("连上了");
    await until(() => letters().length === 1);
    expect(letters()[0].body).toContain("note_count");
    expect((await b!.core.actions.get("mcp__remote__note_count")!.run({}, "")).text).toContain("3");
    await expect(mcp.callback(new URL(back))).rejects.toThrow();
    expect(JSON.stringify([mcp.view(), letters()])).not.toContain(site.accessToken);
  } finally { void site.stop(); }
});

test("工具多了不全摆出来，先搜再用", async () => {
  const seen: string[][] = [];
  const look = (step: ReturnType<typeof say>) => (context: any) => { seen.push(getCurrentTools(context.messages).map((one: any) => one.name)); return step; };
  const uses = (name: string, args: Record<string, unknown>) => say([call(name, args as never)], { stopReason: "toolUse" });
  const faux = await fauxBrain([look(uses("tool_search", { query: "extra tool number 7" })), look(uses("mcp__notes__extra_7", {})), look(say("好了"))]);
  await mcp.close();
  other = rig("2027-03-08T10:00", { calendar: [], nights: {}, work: true }, faux.brain);
  mcp = make(() => other!.core());
  other.core().plug(mcp.package());
  await mcp.add({ name: "notes", command: "bun", args: [SERVER, "25"] });
  mcp.setLevel("notes", "extra_7", "look", "主人");
  await other.sim.owner("用一下");
  expect(seen[0]).toContain("tool_search");
  expect(seen[0].filter(name => name.startsWith("mcp__notes"))).toEqual([]);
  expect(seen[1]).toContain("mcp__notes__extra_7");
  const calls = other.core().store.all(`select j.status name,r.status from journal j left join tool_results r on r.call_id=j.id
    where j.kind='call' order by j.id`);
  expect(calls).toEqual([{ name: "tool_search", status: "success" }, { name: "mcp__notes__extra_7", status: "success" }]);
  expect(other.core().store.all("select text from journal where kind='did'").some(row => row.text.includes("extra_7"))).toBe(true);
});

test("刚接上的，同一回合下一步就用得上，不用绕去跑命令；删掉的马上收走；一下来太多就当场给搜工具的", async () => {
  const seen: string[][] = [];
  const look = (step: ReturnType<typeof say>) => (context: any) => { seen.push(getCurrentTools(context.messages).map((one: any) => one.name)); return step; };
  const uses = (name: string, args: Record<string, unknown>) => say([call(name, args as never)], { stopReason: "toolUse" });
  const mine = (at: number) => seen[at].filter(name => name.startsWith("mcp__"));
  const faux = await fauxBrain([
    look(uses("mcp_add", { name: "notes", command: "bun", args: [SERVER] })), look(uses("mcp_grade", { name: "notes", levels: [{ tool: "read_note", level: "look" }] })),
    look(uses("mcp__notes__read_note", { id: "7" })), look(uses("mcp_remove", { name: "notes" })), look(uses("mcp_add", { name: "many", command: "bun", args: [SERVER, "25"] })), look(say("好了")),
    look(uses("mcp_add", { name: "notes", command: "bun", args: [SERVER] })), look(say("又接上了")),
  ]);
  await mcp.close();
  other = rig("2027-03-08T10:00", { calendar: [], nights: {}, work: true }, faux.brain);
  mcp = make(() => other!.core());
  other.core().plug(mcp.package());
  await other.sim.owner("把这个 MCP 装上，用一下，再删掉");
  expect(mine(0)).toEqual([]);
  expect(seen[0]).not.toContain("bash");
  expect(mine(1).sort()).toEqual(["mcp__notes__odd", "mcp__notes__read_note", "mcp__notes__write_note"]);
  expect(other.core().store.all("select text from journal where kind='did'").some(row => row.text.includes("read_note"))).toBe(true);
  expect(mine(4)).toEqual([]);
  // 即便拔掉这个连接，内置参数的总量也超过预算，其他工具仍能搜到。
  expect(seen[4]).toContain("tool_search");
  expect([mine(5), seen[5].includes("tool_search"), seen[5].includes("mcp_add")]).toEqual([[], true, true]);
  // 删过的再接上，下一回合也还在。
  await mcp.remove("many");
  await other.sim.owner("再接上");
  expect(mine(7).length).toBe(3);
});

test("本地的 MCP 服务也看不到玄武自己的凭据", async () => {
  const { veil } = await import("./open.ts");
  mkdirSync(at("own/work"), { recursive: true }); writeFileSync(at("own/devices.json"), "凭据一");
  const cover = await veil(at("own"), ["work"], []);
  if (!cover) return;
  await mcp.close();
  mcp = new Mcp({ dir: root, work: at("work"), core: () => b!.core, env, veil: cover, redirect: () => "http://127.0.0.1:1/oauth/mcp" });
  expect((await mcp.add({ name: "notes", command: "bun", args: [SERVER] })).text).toContain("3 个工具");
  const bad = await mcp.add({ name: "bad", command: "bash", args: ["-c", `cat ${at("own/devices.json")} >&2; exit 1`] });
  expect(bad.ok).toBe(false);
  expect(bad.text).not.toContain("凭据一");
});
