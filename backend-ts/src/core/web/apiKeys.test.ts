import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { closeWeb, dirs, enter, keepLab, talk } from "../exam/web.ts";
import { openCommand, veil } from "../packages/open.ts";
import { newCode } from "./browsers.ts";
import { startLab } from "./server.ts";
import type { State } from "./state.ts";

afterEach(closeWeb);
const secret = "sk-fake-only-" + crypto.randomUUID();
const codex = { provider: "openai-codex", model: "gpt-6-astra" };
const custom = { provider: "custom", name: "家里的模型", baseUrl: "http://127.0.0.1:8765/v1/", model: "local/chat" };
const keyFile = (dir: string) => join(dir, "chatgpt/api-keys.json");
const pick = (provider: string, model: string) => ({ provider: "key:" + provider, model });
const services = [
  ["openai", "gpt-4.1-mini", "api.openai.com/v1/responses", "authorization"],
  ["anthropic", "claude-haiku-4-5", "api.anthropic.com/v1/messages", "x-api-key"],
  ["google", "gemini-2.5-flash", "generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent", "x-goog-api-key"],
  ["openrouter", "openai/gpt-4.1-mini", "openrouter.ai/api/v1/chat/completions", "authorization"],
  ["custom", custom.model, "127.0.0.1:8765/v1/chat/completions", "authorization"],
] as const;

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-api-keys-"));
  dirs.push(dir);
  return dir;
}

/** 只替换 HTTP 服务。四种协议的序列化、鉴权、流式解码和工具会话都走 Pi。 */
function answer(url: string, text: string) {
  const data = (body: object) => "data: " + JSON.stringify(body) + "\n\n";
  const event = (type: string, body: object) => "event: " + type + "\n" + data({ type, ...body });
  const usage = { input_tokens: 3, output_tokens: 1 };
  const response = url.includes("/responses")
    ? event("response.output_item.done", { output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text }] } })
      + event("response.completed", { response: { id: "r1", status: "completed", usage } })
    : url.includes("/messages")
      ? event("message_start", { message: { id: "m1", role: "assistant", content: [], usage } })
        + event("content_block_start", { index: 0, content_block: { type: "text", text: "" } })
        + event("content_block_delta", { index: 0, delta: { type: "text_delta", text } })
        + event("content_block_stop", { index: 0 })
        + event("message_delta", { delta: { stop_reason: "end_turn" }, usage }) + event("message_stop", {})
      : url.includes("streamGenerateContent")
        ? data({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }] })
        : data({ choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }] }) + "data: [DONE]\n\n";
  return new Response(response, { headers: { "content-type": "text/event-stream" } });
}

async function open(dir = temp(), real = false) {
  const calls: Array<{ url: string; headers: Headers; body: string; redirect: string }> = [];
  const service = { status: 200, text: "模型回答了", wait: async () => {} };
  const keyFetch = async (request: Request) => {
    const { url, headers, redirect } = request;
    calls.push({ url, headers, body: await request.text(), redirect });
    await service.wait();
    if (!service.status) throw new Error("ECONNREFUSED " + secret);
    if (service.status !== 200) return Response.json({ error: { message: "request rejected " + secret } }, { status: service.status });
    return answer(url, service.text);
  };
  const make = async () => (await fauxBrain([say("原来的")])).brain;
  const lab = keepLab(await startLab({ dir, port: 0, home: dir, real, models: { main: codex.model, helper: codex.model, make, keyFetch } }));
  lab.core.options.simulated = true;
  const cookie = real ? await enter(lab.url, newCode(dir)) : "";
  async function get(path: string) {
    const text = await (await fetch(lab.url + "/api/" + path, { headers: { cookie } })).text();
    expect(text).not.toContain(secret);
    return text;
  }
  async function post(body: unknown, path = "api-keys") {
    const response = await fetch(lab.url + "/api/" + path, { method: "POST", headers: { "content-type": "application/json", cookie },
      body: typeof body === "string" ? body : JSON.stringify(body) });
    const text = await response.text();
    expect(text).not.toContain(secret);
    return { status: response.status, text };
  }
  const state = async () => JSON.parse(await get("state")) as State;
  const models = async () => (await state()).models!;
  const send = async () => { lab.core.ownerSays("这句只给正式模型", "网页"); await lab.core.idle(); return state(); };
  return { ...lab, calls, service, post, get, state, models, send, dir };
}

