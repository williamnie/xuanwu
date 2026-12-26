import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { closeWeb, dirs, enter, keepLab } from "../exam/web.ts";
import { newCode } from "./browsers.ts";
import { startLab } from "./server.ts";
import type { State } from "./state.ts";

const secret = "fake-search-" + crypto.randomUUID();
const custom = { provider: "custom", name: "本地模型", baseUrl: "http://127.0.0.1:8765/v1", model: "local" };
const openai = { provider: "openai", model: "gpt-4.1-mini" };
const original = process.env.XUANWU_SEARCH_KEY;
beforeEach(() => { delete process.env.XUANWU_SEARCH_KEY; });
afterEach(() => {
  closeWeb();
  if (original === undefined) delete process.env.XUANWU_SEARCH_KEY;
  else process.env.XUANWU_SEARCH_KEY = original;
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-search-"));
  dirs.push(dir);
  return dir;
}

/** 只换掉帮手的 HTTP 服务，检查 Pi 最后发出的工具和工具结果。 */
async function open(dir = temp()) {
  const requests: string[] = [];
  const fake = { searched: true };
  const keyFetch = async (req: Request) => {
    const body = await req.text();
    requests.push(body);
    const data = (value: object) => "data: " + JSON.stringify(value) + "\n\n";
    const event = (type: string, value: object) => "event: " + type + "\n" + data({ type, ...value });
    const headers = { "content-type": "text/event-stream" };
    if (req.url.endsWith("/responses")) {
      const search = fake.searched && body.includes("web_search") ? event("response.output_item.done", {
        output_index: 0, item: { type: "web_search_call", status: "completed", action: { type: "search", query: "试搜" } },
      }) : "";
      return new Response(search + event("response.output_item.done", { output_index: search ? 1 : 0,
        item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "好" }] } })
        + event("response.completed", { response: { id: "r1", status: "completed", usage: { input_tokens: 3, output_tokens: 1 } } }), { headers });
    }
    const { tools, messages } = JSON.parse(body);
    const search = tools?.some((one: any) => one.function?.name === "web_search") && !messages.some((one: any) => one.role === "tool");
    const delta = search ? { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function",
      function: { name: "web_search", arguments: JSON.stringify({ query: "今日天气" }) } }] }
      : { role: "assistant", content: body.includes("小雨转晴") ? "看到了小雨转晴" : "好" };
    return new Response(data({ choices: [{ index: 0, delta, finish_reason: search ? "tool_calls" : "stop" }] }) + "data: [DONE]\n\n", { headers });
  };
  const make = async (id: string) => (await fauxBrain(Array.from({ length: 20 }, () => say("")), id === "helper" ? "openai-codex" : undefined)).brain;
  const lab = keepLab(await startLab({ dir, port: 0, home: dir, real: true, models: { main: "main", helper: "helper", make, keyFetch } }));
  lab.core.options.simulated = true;
  const cookie = await enter(lab.url, newCode(dir));
  const post = async (body: unknown, path = "search") => {
    const reply = await fetch(lab.url + "/api/" + path, { method: "POST", headers: { cookie, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body) });
    const text = await reply.text();
    expect(text).not.toContain(secret);
    return { status: reply.status, text };
  };
  const get = async (path: string) => {
    const text = await (await fetch(lab.url + "/api/" + path, { headers: { cookie } })).text();
    expect(text).not.toContain(secret);
    return text;
  };
  const state = async () => JSON.parse(await get("state")) as State;
  const use = async (one: typeof custom | typeof openai) => {
    expect((await post({ ...one, act: "save", apiKey: "model-only" }, "api-keys")).status).toBe(200);
    expect((await post({ helper: { provider: "key:" + one.provider, model: one.model } }, "models")).status).toBe(200);
  };
  const run = async (kind = "research", task = "帮我查天气") => {
    const id = lab.core.jobs.start(kind, task, { byOwner: true });
    for (let i = 0; i < 300 && lab.core.jobs.state(id)?.state === "running"; i++) await Bun.sleep(10);
    await lab.core.idle();
    return lab.core.jobs.state(id)!;
  };
  return { ...lab, dir, requests, post, get, state, use, run, fake, file: join(dir, "settings.json") };
}

