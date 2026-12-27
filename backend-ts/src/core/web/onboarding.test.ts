import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { Store } from "../db.ts";
import { fauxBrain } from "../exam/faux.ts";
import { closeWeb, dirs, enter, keepLab, talk } from "../exam/web.ts";
import { newCode } from "./browsers.ts";
import type { ModelDefaults } from "./models.ts";
import { startLab } from "./server.ts";
import type { State } from "./state.ts";

afterEach(closeWeb);
const codex = { provider: "openai-codex", model: "gpt-6.2-astra" };
const missing = async (): Promise<never> => { throw new Error("codex_login_missing"); };
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-first-"));
  dirs.push(dir);
  return dir;
}
async function open(dir: string, overrides: Partial<ModelDefaults> = {}, real = false) {
  const lab = keepLab(await startLab({ dir, home: dir, port: 0, real,
    models: { main: codex.model, helper: "gpt-6.2-sol", make: missing, ...overrides } }));
  lab.core.options.simulated = true;
  const cookie = real ? await enter(lab.url, newCode(dir)) : "";
  const state = async () => await (await fetch(lab.url + "/api/state", { headers: { cookie } })).json() as State;
  const post = (body: object, path = "onboarding") => fetch(lab.url + "/api/" + path, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { ...lab, state, post };
}

test("没有 Codex 也能开网页，先认浏览器，再试模型；失败或跳步都留在第一步", async () => {
  const dir = temp();
  const web = await open(dir, {}, true);
  expect((await fetch(web.url)).ok).toBe(true);
  expect((await fetch(web.url + "/api/alive")).ok).toBe(true);
  expect((await fetch(web.url + "/api/state")).status).toBe(401);
  expect((await web.state()).onboarding).toBe("models");
  expect((await web.post({ step: "devices" })).status).toBe(409);
  expect((await web.post({ step: "models" })).status).toBe(409);
  expect((await web.post({ step: "models", choice: codex })).status).toBe(409);
  await web.stop();
  expect((await (await open(dir)).state()).onboarding).toBe("models");
});

test("新目录只试问一次自填接口，主脑和帮手都接上；后面几步不做也能往下走，重开从没做完的那步接着", async () => {
  const dir = temp(), calls: string[] = [];
  const keyFetch = async (request: Request) => {
    calls.push(await request.text());
    const data = { choices: [{ index: 0, delta: { role: "assistant", content: "我在" }, finish_reason: "stop" }] };
    return new Response("data: " + JSON.stringify(data) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  const web = await open(dir, { keyFetch });
  const key = { act: "save", provider: "custom", name: "假模型", baseUrl: "http://localhost:8765/v1", model: "fake" };
  expect((await web.post({ step: "models", key })).ok).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("在吗");
  const choice = { provider: "key:custom", model: "fake" };
  expect(await web.state()).toMatchObject({ onboarding: "tools", models: { main: choice, helper: choice } });
  expect((await web.post({ step: "tools" })).ok).toBe(true);
  expect((await web.post({ step: "devices" })).ok).toBe(true);
  expect((await web.post({ step: "devices" })).status).toBe(409);
  await web.stop();
  const again = await open(dir, { keyFetch });
  expect((await again.state()).onboarding).toBe("projects");
  expect((await again.post({ step: "projects" })).ok).toBe(true);
  expect((await again.state()).onboarding).toBe("plugins");
  expect((await again.post({ step: "plugins" })).ok).toBe(true);
  expect((await again.state()).onboarding).toBeUndefined();
  expect((await again.post({ text: "你好" }, "say")).ok).toBe(true);
  await again.core.idle();
  expect(talk(await again.state(), "reply")).toContain("我在");
  await again.stop();
  expect((await (await open(dir, { keyFetch })).state()).onboarding).toBeUndefined();
});

test("沿用默认 Codex 也必须收到回答，试通后能马上对话", async () => {
  const answers = [say(""), say("好"), say("收到")];
  const make = async () => (await fauxBrain([() => answers.shift()!, () => answers.shift()!])).brain;
  const web = await open(temp(), { make });
  const connect = () => web.post({ step: "models", choice: codex });
  expect((await connect()).status).toBe(409);
  expect((await web.state()).onboarding).toBe("models");
  expect((await connect()).ok).toBe(true);
  expect((await web.state()).onboarding).toBe("tools");
  expect((await web.post({ text: "试一下" }, "say")).ok).toBe(true);
  await web.core.idle();
  expect(talk(await web.state(), "reply")).toContain("收到");
});

test("老目录只有对话库或只有设置都不出引导", async () => {
  const dir = temp(), old = new Store(join(dir, "xuanwu.db"));
  old.insert("conversation", { at: Date.now(), channel: "网页", how: "reply", text: "老对话" });
  old.close();
  const web = await open(dir);
  expect((await web.state()).onboarding).toBeUndefined();
  expect(talk(await web.state(), "reply")).toContain("老对话");
  expect((await web.post({ step: "models", choice: codex })).status).toBe(409);
  await web.stop();
  const other = temp();
  writeFileSync(join(other, "settings.json"), '{"dailyUsdAlert":12}');
  expect((await (await open(other)).state()).onboarding).toBeUndefined();
});

test("上手时接口不认密钥，不能进入下一步、存下密钥或把它带回网页", async () => {
  const secret = "fake-" + crypto.randomUUID();
  const dir = temp();
  const web = await open(dir, { keyFetch: async () => Response.json({ error: { message: secret } }, { status: 401 }) });
  const response = await web.post({ step: "models", key: { act: "save", provider: "openai", apiKey: secret } });
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain(secret);
  const state = await web.state();
  expect(state.onboarding).toBe("models");
  expect(JSON.stringify(state)).not.toContain(secret);
  expect(await Bun.file(join(dir, "chatgpt/api-keys.json")).exists()).toBe(false);
});

test("引导能返回上一步、随时先用起来，以后还能从设置里重走一遍；接模型那步不能靠返回绕过去", async () => {
  const web = await open(temp(), { make: async () => (await fauxBrain([() => say("好"), () => say("好")])).brain });
  expect((await web.post({ step: "models", back: true })).status).toBe(409);
  expect((await web.post({ step: "models", leave: true })).status).toBe(409);
  expect((await web.post({ again: true })).status).toBe(409);
  expect((await web.post({ step: "models", choice: codex })).ok).toBe(true);
  expect((await web.post({ step: "tools", back: true })).status).toBe(409);
  await web.post({ step: "tools" });
  expect((await web.post({ step: "devices", back: true })).ok).toBe(true);
  expect((await web.state()).onboarding).toBe("tools");
  expect((await web.post({ step: "tools", leave: true })).ok).toBe(true);
  expect((await web.state()).onboarding).toBeUndefined();
  expect((await web.post({ again: true })).ok).toBe(true);
  expect((await web.state()).onboarding).toBe("tools");
});