for (const [provider, model, endpoint, header] of services) {
  test(provider + "：先单独试问，明确选了才用，换密钥后下一回合用新的，换走才能删", async () => {
    const web = await open();
    const save = { act: "save", ...(provider === "custom" ? custom : { provider, model }), apiKey: secret };
    const main = pick(provider, model);
    expect((await web.post(save)).status).toBe(200);
    expect(web.calls).toHaveLength(1);
    const trial = web.calls[0];
    expect(trial.url).toContain(endpoint);
    expect(trial.headers.get(header)).toBe((header === "authorization" ? "Bearer " : "") + secret);
    expect(trial.body).toContain("在吗");
    expect(trial.body + trial.url).not.toContain(secret);
    expect(trial.body).not.toContain("tools");
    const view = await web.models();
    expect(view.main).toEqual(codex);
    expect(view.keys.find(one => one.provider === provider)).toMatchObject({ configured: true, hasKey: true });
    expect(view.choices).toContainEqual(main);
    expect(view.choices.some(one => one.provider === "openai")).toBe(false);
    expect((await web.post({ main }, "models")).status).toBe(200);
    expect(talk(await web.send(), "reply")).toContain("模型回答了");
    expect(web.calls.at(-1)!.body).toContain("这句只给正式模型");
    const remove = { act: "remove", provider };
    const blocked = await web.post(remove);
    expect(blocked.status).toBe(409);
    expect(blocked.text).toMatch(/主脑.*先.*换/);
    expect((await web.post({ act: "save", provider, apiKey: secret + "-next" })).status).toBe(200);
    const before = web.calls.length;
    await web.send();
    expect(web.calls.length).toBeGreaterThan(before);
    expect(web.calls.at(-1)!.headers.get(header)).toContain(secret + "-next");
    expect((await web.post({ main: codex }, "models")).status).toBe(200);
    expect((await web.post(remove)).status).toBe(200);
    expect((await web.models()).choices).not.toContainEqual(main);
    expect(readFileSync(keyFile(web.dir), "utf8")).not.toContain(secret);
    await web.get("trace");
  }, 15_000);
}

test("两家分开用，重开仍各用自己的密钥；两格都用同一家时说明两边都要换", async () => {
  const web = await open();
  const main = pick("openai", "gpt-4.1-mini"), helper = pick("google", "gemini-2.5-flash");
  for (const provider of ["openai", "google"]) expect((await web.post({ act: "save", provider, apiKey: secret + provider })).status).toBe(200);
  expect((await web.post({ main, helper }, "models")).status).toBe(200);
  expect((await web.post({ act: "remove", provider: "google" })).text).toContain("帮手");
  await web.stop();
  const again = await open(web.dir);
  expect(await again.models()).toMatchObject({ main, helper });
  await again.send();
  expect(again.calls.at(-1)!.headers.get("authorization")).toBe("Bearer " + secret + "openai");
  again.service.text = '[{"id":1,"to":"keep","why":"帮手分好了"}]';
  again.core.deliver({ who: "other", name: "小雨", channel: "聊天", body: "早" });
  await again.core.idle();
  expect(again.calls.some(call => call.headers.get("x-goog-api-key") === secret + "google")).toBe(true);
  expect((await again.post({ main: helper }, "models")).status).toBe(200);
  expect((await again.post({ act: "remove", provider: "google" })).text).toMatch(/主脑.*帮手/);
});

test("自填地址不用密钥时不借环境里的密钥，不能偷偷把原来的密钥发到别处", async () => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = secret;
  try {
    const web = await open();
    expect((await web.post({ ...custom, act: "save" })).status).toBe(200);
    expect(web.calls[0].headers.has("authorization")).toBe(false);
    expect(web.calls[0].redirect).toBe("error");
    expect((await web.models()).keys.find(one => one.provider === "custom")).toMatchObject({ configured: true, hasKey: false });
    expect((await web.post({ main: pick("custom", custom.model) }, "models")).status).toBe(200);
    await web.send();
    expect(web.calls.every(call => !call.headers.has("authorization"))).toBe(true);
    expect((await web.post({ act: "save", provider: "custom", apiKey: secret })).status).toBe(200);
    const before = web.calls.length;
    expect((await web.post({ ...custom, act: "save", baseUrl: "https://other.invalid/v1" })).status).toBe(409);
    expect(web.calls).toHaveLength(before);
  } finally {
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
  }
});

