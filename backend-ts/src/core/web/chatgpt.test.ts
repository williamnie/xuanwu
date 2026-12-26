import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxProvider, isContextOverflow, isRetryableAssistantError, type OAuthAuth, type Provider } from "@earendil-works/pi-ai";
import { openChatGPT } from "../chatgpt.ts";
import { fauxBrain } from "../exam/faux.ts";
import { closeWeb, dirs, enter, keepLab } from "../exam/web.ts";
import { openCommand, veil } from "../packages/open.ts";
import { newCode } from "./browsers.ts";
import { startLab } from "./server.ts";
import type { State } from "./state.ts";

afterEach(closeWeb);
const secret = "fiction-only-private";
const url = "https://auth.openai.com/api/accounts/authorize?state=fake-state";
const callback = "http://127.0.0.1:1455/auth/callback?state=fake-state&client_id=pi&code=" + secret;
const credential = (name = "first", left = 3600_000) => ({
  type: "oauth" as const, clientId: "pi", access: secret + "-access-" + name, refresh: secret + "-refresh-" + name, expires: Date.now() + left,
});
const at = (dir: string) => join(dir, "chatgpt/auth.json");
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-gpt-"));
  dirs.push(dir);
  return dir;
}
function seed(dir: string) {
  mkdirSync(join(dir, "chatgpt"));
  writeFileSync(at(dir), JSON.stringify({ openai: credential("old", 60_000) }), { mode: 0o644 });
}
const codex = { provider: "openai-codex", model: "gpt-6-astra" };

/** 只换掉 Pi 跟外面说话的三处。登录、上锁续期、写盘、实际取用凭据都走装着的 Pi。 */
async function open(dir = temp(), real = false, exchange?: () => Promise<void>) {
  const fake = fauxProvider({ provider: "openai" });
  const sent: string[] = [], devices: string[] = [], refreshed: string[] = [];
  let signal: AbortSignal | undefined, pasted = "", finish!: () => void;
  const chatgpt: Pick<OAuthAuth, "login" | "refresh"> & Pick<Provider, "streamSimple"> = {
    async login(interaction, options) {
      signal = interaction.signal;
      devices.push(options?.getDeviceId?.() ?? "");
      interaction.notify({ type: "info", message: secret });
      interaction.notify({ type: "auth_url", url, instructions: secret });
      const automatic = new Promise<void>(yes => { finish = yes; });
      const manual = interaction.prompt({ type: "manual_code", message: secret, signal });
      await Promise.race([automatic, manual.then(value => { pasted = value; })]);
      interaction.notify({ type: "progress", message: "Exchanging authorization code for tokens..." });
      await exchange?.();
      if (pasted && pasted !== callback) throw new Error("token exchange: " + secret);
      return credential();
    },
    async refresh(old) {
      refreshed.push(old.refresh);
      if (failRefresh.has(dir)) throw new Error("invalid_grant " + secret);
      return credential("new");
    },
    streamSimple(model, context, options) {
      sent.push(options?.apiKey ?? "");
      return fake.provider.streamSimple(model, context, options);
    },
  };
  const make = async () => (await fauxBrain([say("原来的")])).brain;
  const lab = keepLab(await startLab({ dir, port: 0, real, home: dir, models: { main: codex.model, helper: codex.model, make, chatgpt } }));
  lab.core.options.simulated = true;
  const cookie = real ? await enter(lab.url, newCode(dir)) : "";
  const get = async (path: string) => {
    const result = await (await fetch(lab.url + "/api/" + path, { headers: { cookie } })).text();
    expect(result).not.toContain(secret);
    expect(result).not.toContain("fake-state");
    return result;
  };
  const post = async (body: unknown, path = "chatgpt") => {
    const response = await fetch(lab.url + "/api/" + path, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await response.text();
    expect(text).not.toContain(secret);
    return { status: response.status, ...(response.status === 404 ? {} : JSON.parse(text)) };
  };
  const state = async () => (JSON.parse(await get("state")) as State).models!;
  async function until(status: string) {
    for (let i = 0; i < 150; i++) {
      const view = await state();
      if (view.chatgpt.status === status) return view;
      await Bun.sleep(10);
    }
    throw new Error("没有等到 " + status);
  }
  async function begin() {
    const answer = await post({ act: "login" });
    expect(answer).toMatchObject({ status: 200, url });
    const { chatgpt } = await until("pending");
    expect(chatgpt.manual).toBe(true);
    return chatgpt.attempt!;
  }
  return { ...lab, dir, fake, get, post, state, until, begin, sent, devices, refreshed, finish: () => finish(), signal: () => signal, pasted: () => pasted };
}
const failRefresh = new Set<string>();

test("浏览器跳回，登录和退出都不擅自换模型，只有认过的浏览器能操作", async () => {
  const web = await open(temp(), true);
  expect((await fetch(web.url + "/api/chatgpt", { method: "POST", headers: { "content-type": "application/json" }, body: '{"act":"login"}' })).status).toBe(401);
  await web.begin();
  web.finish();
  const view = await web.until("ready");
  expect(view.main).toEqual(codex);
  expect(view.helper).toEqual(codex);
  expect(new Set(view.choices.map(one => one.provider))).toEqual(new Set(["openai-codex", "openai"]));
  const file = at(web.dir);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, "utf8")).openai.access).toBe(credential().access);
  expect((await web.post({ act: "logout" })).status).toBe(200);
  expect((await web.until("off")).choices.every(one => one.provider === "openai-codex")).toBe(true);
  expect(readFileSync(file, "utf8")).not.toContain(secret);
  await web.get("trace");
}, 15_000);

