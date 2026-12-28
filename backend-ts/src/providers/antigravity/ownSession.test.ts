import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../../../test-support/sharedFixtures.ts";
import type { ProviderEvent } from "../types.ts";
import { AcpTransport } from "./acpTransport.ts";
import { AntigravityExecutorProvider } from "./provider.ts";

/** 考题：主人自己开的 agy 会话，从玄武这边接着说。窗口开没开着，走的路不一样。 */
const FAKE_AGENT = join(import.meta.dir, "../../../test-support/fakeAcpAgent.ts");
const ID = "0113cde1-569c-4e3f-8cad-965bbe7ce253", OTHER = "2d0a7a3e-52f7-4a43-9d6d-0a2f6d8f7f11";
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

type Pane = { agent: string; pid: number; /** herdr 要等窗口里说过话才知道。 */ id?: string; status: string };
function owner(options: { open?: () => number[] | null | undefined; pane?: Pane } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xw-agy-own-")), state = join(dir, "state.json");
  const logs = join(dir, ".gemini/antigravity-cli/brain", ID, ".system_generated/logs");
  mkdirSync(logs, { recursive: true });
  const rows: object[] = [];
  /** 照 agy 1.6.4 自己存的样子记一轮。 */
  const log = (said: string, answer?: string, model = "gemini-3.8-flash-low") => {
    const created_at = new Date().toISOString();
    rows.push({ step_index: rows.length, source: "USER_EXPLICIT", type: "USER_INPUT", created_at, content: `<USER_REQUEST>\n${said}\n</USER_REQUEST>` });
    if (answer) rows.push({ step_index: rows.length, source: "MODEL", type: "PLANNER_RESPONSE", created_at, model, content: answer });
    writeFileSync(join(logs, "transcript_full.jsonl"), rows.map(row => `${JSON.stringify(row)}\n`).join(""));
  };
  const known = (ids: string[]) => writeFileSync(state, JSON.stringify(ids.map(id => [id, { cwd: dir, history: [], title: "", model: "gemini-4-hydrogen-high" }])));
  known([ID]);
  let started = 0;
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const provider = new AntigravityExecutorProvider({ command: process.execPath, configDir: "", cwd: dir, env: {}, timeoutMs: 10_000 } as never, {
    home: dir,
    transportFactory: () => { started++; return new AcpTransport({ command: process.execPath, args: [FAKE_AGENT], env: { FAKE_ACP_STATE: state } }); },
    window: {
      pollMs: 5,
      openers: async () => options.open ? options.open() : null,
      sockets: async () => options.pane ? ["/tmp/fixture.sock"] : [],
      rpc: () => async (method, params) => {
        calls.push({ method, params });
        const { agent, id, pid, status } = options.pane!;
        const pane = { pane_id: "w1:p1", agent, ...(id ? { agent_session: { agent, value: id } } : {}), agent_status: status };
        if (method === "agent.list") return { agents: [pane] };
        if (method === "agent.get") return { agent: pane };
        if (method === "pane.process_info") return { process_info: { foreground_processes: [{ pid }] } };
        if (method === "agent.prompt") return {};
        throw new Error(`没想到的 ${method}`);
      },
    },
  });
  cleanup.push(async () => { await provider.stop(); rmSync(dir, { recursive: true, force: true }); });
  const modelOf = (id = ID) => (JSON.parse(readFileSync(state, "utf8")) as Array<[string, { model: string }]>).find(([one]) => one === id)![1].model;
  return { dir, provider, log, known, modelOf, calls, started: () => started, target: { agent: "antigravity" as const, session_id: ID, cwd: dir } };
}

test("没选模型就用这段会话上次用的，不让 agy 换成它默认的；选了的听主人的；那个模型已经没有了就不硬设", async () => {
  const o = owner();
  o.log("看下登录页", "好", "gemini-3.8-flash-low");
  await o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "继续" });
  expect(o.modelOf()).toBe("gemini-3.8-flash-low");
  await o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "继续", model: "gemini-4-hydrogen-high" });
  expect(o.modelOf()).toBe("gemini-4-hydrogen-high");
  o.log("再看", "好", "gemini-2-retired");
  await o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "继续" });
  expect(o.modelOf()).toBe("gemini-4-hydrogen-high");
});