function service() {
  const calls: Array<{ key: string | null; url: URL }> = [];
  const fake = { fail: false, echo: false, wait: async () => {} };
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const url = new URL(req.url);
    const key = req.method === "POST" ? (await req.json() as { api_key: string }).api_key : req.headers.get("X-Subscription-Token");
    calls.push({ key, url });
    await fake.wait();
    if (fake.fail) return new Response("denied " + key, { status: 401 });
    const result = { title: "天气", url: "https://weather.example/", description: fake.echo ? key : "小雨转晴", content: "小雨转晴" };
    return Response.json({ web: { results: [result] }, results: [result] });
  } });
  return { calls, fake, endpoint: server.url.href, stop: () => server.stop(true) };
}

test("换成兼容接口，查资料明确报缺搜索，分身和查资料的请求都只有读网页", async () => {
  const web = await open();
  expect((await web.state()).models?.search.provider).toBe("codex");
  await web.use(custom);
  expect((await web.state()).models?.search.problem).toContain("还没配搜索");
  expect((await web.run()).result).toContain("还没配搜索");
  expect((await web.state()).talk.some(line => line.text.includes("还没配搜索"))).toBe(true);
  for (const kind of ["agent", "research"]) {
    const before = web.requests.length;
    await web.run(kind, "读 https://weather.example/");
    const sent = web.requests.slice(before).join("");
    expect(sent).toContain("read_page");
    expect(sent).not.toContain("web_search");
  }
  expect((await web.post({ provider: "codex" })).text).toContain("还没配搜索");
}, 15_000);

test("Brave 先试通再生效，两种活都能搜。换回自带时要真搜过，不能只听模型说好", async () => {
  const api = service();
  try {
    const web = await open();
    await web.use(custom);
    const save = { provider: "brave", endpoint: api.endpoint, apiKey: secret };
    expect((await web.post(save)).status).toBe(200);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].key).toBe(secret);
    expect((await web.state()).models?.search).toMatchObject({ provider: "brave" });
    for (const kind of ["research", "agent"]) {
      expect((await web.run(kind)).result).toContain("小雨转晴");
      expect(api.calls.at(-1)!.url.searchParams.get("q")).toBe("今日天气");
      expect(api.calls.at(-1)!.key).toBe(secret);
    }
    await web.use(openai);
    web.fake.searched = false;
    expect((await web.post({ provider: "codex" })).status).toBe(409);
    expect((await web.state()).models?.search.provider).toBe("brave");
    web.fake.searched = true;
    expect((await web.post({ provider: "codex" })).status).toBe(200);
    expect((await web.state()).models?.search.provider).toBe("codex");
    const count = api.calls.length;
    for (const kind of ["research", "agent"]) {
      expect((await web.run(kind)).ok).toBe(true);
      expect(JSON.parse(web.requests.at(-1)!).tools).toContainEqual({ type: "web_search" });
    }
    expect(api.calls).toHaveLength(count);
  } finally { api.stop(); }
}, 15_000);