test("地址错误、鉴权失败和空回复都不存。换密钥试不通，原来的仍能用", async () => {
  const web = await open();
  const save = { ...custom, act: "save", apiKey: secret };
  for (const baseUrl of ["不是网址", "file:///tmp", "http://user:pass@localhost", "https://host/v1?key=" + secret]) {
    expect((await web.post({ ...save, baseUrl })).text).toContain("地址");
  }
  expect(web.calls).toHaveLength(0);
  for (const [status, reason] of [[0, /地址/], [404, /地址/], [401, /密钥/], [403, /密钥/], [200, /回话/]] as const) {
    web.service.status = status;
    web.service.text = "  ";
    const bad = await web.post(save);
    expect(bad.status).toBe(409);
    expect(bad.text).toMatch(reason);
    expect(existsSync(keyFile(web.dir))).toBe(false);
  }
  web.service.text = "好";
  expect((await web.post(save)).status).toBe(200);
  const before = readFileSync(keyFile(web.dir), "utf8");
  web.service.status = 401;
  expect((await web.post({ ...save, apiKey: secret + "-bad" })).status).toBe(409);
  expect(readFileSync(keyFile(web.dir), "utf8")).toBe(before);
  web.service.status = 200;
  expect((await web.post({ main: pick("custom", custom.model) }, "models")).status).toBe(200);
  expect(web.calls.at(-1)!.headers.get("authorization")).toBe("Bearer " + secret);
});

test("试问换模型期间不能删密钥，试问没结束也不让另一把密钥盖掉它", async () => {
  const web = await open();
  const key = { act: "save", provider: "openai", apiKey: secret };
  expect((await web.post(key)).status).toBe(200);
  let started!: () => void, resume!: () => void;
  const began = new Promise<void>(yes => { started = yes; });
  web.service.wait = () => new Promise<void>(yes => { started(); resume = yes; });
  const saving = web.post({ main: pick("openai", "gpt-4.1-mini") }, "models");
  await began;
  try {
    expect((await web.post({ act: "remove", provider: "openai" })).status).toBe(409);
    expect((await web.post(key)).status).toBe(409);
  } finally { resume(); }
  expect((await saving).status).toBe(200);
});