test("每回一句都从硬盘重新读一遍会话：主人中间在终端里又聊过的，不会被忘掉", async () => {
  const o = owner();
  await o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "第一句" });
  const before = o.started();
  // 常驻进程开着的时候，外面多出来的东西它不知道，重新起一个才看得到。
  o.known([ID, OTHER]);
  await o.provider.sendExternalSessionMessage({ sessionId: OTHER, cwd: o.dir, prompt: "第二句" });
  expect(o.started()).toBe(before + 1);
});

test("回话那个进程也能中途打断", async () => {
  const o = owner();
  const events: ProviderEvent[] = [];
  const running = o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "HANG", onEvent: event => events.push(event) }).catch((error: Error) => error);
  await until(() => events.length > 0);
  expect(await o.provider.inspectExternalSession(o.target)).toMatchObject({ busy: true });
  await Bun.sleep(50);
  await o.provider.interrupt({ session: { provider: "antigravity", sessionId: ID } } as never);
  expect(await running).toBeInstanceOf(Error);
  expect(await o.provider.inspectExternalSession(o.target)).toMatchObject({ can_reply: true, busy: false, delivery: "resume" });
});

test("会话在普通终端里开着：不送，说清楚要先关窗口；送之前才打开的也拦得住", async () => {
  let open = false;
  const o = owner({ open: () => open ? [4242] : null });
  expect(await o.provider.inspectExternalSession(o.target)).toMatchObject({ can_reply: true, delivery: "resume" });
  open = true;
  const can = await o.provider.inspectExternalSession(o.target);
  expect(can).toMatchObject({ can_reply: false, held_by: "terminal" });
  expect(can.reason).toContain("终端");
  await expect(o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "继续" })).rejects.toThrow("终端");
  expect(o.started()).toBe(0);
});

test("会话在 herdr 窗口里开着：原话进那个窗口，等它答完把答复带回来，不另起一个", async () => {
  const pane: Pane = { agent: "agy", pid: 4242, status: "idle" };
  const o = owner({ open: () => [4242], pane });
  o.log("看下登录页", "好");
  expect(await o.provider.inspectExternalSession(o.target)).toMatchObject({ can_reply: true, delivery: "live", busy: false });
  await expect(o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "继续", model: "gemini-4-hydrogen-high" })).rejects.toThrow("原会话已经打开");
  await expect(o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "/exit" })).rejects.toThrow("普通文字");
  const events: ProviderEvent[] = [];
  await o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "第一行\n第二行", onEvent: event => events.push(event) });
  expect(o.calls.filter(one => one.method === "agent.prompt").map(one => one.params.text)).toEqual(["第一行\n第二行"]);
  // 刚送进去还没开跑，窗口显示空着，不能当成答完了。
  await Bun.sleep(30);
  expect(events.some(event => event.type === "done")).toBe(false);
  pane.status = "working";
  pane.id = ID;
  o.log("第一行\n第二行");
  pane.status = "blocked";
  await until(() => events.some(event => event.raw?.method === "herdr/permission_request"));
  pane.status = "working";
  await until(() => events.some(event => event.raw?.method === "approval/resolved"));
  o.log("", "两行都改好了");
  pane.status = "idle";
  await until(() => events.some(event => event.type === "done"));
  expect(events.filter(event => event.type === "text").at(-1)?.text).toBe("两行都改好了");
  expect(o.started()).toBe(0);
});

test("herdr 窗口正忙时不插话；不是开着这段会话的那个窗口不认；送之前窗口换了会话就不送", async () => {
  const pane: Pane = { agent: "agy", pid: 4242, status: "working" };
  const o = owner({ open: () => [4242], pane });
  expect(await o.provider.inspectExternalSession(o.target)).toMatchObject({ busy: true });
  await expect(o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "继续" })).rejects.toThrow();
  pane.status = "idle"; pane.id = OTHER;
  await expect(o.provider.sendExternalSessionMessage({ sessionId: ID, cwd: o.dir, prompt: "继续" })).rejects.toThrow("换了会话");
  pane.pid = 5;
  expect(await o.provider.inspectExternalSession(o.target)).toMatchObject({ can_reply: false, held_by: "terminal" });
  expect(o.calls.some(one => one.method === "agent.prompt")).toBe(false);
});