test("浏览器回跳成功后还得等换取凭据，不能重复打开或提交；失败后可重新登录", async () => {
  let reject!: (error: Error) => void;
  const token = new Promise<void>((_, no) => { reject = no; });
  let first = true;
  const web = await open(temp(), false, async () => {
    if (first) { first = false; await token; }
  });
  const attempt = await web.begin();
  web.finish();
  const waiting = await web.state();
  expect(waiting.chatgpt).toMatchObject({ status: "pending", manual: false });
  expect(waiting.chatgpt.message).toMatch(/已收到.*授权.*凭据/);
  expect((await web.post({ act: "open", attempt })).status).toBe(409);
  expect((await web.post({ act: "paste", attempt, url: callback })).status).toBe(409);
  reject(new Error('OpenAI OAuth token request failed (400): {"error":"invalid_grant","error_description":"' + secret + '"}'));
  const failed = await web.until("failed");
  expect(failed.chatgpt.message).toMatch(/授权码.*OpenAI.*账号.*工作空间.*套餐.*重新登录/);
  expect(failed.choices.some(one => one.provider === "openai")).toBe(false);
  expect(readFileSync(at(web.dir), "utf8")).not.toContain(secret);
  await web.get("trace");
  await web.begin();
  web.finish();
  await web.until("ready");
});

for (const [reason, expected] of [
  [new Error('OpenAI OAuth token request failed (403): {"error":{"code":"' + secret + '"}}'), /OpenAI.*403/],
  [new Error("OpenAI OAuth token response has invalid refresh_token"), /凭据.*不完整/],
  [new Error("OpenAI OAuth grant did not include chatgpt.tokens.use.direct"), /订阅.*权限/],
  [new Error("ChatGPT authorization failed: access_denied"), /未获授权.*工作空间.*套餐/],
  [new Error("fetch failed", { cause: Object.assign(new Error(secret), { code: "ECONNRESET" }) }), /网络/],
  [new Error("Credential store modify failed for openai", { cause: new Error(secret) }), /保存.*目录/],
] as const) {
  test("授权回跳后只告诉网页失败原因，不带原文 " + expected, async () => {
    const web = await open(temp(), false, async () => { throw reason; });
    await web.begin();
    web.finish();
    expect((await web.until("failed")).chatgpt.message).toMatch(expected);
  });
}

