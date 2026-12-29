import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ClaudeHerdrProvider } from "../../providers/claude/herdrProvider.ts";
import type { HerdrRpc } from "../../providers/claude/herdrTransport.ts";
import { fauxBrain } from "../exam/faux.ts";
import { openHands } from "../packages/node/hands.ts";
import type { Site } from "../packages/remote/remote.ts";
import { startLab } from "./server.ts";

// 用假终端驱动真的 hook 接收器、执行端和中枢。每一批都等浏览器收到才允许继续。
async function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "xw-claude-stream-")));
  const cwd = join(home, "demo"), dir = join(home, "node"), hub = join(home, "hub");
  mkdirSync(cwd);
  const block: string[] = [];
  let session = "", prompt = "", config = "", settings = "", working = false;
  async function hook(name: string, fields = {}) {
    const response = await fetch(config.match(/url = "([^"]+)"/)![1], {
      method: "POST", headers: { authorization: config.match(/Authorization: ([^"]+)/)![1] },
      body: JSON.stringify({ session_id: session, prompt_id: prompt, hook_event_name: name, ...fields }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
  }
  const rpc: HerdrRpc = async (method, params) => {
    if (method === "workspace.create") return { root_pane: { pane_id: "demo" } };
    if (method === "pane.send_input") {
      session = String(params.text).match(/'--session-id' '([^']+)'/)![1];
      settings = String(params.text).match(/'--settings' '([^']+)'/)![1];
      config = readFileSync(join(dirname(settings), "curl.conf"), "utf8");
      await hook("SessionStart");
    }
    if (method === "agent.get") return { agent: { agent_status: working ? "working" : "idle", agent_session: { value: session } } };
    if (method === "agent.prompt") {
      working = true;
      prompt = crypto.randomUUID();
      await hook("UserPromptSubmit");
    }
    return {};
  };
  // 续聊时不读本机 Claude 的会话目录。
  class FakeClaude extends ClaudeHerdrProvider {
    override async readSession() { return { cwd } as Awaited<ReturnType<ClaudeHerdrProvider["readSession"]>>; }
  }
  const claude = new FakeClaude({ command: "claude", cwd, env: {}, mode: "herdr", authMode: "local-cli", timeoutMs: 15_000 }, {
    rpc, pollMs: 10, idleCloseMs: 0,
    probe: () => ({ ready: true, version: "0.9.5", claude: "/fixture/claude", curl: "curl", socket: "/fixture" }),
  });
  const hands = await openHands({ dir, home, now: Date.now, rules: () => ({ block }), coders: () => [],
    speakers: () => ({ claude }), isolate: async () => false });
  const linux: Site = { name: "Linux", id: "node_linux", ask: ask => hands.ear.ask(ask) };
  const { brain } = await fauxBrain();
  brain.online = false;
  const web = await startLab({ dir: hub, home, port: 0, brain, sites: () => [linux] });
  web.projects.register(linux.name, { path: cwd, remote: "example.test/team/demo" }, "示例", { agent: "claude" });
  const page = async (id: string) => (await fetch(web.url + "/api/page?id=remote&item=" + encodeURIComponent(id))).json();
  const post = async (body: object) => {
    const response = await fetch(web.url + "/api/subject", { method: "POST",
      headers: { origin: web.url, "sec-xuanwu-workspace": "1", "content-type": "application/json" },
      body: JSON.stringify({ requestId: crypto.randomUUID(), ...body }) });
    expect(response.status).toBe(200);
    return response.json();
  };
  const { subjectKey } = await post({ op: "createSession", target: (await page("new")).targets[0].id, agent: "claude", text: "请检查登录" });
  const detail = () => page(subjectKey);
  const stream = (message: string, key = subjectKey) => fetch(web.url + "/api/events?" + new URLSearchParams({ session: key, message }), { signal: AbortSignal.timeout(9000) });
  const display = (index: number, delta: string, more = {}) => hook("MessageDisplay", {
    turn_id: "native-turn-" + prompt, message_id: "native-message", index, delta, final: false, ...more });
  const stop = async (text: string) => { await hook("Stop", { last_assistant_message: text }); working = false; };
  return { detail, stream, display, stop, block, cwd, web, hook, prompt: () => prompt, settings: () => JSON.parse(readFileSync(settings, "utf8")),
    preview: (message_id: string) => linux.ask({ do: "status", message_id, preview: session }),
    status: (message_id: string) => linux.ask({ do: "status", message_id }),
    saved: (id: string) => readFileSync(join(dir, "remote/direct", id + ".json"), "utf8") + readFileSync(join(hub, "plugins/remote/book.json"), "utf8"),
    reply: (version: string) => post({ op: "replySession", subjectKey, version, text: "接着看" }),
    async close() {
      await web.stop();
      await claude.stop();
      hands.closeReviews(); hands.changes.close(); hands.closeEffects();
      rmSync(home, { recursive: true, force: true });
    } };
}

async function* events(response: Response) {
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  let pending = "";
  const decoder = new TextDecoder();
  for await (const bytes of response.body!) {
    pending += decoder.decode(bytes, { stream: true });
    const frames = pending.split("\n\n");
    pending = frames.pop()!;
    for (const frame of frames) {
      const data = frame.split("\n").find(line => line.startsWith("data: "));
      if (data) yield JSON.parse(data.slice(6));
    }
  }
}

test("Linux Claude 新会话在 Stop 前分批显示，断线接回不重放，完成后续聊只看新一轮", async () => {
  const f = await fixture();
  try {
    const first = await f.detail(), id = first.messages[0].message_id;
    expect(f.settings().hooks.MessageDisplay).toHaveLength(1);
    expect((await f.stream(id, "session:" + "0".repeat(64))).status).toBe(204);
    expect((await f.stream(crypto.randomUUID())).status).toBe(204);
    const stream = events(await f.stream(id));
    const previous = f.prompt();
    await f.display(0, "子任务", { agent_id: "child" });
    await f.display(0, "第一行\n");
    expect((await stream.next()).value).toEqual({ message_id: id, text: "第一行\n" });
    await f.display(0, "重复");
    await f.display(1, "第二行\n");
    expect((await stream.next()).value).toEqual({ message_id: id, text: "第一行\n第二行\n" });
    await stream.return();
    await f.display(2, "token=secret-test-value\n");
    await f.display(3, "", { final: true });
    const back = events(await f.stream(id));
    const preview = (await back.next()).value;
    expect(preview.text).toStartWith("第一行\n第二行\n");
    expect(preview.text).toContain("token=");
    expect(preview.text).not.toContain("secret-test-value");
    await f.display(0, "换一个消息块\n", { message_id: "next-message" });
    await f.display(4, "过期片段");
    expect((await back.next()).value).toEqual({ message_id: id, text: "换一个消息块\n" });
    expect(f.saved(id)).not.toContain("第一行");
    expect(await f.status(id)).not.toHaveProperty("text");
    expect((await f.detail()).messages[0].status).toBe("running");
    expect(JSON.stringify(await (await fetch(f.web.url + "/api/state")).json())).not.toContain("第一行");
    await f.stop("第一行\n第二行\n确认无误");
    expect((await back.next()).value).toEqual({ message_id: id, done: true });
    expect((await back.next()).done).toBe(true);
    const finished = await f.detail();
    expect(finished.turns).toMatchObject([{ user: "请检查登录", assistant: "第一行\n第二行\n确认无误" }]);
    const next = (await f.reply(finished.version)).result.message_id;
    for (let i = 0; i < 100 && f.prompt() === previous; i++) { f.web.core.tick(); await Bun.sleep(20); }
    expect(f.prompt()).not.toBe(previous);
    const follow = events(await f.stream(next));
    await f.display(0, "过期", { prompt_id: previous });
    await f.display(0, "这一轮\n");
    expect((await follow.next()).value).toEqual({ message_id: next, text: "这一轮\n" });
    f.block.push(f.cwd);
    await f.display(1, "目录已禁用\n");
    expect(await f.preview(next)).not.toHaveProperty("text");
    await f.stop("结束");
    expect((await follow.next()).value).toEqual({ message_id: next, done: true });
  } finally { await f.close(); }
}, 15_000);

test("Claude 预览和回执保留相同长度，同一终端手动输入的下一句不串进旧回执", async () => {
  const f = await fixture();
  try {
    const id = (await f.detail()).messages[0].message_id;
    const long = "第一行\n" + "内容\n".repeat(6000);
    await f.display(0, long);
    await f.hook("UserPromptSubmit");
    expect(await f.preview(id)).toMatchObject({ text: long.slice(-16_000) });
    const prompt_id = crypto.randomUUID();
    await f.hook("UserPromptSubmit", { prompt_id });
    await f.display(0, "原终端又问了一句", { prompt_id, message_id: "manual" });
    expect(await f.preview(id)).not.toHaveProperty("text");
  } finally { await f.close(); }
});
