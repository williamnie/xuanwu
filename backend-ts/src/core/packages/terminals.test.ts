import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Step } from "./code.ts";
import { installed, ownPath, terminalCoder } from "./terminals.ts";

/**
 * 考题：herdr 认得、老版本没专门接过的那些 AI（Hermes、Gemini……）。herdr 只说得出它忙不忙，说不出“这一轮做完了”和最后说了什么，
 * 所以要它把结果写进指定的文件：文件有了、终端也空下来了才算完。这里的 herdr 是假的，样子照真的抄。
 */
const root = mkdtempSync(join(tmpdir(), "xuanwu-term-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
type Agent = { name: string; pane_id: string; agent_status: string };
let count = 0;
function herdr(onPrompt: (agent: Agent, result: string, nth: number, text: string) => unknown, more: { start?: string } = {}) {
  const dir = mkdtempSync(join(root, `d${++count}-`));
  const calls: Array<{ method: string; params: Record<string, any> }> = [], steps: Step[] = [], agents = new Map<string, Agent>();
  let prompts = 0, panes = 0;
  const rpc = async (method: string, params: Record<string, any>): Promise<Record<string, any>> => {
    calls.push({ method, params });
    const agent = agents.get(params.target);
    if (method === "workspace.create") return { root_pane: { pane_id: `w${++panes}:p1` } };
    if (method === "agent.start") {
      agents.set(params.name, { name: params.name, pane_id: params.pane_id, agent_status: more.start ?? "idle" });
      if (more.start) throw Object.assign(new Error("herdr agent.start rejected the request (agent_not_ready)"), { code: "agent_not_ready" });
      return { agent: agents.get(params.name) };
    }
    if (method === "pane.close") { for (const [name, one] of agents) if (one.pane_id === params.pane_id) agents.delete(name); return {}; }
    if (!agent) throw Object.assign(new Error(`herdr ${method} rejected the request (agent_not_found)`), { code: "agent_not_found" });
    if (method === "agent.get") return { agent: { ...agent } };
    if (method === "agent.read") return { read: { text: "屏幕上最后几行" } };
    if (method === "agent.prompt") { void onPrompt(agent, /(\/\S+\.md)/.exec(params.text)?.[1] ?? "", ++prompts, params.text); return {}; }
    return {};
  };
  const run = (job: { job?: string; thread?: string; prompt?: string; requireExistingSession?: boolean; beforeContinuation?(): void } = {}) => terminalCoder({ id: "hermes", name: "Hermes", dir, rpc, args: () => ["--yolo"], pace: 5 })
    .run({ job: "J1", cwd: "/tmp", mode: "change", prompt: "把加法改对", whole: "完整交代", step: one => { steps.push(one); }, ...job });
  const did = (method: string) => calls.filter(one => one.method === method).map(one => one.params);
  return { run, did, steps, agents };
}
/** 忙一会儿，写好结果，空下来。 */
const work = (said = "改好了") => async (agent: Agent, result: string) => { agent.agent_status = "working"; await Bun.sleep(25); writeFileSync(result, said); await Bun.sleep(15); agent.agent_status = "done"; };

test("在主人的项目目录开一个终端，交代写清结果写哪；文件有了、终端空下来才算完，带回来的是文件里的话", async () => {
  const lab = herdr(work());
  await lab.run().done;
  expect(lab.did("workspace.create")[0]).toMatchObject({ cwd: "/tmp", focus: false, env: { XUANWU_MANAGED_EXECUTION: "1" } });
  expect(lab.did("agent.start")[0]).toMatchObject({ kind: "hermes", args: ["--yolo"], pane_id: "w1:p1" });
  expect(lab.did("agent.start")[0].name).toMatch(/^[a-z][a-z0-9_-]{0,31}$/);
  expect(lab.did("agent.prompt")).toHaveLength(1);
  expect(lab.did("agent.prompt")[0].text).toContain("把加法改对");
  expect(lab.steps.filter(one => one.said)).toEqual([{ said: "改好了" }]);
  expect(lab.steps.some(one => one.thread)).toBe(true);
});

test("刚起来那一下没接住交代的，再说一遍；已经在忙的不重复说", async () => {
  const lost = herdr((agent, result, nth) => nth === 1 ? undefined : work()(agent, result));
  await lost.run().done;
  expect(lost.did("agent.prompt")).toHaveLength(2);
  const slow = herdr(async (agent, result) => { agent.agent_status = "working"; await Bun.sleep(200); writeFileSync(result, "好了"); agent.agent_status = "idle"; });
  await slow.run().done;
  expect(slow.did("agent.prompt")).toHaveLength(1);
});

test("停下来等人点的，说一声，点完接着；一开起来就卡住的也一样", async () => {
  const lab = herdr(async (agent, result) => { agent.agent_status = "blocked"; await Bun.sleep(120); await work()(agent, result); });
  await lab.run().done;
  expect(lab.steps.filter(one => one.stuck)).toHaveLength(1);
  expect(lab.steps.find(one => one.stuck)!.stuck).toContain("herdr session attach xuanwu");
  const early = herdr(work(), { start: "blocked" });
  const going = early.run();
  await Bun.sleep(100);
  expect([early.steps.filter(one => one.stuck).length, early.did("agent.prompt").length]).toEqual([1, 0]);
  for (const agent of early.agents.values()) agent.agent_status = "idle";
  await going.done;
  expect(early.did("agent.prompt")).toHaveLength(1);
});

test("空下来了却没交结果：催一次；还是没有就算没做成，把屏幕上的话带回来；终端没了也算没做成", async () => {
  const lazy = herdr(async (agent, result, nth) => nth > 1 ? work("补上了")(agent, result) : (agent.agent_status = "working", await Bun.sleep(20), agent.agent_status = "idle"));
  await lazy.run().done;
  expect(lazy.steps.find(one => one.said)).toEqual({ said: "补上了" });
  const mute = herdr(async agent => { agent.agent_status = "working"; await Bun.sleep(20); agent.agent_status = "idle"; });
  await expect(mute.run().done).rejects.toThrow("屏幕上最后几行");
  const gone = herdr(async agent => { agent.agent_status = "working"; await Bun.sleep(20); gone.agents.clear(); });
  await expect(gone.run().done).rejects.toThrow("终端");
});

test("接着派：终端还在就在原来那个里说，不在了拿完整交代新开", async () => {
  const lab = herdr(work());
  await lab.run().done;
  const thread = lab.steps.find(one => one.thread)!.thread!;
  await lab.run({ job: "J2", thread, prompt: "再补个测试" }).done;
  expect([lab.did("workspace.create").length, lab.did("agent.prompt")[1].target]).toEqual([1, thread]);
  expect(lab.did("agent.prompt")[1].text).toContain("再补个测试");
  lab.agents.clear();
  await lab.run({ job: "J3", thread, prompt: "再改改" }).done;
  expect(lab.did("workspace.create")).toHaveLength(2);
  expect(lab.did("agent.prompt")[2].text).toContain("完整交代");
});

test("玄武重启：还在忙的不打扰，等它做完；重启时已经做完的直接拿结果", async () => {
  const lab = herdr(async (agent, result) => { agent.agent_status = "working"; await Bun.sleep(150); writeFileSync(result, "做完了"); agent.agent_status = "done"; });
  lab.run().done.catch(() => undefined);
  await Bun.sleep(60);
  const thread = lab.steps.find(one => one.thread)!.thread!;
  await lab.run({ thread, prompt: "玄武刚才重启过" }).done;
  expect(lab.did("agent.prompt")).toHaveLength(1);
  await lab.run({ thread, prompt: "玄武刚才重启过" }).done;
  expect(lab.did("agent.prompt")).toHaveLength(1);
  expect(lab.steps.at(-1)).toEqual({ said: "做完了" });
});

test("叫停就关掉那个终端；还在开的，开起来就关", async () => {
  const lab = herdr(agent => { agent.agent_status = "working"; });
  const going = lab.run();
  going.done.catch(() => undefined);
  await Bun.sleep(60);
  expect(await going.stop()).toBe(true);
  expect(lab.did("pane.close")).toEqual([{ pane_id: "w1:p1" }]);
  const early = herdr(() => undefined);
  const soon = early.run();
  soon.done.catch(() => undefined);
  expect(await soon.stop()).toBe(true);
  expect(early.agents.size).toBe(0);
});

test("只认主人自己装的命令：玄武依赖里自带的同名命令不算", () => {
  const [bundled, own] = ["x/node_modules/.bin", "own/bin"].map(one => join(root, one));
  for (const dir of [bundled, own]) { mkdirSync(dir, { recursive: true }); }
  writeFileSync(join(bundled, "xw-pi"), "#!/bin/sh\n", { mode: 0o755 });
  expect(installed("xw-pi", `${bundled}:${own}`)).toBeNull();
  writeFileSync(join(own, "xw-pi"), "#!/bin/sh\n", { mode: 0o755 });
  expect(installed("xw-pi", `${bundled}:${own}`)).toBe(join(own, "xw-pi"));
  expect(ownPath(`${bundled}:${own}:/usr/bin`)).toBe(`${own}:/usr/bin`);
});

test("纯终端的状态不明时不能据此判断卡死，回到空闲再按文件交差", async () => {
  const lab = herdr(async (agent, file) => {
    agent.agent_status = "unknown";
    await Bun.sleep(50);
    writeFileSync(file, "做完了");
    agent.agent_status = "idle";
  });
  await lab.run().done;
  expect(lab.steps.filter(one => one.waiting !== undefined)).toEqual([{ waiting: true }, { waiting: false }]);
  expect(lab.steps.at(-1)).toEqual({ said: "做完了" });
});

test("真的动手之前准许收回了，终端都不开", async () => {
  const lab = herdr(work());
  await expect(lab.run({ beforeContinuation() { throw new Error("批准已经失效"); } }).done).rejects.toThrow("批准已经失效");
  expect(lab.did("workspace.create")).toHaveLength(0);
});

test("补验指定会话已经关掉时，不新开终端", async () => {
  const lab = herdr(work());
  await expect(lab.run({ thread: "原会话", requireExistingSession: true }).done).rejects.toThrow("原会话");
  expect(lab.did("workspace.create")).toHaveLength(0);
  expect(lab.did("agent.prompt")).toHaveLength(0);
});