test("取消会中止 Pi，迟到的回调和上一轮贴的网址不能完成新登录；安装编号保持不变", async () => {
  const web = await open();
  const attempt = await web.begin();
  expect((await web.post({ act: "login" })).status).toBe(409);
  expect((await web.post({ act: "cancel", attempt })).status).toBe(200);
  expect(web.signal()?.aborted).toBe(true);
  web.finish();
  await web.until("off");
  const next = await web.begin();
  expect(next).not.toBe(attempt);
  expect(web.devices[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(web.devices[1]).toBe(web.devices[0]);
  expect((await web.post({ act: "paste", attempt, url: callback })).status).toBe(409);
  expect((await web.post({ act: "paste", attempt: next, url: callback.replace("fake-state", "wrong") })).status).toBe(409);
  expect(web.pasted()).toBe("");
  expect((await web.post({ act: "paste", attempt: next, url: callback })).status).toBe(200);
  await web.until("ready");
  expect(web.pasted()).toBe(callback);
  await web.get("trace");
});

test("贴网址后换令牌失败，错误、进度、坏 JSON 和网址都不进返回值、网页、流水或日志", async () => {
  const logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
  try {
    const web = await open();
    const attempt = await web.begin();
    const bad = await fetch(web.url + "/api/chatgpt", { method: "POST", headers: { "content-type": "application/json" }, body: secret });
    expect(bad.status).toBe(409);
    expect(await bad.text()).not.toContain(secret);
    await web.post({ act: "paste", attempt, url: callback + "-invalid" });
    expect((await web.until("failed")).chatgpt.message).toMatch(/没|失败/);
    expect(readFileSync(at(web.dir), "utf8")).not.toContain(secret);
    await web.get("trace");
    expect(Bun.inspect(logs.map(log => log.mock.calls))).not.toContain(secret);
  } finally { for (const log of logs) log.mockRestore(); }
});

test("开机后没人说话也会提前续，Pi 换下来的两把钥匙都存好，主脑和帮手共用，重启不再续一次", async () => {
  const dir = temp();
  seed(dir);
  const web = await open(dir);
  const { choices } = await web.until("ready");
  const [main, helper] = choices.filter(one => one.provider === "openai");
  expect(main && helper).toBeDefined();
  expect(web.refreshed).toEqual([credential("old").refresh]);
  expect(statSync(at(dir)).mode & 0o777).toBe(0o600);
  const renewed = credential("new");
  expect(JSON.parse(readFileSync(at(dir), "utf8")).openai).toMatchObject({ access: renewed.access, refresh: renewed.refresh });
  web.fake.setResponses([say("好"), say("好")]);
  expect((await web.post({ main, helper }, "models")).status).toBe(200);
  expect(web.sent).toEqual([renewed.access, renewed.access]);
  expect(readFileSync(join(dir, "settings.json"), "utf8")).not.toContain(secret);
  await web.stop();
  const again = await open(dir);
  expect(await again.until("ready")).toMatchObject({ main, helper });
  expect(again.refreshed).toEqual([]);
  expect(again.core.options.brain.model.provider).toBe("openai");
});

test("续不动了要重新登录，不显示原始错误，也不改用按量付费的钥匙", async () => {
  const dir = temp();
  seed(dir);
  failRefresh.add(dir);
  const log = spyOn(console, "error");
  try {
    const web = await open(dir);
    const { chatgpt, choices } = await web.until("relogin");
    expect(chatgpt.message).toContain("重新登录");
    expect(choices.some(one => one.provider === "openai")).toBe(false);
    expect(web.sent).toEqual([]);
    await web.get("trace");
    expect(Bun.inspect(log.mock.calls)).not.toContain(secret);
  } finally { log.mockRestore(); }
});

test("续期时断了网不算登录失效，网好了自己接上；正在用的说连不上，不叫人重新登录", async () => {
  const dir = temp();
  seed(dir);
  let online = false, tick = () => {};
  const every = spyOn(globalThis, "setInterval").mockImplementation(((run: () => void) => { tick = run; return 0; }) as never);
  const fake = fauxProvider({ provider: "openai" });
  fake.setResponses([say("好")]);
  try {
    const chatgpt = await openChatGPT(dir, { login: async () => credential(), streamSimple: fake.provider.streamSimple,
      refresh: async () => { if (!online) throw new TypeError("fetch failed " + secret); return credential("new"); } });
    chatgpt.start(() => {});
    await Bun.sleep(50);
    expect(chatgpt.view()).toMatchObject({ status: "checking", message: expect.stringContaining("自动") });
    const brain = await chatgpt.make(chatgpt.models[0]);
    const ask = () => brain.runtime.completeSimple(brain.model, { messages: [{ role: "user", content: "在吗", timestamp: 1 }] });
    const reply = await ask();
    expect(reply.errorMessage).toContain("连不上模型服务");
    expect(isRetryableAssistantError(reply)).toBe(true);
    expect(chatgpt.view().status).toBe("checking");
    online = true;
    tick();
    await Bun.sleep(50);
    expect(chatgpt.view()).toEqual({ status: "ready" });
    expect((await ask()).stopReason).toBe("stop");
    await chatgpt.close();
  } finally { every.mockRestore(); }
});

test("服务忙和对话太长，Pi 认得出要重试还是压缩，原文不往下传", async () => {
  const dir = temp(), fake = fauxProvider({ provider: "openai" });
  mkdirSync(join(dir, "chatgpt"));
  writeFileSync(at(dir), JSON.stringify({ openai: credential() }));
  const chatgpt = await openChatGPT(dir, { login: async () => credential(), refresh: async () => credential(), streamSimple: fake.provider.streamSimple });
  const brain = await chatgpt.make(chatgpt.models[0]);
  const fail = async (errorMessage: string) => {
    fake.setResponses([say("", { stopReason: "error", errorMessage: errorMessage + " " + secret })]);
    const reply = await brain.runtime.completeSimple(brain.model, { messages: [{ role: "user", content: "在吗", timestamp: 1 }] });
    expect(JSON.stringify(reply)).not.toContain(secret);
    return [isRetryableAssistantError(reply), isContextOverflow(reply)];
  };
  expect(await fail("OpenAI API error (503): overloaded")).toEqual([true, false]);
  expect(await fail("Your input exceeds the context window of this model")).toEqual([false, true]);
  expect(await fail("subscription_sharing_usage_limit_exceeded 429")).toEqual([false, false]);
  await chatgpt.close();
});

test("用完额度、退出及退出后重开，都不转去付费；错误中即使有裸令牌也不留在流水里", async () => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-" + secret;
  try {
    const web = await open();
    await web.begin();
    web.finish();
    const main = (await web.until("ready")).choices.find(one => one.provider === "openai")!;
    web.fake.setResponses([say("好"), say("", { stopReason: "error", errorMessage: "OpenAI API error (429): subscription_sharing_usage_limit_exceeded " + credential().access })]);
    expect((await web.post({ main }, "models")).status).toBe(200);
    web.core.ownerSays("在吗", "网页");
    await web.core.idle();
    expect(await web.get("state")).toContain("额度");
    expect((await web.state()).chatgpt.status).toBe("limited");
    expect(web.core.loop.nextAt()).toBeUndefined();
    web.core.ownerSays("还有个问题", "网页");
    await web.core.idle();
    await web.get("trace");
    expect(web.sent).toEqual([credential().access, credential().access]);
    web.fake.appendResponses([say("恢复了")]);
    expect((await web.post({ act: "resume" })).status).toBe(200);
    await web.until("ready");
    web.core.tick();
    await web.core.idle();
    expect(web.sent).toEqual([credential().access, credential().access, credential().access]);
    await web.post({ act: "logout" });
    await web.until("off");
    web.core.ownerSays("再试", "网页");
    await web.core.idle();
    expect(await web.get("state")).toContain("登录 ChatGPT");
    expect(web.sent).toHaveLength(3);
    await web.stop();
    const again = await open(web.dir);
    expect((await again.state()).main).toEqual(main);
    again.core.ownerSays("还在吗", "网页");
    await again.core.idle();
    expect(again.sent).toEqual([]);
    expect(await again.get("state")).toContain("登录 ChatGPT");
  } finally {
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
  }
});

test("试问遇到 Pi 的 401，提示重登 ChatGPT，原来的 Codex 仍可用", async () => {
  const web = await open();
  await web.begin();
  web.finish();
  const helper = (await web.until("ready")).choices.find(one => one.provider === "openai")!;
  web.fake.setResponses([say("", { stopReason: "error", errorMessage: "OpenAI API error (401): " + credential().access })]);
  const answer = await web.post({ helper }, "models");
  expect(answer.status).toBe(409);
  expect(answer.error).toContain("重新登录 ChatGPT");
  expect((await web.until("relogin")).helper).toEqual(codex);
  await web.begin();
  web.finish();
  await web.until("ready");
  await web.get("trace");
});

test("升级前只有 Codex，照用本机只读登录和原来的选择，过期也不写回", async () => {
  const dir = temp(), home = temp(), previous = process.env.CODEX_HOME;
  const token = (exp: number) => "fake." + Buffer.from(JSON.stringify({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "test" } })).toString("base64url") + ".fake";
  const file = join(home, "auth.json");
  const keep = (exp: number) => {
    const body = JSON.stringify({ tokens: { access_token: token(exp), refresh_token: secret } });
    writeFileSync(file, body);
    return body;
  };
  process.env.CODEX_HOME = home;
  try {
    const exp = Math.floor(Date.now() / 1000) + 7200, before = keep(exp);
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ models: { main: codex } }));
    const lab = keepLab(await startLab({ dir, port: 0, home: dir, real: false, models: { main: "gpt-6-sol", helper: "gpt-6-sol" } }));
    const { runtime, model } = lab.core.options.brain;
    expect([model.provider, model.id]).toEqual([codex.provider, codex.model]);
    expect((await runtime.getAuth(model))?.auth.apiKey).toBe(token(exp));
    expect(readFileSync(file, "utf8")).toBe(before);
    const after = keep(1);
    await expect(runtime.getAuth(model)).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe(after);
    if (existsSync(at(dir))) expect(readFileSync(at(dir), "utf8")).not.toContain(secret);
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test("登录后命令可以在 work 干活，但看不到、改不了玄武自己的 ChatGPT 登录", async () => {
  const web = await open();
  const cover = await veil(web.dir, ["work", "skills"], []);
  if (!cover && process.platform !== "darwin") return;
  expect(cover).toBeDefined();
  await web.begin();
  web.finish();
  await web.until("ready");
  const file = at(web.dir), before = readFileSync(file, "utf8");
  const run = openCommand({ command: 'echo 好了; cat ../chatgpt/auth.json; echo x > ../chatgpt/auth.json', cwd: join(web.dir, "work"), env: { PATH: "/usr/bin:/bin" }, logs: join(web.dir, "logs"), cover });
  expect((await run.done).code).not.toBe(0);
  expect(run.output()).toContain("好了");
  expect(run.output()).not.toContain(secret);
  expect(readFileSync(file, "utf8")).toBe(before);
});

test("上手时登录 ChatGPT，试问通过才接上主脑和帮手", async () => {
  const web = await open();
  await web.begin();
  web.finish();
  const choice = (await web.until("ready")).choices.find(one => one.provider === "openai")!;
  expect(choice).toBeDefined();
  web.fake.setResponses([say("好")]);
  expect((await web.post({ step: "models", choice }, "onboarding")).status).toBe(200);
  expect(JSON.parse(await web.get("state"))).toMatchObject({ onboarding: "devices", models: { main: choice, helper: choice } });
  expect(web.sent).toHaveLength(1);
});
