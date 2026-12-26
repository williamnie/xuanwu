import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { closeWeb, lab, openWeb, talk } from "../exam/web.ts";

afterEach(closeWeb);

async function disconnected(errorMessage: string) {
  const web = await openWeb([say("", { stopReason: "error", errorMessage }), say("好了"), say("")]);
  lab!.core.options.simulated = true; // 跟模拟台一样，不让 Pi 在内部等几秒又消耗下一条假回答。
  return web;
}

// Pi 会把普通的 429 也写成不带时间的 usage limit，不能凭空报一个恢复时间。
const cases = [
  ["额度用完", "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.", /额度.*42\s*分钟/],
  ["没给恢复时间", "You have hit your ChatGPT usage limit.", /额度.*稍后/],
  ["登录过期", "Credential store read failed for openai-codex: codex_login_expired", /登录.*过期.*玄武.*电脑.*重新登录 Codex/],
  ["没登录", "codex_login_missing", /没.*登录.*玄武.*电脑.*重新登录 Codex/],
  ["登录信息无效", "codex_login_invalid_token", /玄武.*电脑.*重新登录 Codex/],
  ["网络超时", "Codex SSE response headers timed out after 30000ms", /网络.*再试/],
  ["网络断开", "fetch failed: connect ECONNREFUSED 127.0.0.1:443", /网络.*再试/],
  ["服务出错", "503 Service Unavailable", /服务.*再试/],
  ["其他", "An unknown error occurred", /模型暂时连不上/],
] as const;

for (const [name, why, expected] of cases) {
  test(`模型停了：${name}，网页和对话说同一个原因，原文只在流水里`, async () => {
    const errorMessage = `${why}\nAuthorization: Bearer fake-private-token\napi_key=sk-fake-private-key`;
    const web = await disconnected(errorMessage);
    await web.post("say", { text: "在吗" });
    const state = await web.until(s => !!s.problem && talk(s, "system").length > 0);
    const [notice] = talk(state, "system");
    expect(state.problem).toMatch(expected);
    expect(notice).toContain(state.problem!);
    expect(notice).toContain("恢复了接着办");
    expect(notice.replaceAll("Codex", "")).not.toMatch(/[a-zA-Z_]/);
    if (name === "没给恢复时间") expect(notice).not.toMatch(/\d/);
    expect(state.journal.some(line => line.tone === "error" && line.text.includes(why))).toBe(true);
    expect(JSON.stringify(state)).not.toContain("fake-private");
  });
}

test("处理别人的来信时断线，只在网页提示，恢复后提示消失", async () => {
  const web = await disconnected("WebSocket closed");
  await web.post("world", { kind: "message", name: "小林", text: "周会改到三点" });
  const state = await web.until(s => !!s.problem);
  expect(talk(state, "system")).toEqual([]);
  expect(state.problem).toMatch(/网络.*再试/);
  await web.post("say", { text: "在吗" });
  expect((await web.until(s => !s.thinking && talk(s, "reply").length > 0)).problem).toBeNull();
});