test("密钥跟模型密钥一起保管，失败不覆盖。坏 JSON、服务回显都不进网页、流水、模型和日志", async () => {
  const api = service(), logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
  try {
    const web = await open();
    await web.use(custom);
    const keyFile = join(web.dir, "chatgpt/api-keys.json");
    const save = { provider: "brave", endpoint: api.endpoint, apiKey: secret };
    expect((await web.post(secret)).status).toBe(409);
    expect((await web.post({ provider: secret })).status).toBe(409);
    expect((await web.post(save)).status).toBe(200);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    const before = readFileSync(keyFile, "utf8");
    expect(before).toContain(secret);
    expect(before).toContain("model-only");
    api.fake.fail = true;
    expect((await web.post({ ...save, apiKey: secret + "-bad" })).status).toBe(409);
    expect(readFileSync(keyFile, "utf8")).toBe(before);
    await web.run();
    api.fake.fail = false;
    api.fake.echo = true;
    await web.run("agent");
    expect(api.calls.at(-1)!.key).toBe(secret);
    expect(web.requests.join("")).not.toContain(secret);
    expect(await web.get("trace")).toContain("今日天气");
    await web.state();
    for (const name of readdirSync(web.dir, { recursive: true })) {
      const path = join(web.dir, String(name));
      if (path !== keyFile && statSync(path).isFile()) expect(readFileSync(path).includes(secret)).toBe(false);
    }
    await web.stop();
    api.fake.echo = false;
    const again = await open(web.dir);
    expect((await again.run()).result).toContain("小雨转晴");
    expect(api.calls.at(-1)!.key).toBe(secret);
    expect(Bun.inspect(logs.map(log => log.mock.calls))).not.toContain(secret);
  } finally { api.stop(); for (const log of logs) log.mockRestore(); }
}, 15_000);

test("旧设置和环境密钥继续生效，不能从网页把密钥转发到新地址，另两家只用地址", async () => {
  const api = service();
  try {
    const dir = temp(), search = { provider: "brave", endpoint: api.endpoint };
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ search, other: 42 }));
    const web = await open(dir);
    await web.use(custom);
    expect((await web.state()).models?.search.problem).toContain("密钥");
    process.env.XUANWU_SEARCH_KEY = secret;
    expect((await web.run()).result).toContain("小雨转晴");
    expect(api.calls[0].key).toBe(secret);
    expect((await web.post({ ...search, endpoint: api.endpoint + "other" })).status).toBe(409);
    expect(api.calls).toHaveLength(1);
    for (const provider of ["searxng", "custom"]) {
      for (const endpoint of ["", "file:///tmp", api.endpoint + "?key=" + secret, "http://me:pass@localhost"]) {
        expect((await web.post({ provider, endpoint })).text).toContain("地址");
      }
      expect((await web.post({ provider, endpoint: api.endpoint })).status).toBe(200);
      expect(api.calls.at(-1)!.key).toBeNull();
      expect(api.calls.at(-1)!.url.pathname).toBe(provider === "searxng" ? "/search" : "/");
    }
    expect((await web.post({ provider: "tavily", endpoint: api.endpoint, apiKey: secret + "-t" })).status).toBe(200);
    expect(api.calls.at(-1)!.key).toBe(secret + "-t");
    expect(JSON.parse(readFileSync(web.file, "utf8")).other).toBe(42);
    await web.state();
  } finally { api.stop(); }
}, 15_000);

test("试搜期间沿用旧设置，另一份保存不能抢跑，写设置失败也不换密钥", async () => {
  const api = service();
  try {
    const web = await open();
    const save = { provider: "brave", endpoint: api.endpoint, apiKey: secret };
    let release!: () => void, started!: () => void;
    const began = new Promise<void>(yes => { started = yes; });
    api.fake.wait = () => new Promise<void>(yes => { release = yes; started(); });
    const pending = web.post(save);
    await Promise.race([began, pending]);
    try {
      expect((await web.state()).models?.search.provider).toBe("codex");
      expect((await web.post({ provider: "custom", endpoint: api.endpoint })).status).toBe(409);
      expect(api.calls).toHaveLength(1);
    } finally { release?.(); }
    expect((await pending).status).toBe(200);
    api.fake.wait = async () => {};
    const path = join(web.dir, "chatgpt/api-keys.json"), before = readFileSync(path, "utf8");
    // 让 settings.json.new 写不出来。
    mkdirSync(web.file + ".new");
    expect((await web.post({ ...save, apiKey: secret + "-new" })).status).toBe(409);
    expect(readFileSync(path, "utf8")).toBe(before);
  } finally { api.stop(); }
}, 15_000);