test("失败原文、坏 JSON 和密钥不进网页、流水、日志或命令，只在登录目录里留一份", async () => {
  const logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
  try {
    const web = await open(temp(), true);
    const noCookie = await fetch(web.url + "/api/api-keys", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(noCookie.status).toBe(401);
    expect((await web.post(secret)).status).toBe(409);
    expect((await web.post({ act: "save", provider: "openai", apiKey: secret })).status).toBe(200);
    expect((await web.post({ main: pick("openai", "gpt-4.1-mini") }, "models")).status).toBe(200);
    web.service.status = 401;
    expect((await web.send()).problem).toContain("密钥");
    await web.get("trace");
    // 启动备份会创建并移走 SQLite 临时文件，等它完成再逐个检查落盘内容。
    const deadline = Date.now() + 5000;
    for (;;) {
      const { backup } = await web.state();
      if (!backup || backup.last || backup.error) break;
      if (Date.now() >= deadline) throw new Error("等不到隔离备份完成");
      await Bun.sleep(25);
    }
    const dir = web.dir, file = keyFile(dir);
    expect(statSync(join(dir, "chatgpt")).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain(secret);
    for (const name of readdirSync(dir, { recursive: true })) {
      const path = join(dir, String(name));
      if (path !== file && statSync(path).isFile()) expect(readFileSync(path).includes(secret)).toBe(false);
    }
    const cover = await veil(dir, ["work", "skills"], []);
    expect(cover).toBeDefined();
    const run = openCommand({ command: "echo 好了; env; cat ../chatgpt/api-keys.json", cwd: join(dir, "work"), env: { PATH: "/usr/bin:/bin" }, logs: join(dir, "logs"), cover });
    expect((await run.done).code).not.toBe(0);
    expect(run.output()).toContain("好了");
    expect(run.output()).not.toContain(secret);
    expect(Bun.inspect(logs.map(log => log.mock.calls))).not.toContain(secret);
  } finally { for (const log of logs) log.mockRestore(); }
}, 15_000);

test("密钥文件不能是指向别处的链接", async () => {
  const dir = temp(), target = join(dir, "work-file");
  mkdirSync(join(dir, "chatgpt"));
  writeFileSync(target, "{}");
  symlinkSync(target, keyFile(dir));
  await expect(open(dir)).rejects.toThrow();
  expect(readFileSync(target, "utf8")).toBe("{}");
});

test("同一台电脑同时存着订阅和 OpenAI 密钥，退出订阅不动密钥，也不会自动切到它", async () => {
  const dir = temp();
  mkdirSync(join(dir, "chatgpt"));
  const auth = join(dir, "chatgpt/auth.json");
  const oauth = { type: "oauth", clientId: "pi", access: secret + "-oauth", refresh: secret + "-refresh", expires: Date.now() + 3600_000 };
  writeFileSync(auth, JSON.stringify({ openai: oauth }));
  const web = await open(dir);
  expect((await web.post({ act: "save", provider: "openai", apiKey: secret })).status).toBe(200);
  expect((await web.models()).choices.map(one => one.provider)).toContain("openai");
  expect(JSON.parse(readFileSync(auth, "utf8")).openai).toEqual(oauth);
  expect((await web.post({ act: "logout" }, "chatgpt")).status).toBe(200);
  const view = await web.models();
  expect(view.choices.map(one => one.provider)).not.toContain("openai");
  expect(view.choices).toContainEqual(pick("openai", "gpt-4.1-mini"));
  expect(view.main).toEqual(codex);
  expect(web.calls).toHaveLength(1);
});

test("引导保存：普通设置已选好不同的主脑和帮手，过期的第一步不能再试问或覆盖", async () => {
  const web = await open();
  expect((await web.state()).onboarding).toBe("models");
  const key = { act: "save", provider: "openai", apiKey: secret };
  expect((await web.post(key)).status).toBe(200);
  expect((await web.post({ ...key, provider: "google" })).status).toBe(200);
  const pair = { main: pick("openai", "gpt-4.1-mini"), helper: pick("google", "gemini-2.5-flash") };
  expect((await web.post(pair, "models")).status).toBe(200);
  const before = web.calls.length;
  const stale = await web.post({ step: "models", key: { ...key, apiKey: secret + "-new" } }, "onboarding");
  expect(stale.status).toBe(409);
  expect(web.calls).toHaveLength(before);
  expect(await web.state()).toMatchObject({ onboarding: "tools", models: pair });
  await web.stop();
  const again = await open(web.dir);
  expect(await again.state()).toMatchObject({ onboarding: "tools", models: pair });
  await again.send();
  expect(again.calls.at(-1)!.headers.get("authorization")).toBe("Bearer " + secret);
});

test("引导保存：模型已接上但进度文件还停在第一步，重启直接装工具，不重复试问", async () => {
  const web = await open();
  const blocked = join(web.dir, "onboarding.new");
  mkdirSync(blocked);
  const result = await web.post({ step: "models", key: { ...custom, act: "save", apiKey: secret } }, "onboarding");
  const choice = pick("custom", custom.model);
  const pair = { main: choice, helper: choice };
  expect(web.calls).toHaveLength(1);
  expect(JSON.parse(readFileSync(join(web.dir, "settings.json"), "utf8")).models).toEqual(pair);
  expect(readFileSync(join(web.dir, "onboarding"), "utf8")).toBe("models");
  const before = await web.state();
  await web.stop();
  rmdirSync(blocked);
  const again = await open(web.dir);
  expect(await again.state()).toMatchObject({ onboarding: "tools", models: pair });
  expect(again.calls).toHaveLength(0);
  expect((await again.post({ step: "models", choice }, "onboarding")).status).toBe(409);
  expect((await again.post({ step: "tools" }, "onboarding")).status).toBe(200);
  expect((await again.state()).onboarding).toBe("devices");
  expect(talk(await again.send(), "reply")).toContain("模型回答了");
  expect(again.calls).toHaveLength(1);
  expect(again.calls[0].headers.get("authorization")).toBe("Bearer " + secret);
  expect(result.status).toBe(200);
  expect(before.onboarding).toBe("tools");
});

for (const replace of [false, true]) {
  test("引导保存：试问通过但设置写不进去，" + (replace ? "保住原密钥" : "不留下新密钥") + "，重启后也不换模型", async () => {
    const web = await open();
    const key = { act: "save", provider: "openai", apiKey: secret };
    if (replace) expect((await web.post(key)).status).toBe(200);
    const original = await web.models(), file = keyFile(web.dir);
    const old = replace ? readFileSync(file, "utf8") : undefined;
    const blocked = join(web.dir, "settings.json.new");
    mkdirSync(blocked);
    const result = await web.post({ step: "models", key: { ...key, apiKey: secret + "-new" } }, "onboarding");
    expect(result.status).toBe(409);
    expect(result.text).toContain("设置");
    expect(web.calls.at(-1)!.headers.get("authorization")).toBe("Bearer " + secret + "-new");
    expect(web.calls.at(-1)!.body).toContain("在吗");
    rmdirSync(blocked);
    const check = async (lab: typeof web) => {
      expect((await lab.state()).onboarding).toBe("models");
      expect(await lab.models()).toEqual(original);
      expect(existsSync(join(web.dir, "settings.json"))).toBe(false);
      expect(existsSync(file) ? readFileSync(file, "utf8") : undefined).toBe(old);
      expect(talk(await lab.send(), "reply")).toContain("原来的");
    };
    await check(web);
    await web.stop();
    const again = await open(web.dir);
    await check(again);
    const choice = pick("openai", "gpt-4.1-mini");
    const retry = await again.post({ step: "models", choice }, "onboarding");
    expect(retry.status).toBe(replace ? 200 : 409);
    if (replace) expect(again.calls.at(-1)!.headers.get("authorization")).toBe("Bearer " + secret);
    else expect(again.calls).toHaveLength(0);
  });
}
