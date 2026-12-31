import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import type { Brain } from "../model.ts";
import { feedOf } from "../app/feed.ts";
import type { Site } from "../packages/remote/remote.ts";
import type { Heard } from "../packages/remote/ear.ts";
import type { DirectResult, DirectStart } from "../packages/remote/directNode.ts";
import type { DirectOptions } from "../packages/remote/direct.ts";
import { type Lab, startLab } from "./server.ts";

let dir = "", lab: Lab | undefined;
afterEach(async () => { await lab?.stop(); lab = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function fixture(sorter?: Brain, review?: FauxResponseStep) {
  dir = mkdtempSync(join(tmpdir(), "xw-direct-web-"));
  const { brain } = await fauxBrain(review ? [review] : []);
  brain.online = !!review;
  const starts: DirectStart[] = [], replies: unknown[] = [];
  const remote: Heard[] = [];
  let dropped = false, result: DirectResult | undefined;
  const laptop: Site = { name: "电脑乙", id: "node_b", async ask(ask) {
    if (ask.do === "list") return [...remote];
    if (ask.do === "directAgents") return { agents: [{ id: "codex", models: [{ id: "test-model" }] }] };
    if (ask.do === "directStart") {
      starts.push(ask.input);
      await Bun.sleep(15);
      const heard = { agent: ask.input.agent, id: crypto.randomUUID(), cwd: "/src/demo", project: "demo", branch: "test", host: "host-b",
        title: "看看", said: "好", promptAt: Date.now() - 100, stopAt: Date.now(), ended: false, busy: false };
      remote.unshift(heard);
      result = { heard, update: { message_id: ask.input.message_id, status: "completed", text: heard.said } };
      if (dropped) throw new Error("回执丢失");
      return result;
    }
    if (ask.do === "directResult") return result?.update.message_id === ask.message_id ? result : null;
    if (ask.do === "read") return [{ user: starts.at(-1)!.text, assistant: remote[0].said, at: remote[0].promptAt }];
    if (ask.do === "inspect") return { can_reply: true };
    if (ask.do === "send") {
      replies.push(ask.input);
      return { status: "completed", message_id: ask.input.message_id };
    }
    return null;
  } };
  const local: Site = { name: "本机", id: "local", async ask(ask) {
    if (ask.do === "list") return [];
    if (ask.do === "directAgents") return { agents: [{ id: "claude", models: [{ id: "sonnet" }] }] };
    throw new Error("不应在本机打开");
  } };
  const sites = [local, laptop];
  // 日报也会用帮手，不能让它抢走这轮会话的假答复。
  if (sorter) await Bun.write(join(dir, "settings.json"), JSON.stringify({ plugins: { diary: { on: false } } }));
  const web = lab = await startLab({ dir, home: dir, port: 0, brain, sorter, sites: () => sites });
  const repo = { path: "/src/demo", remote: "example.test/org/demo" };
  const project = web.projects.register(laptop.name, repo, "示例", { agent: "codex", model: "test-model" });
  web.projects.register(local.name, { ...repo, path: "~/demo" }, "");
  const page = async (key: string) => (await fetch(web.url + "/api/page?id=remote&item=" + encodeURIComponent(key))).json();
  const post = (change: object, desktop = true) => fetch(web.url + "/api/subject", { method: "POST",
    headers: { "content-type": "application/json", origin: web.url, ...(desktop ? { "sec-xuanwu-workspace": "1" } : {}) },
    body: JSON.stringify(change) });
  const options = await page("new") as DirectOptions;
  expect(options.targets).toHaveLength(2);
  const target = options.targets.find(row => row.machineKey === laptop.id)!;
  expect(target).toMatchObject({ projectId: project.id, machine: laptop.name, path: repo.path, agent: "codex", model: "test-model" });
  const body = { op: "createSession", requestId: crypto.randomUUID(), target: target.id, agent: "codex", model: "test-model", text: "  先看看\n不要修改  " };
  return { web, project, laptop, sites, starts, replies, page, post, body, options, drop: () => { dropped = true; } };
}

test("从项目直接发原话到所选电脑，连点和丢回执都只开一次，不经过玄武主对话，下一句接原会话", async () => {
  const { web, options, starts, replies, page, post, body, drop } = await fixture();
  expect(options.machines.find(m => m.key === "node_b")?.agents).toEqual([{ id: "codex", models: [{ id: "test-model" }] }]);
  drop();
  const results = await Promise.all([post(body), post(body)]);
  const first = await results[0].json();
  expect(first.subjectKey).toMatch(/^session:[0-9a-f]{64}$/);
  expect((await (await post(body)).json()).subjectKey).toBe(first.subjectKey);
  expect(starts).toEqual([{ message_id: expect.any(String), agent: "codex", folder: "/src/demo", text: body.text, model: "test-model" }]);
  expect((await post({ ...body, text: "顶替" })).status).toBe(409);
  expect((await page("")).sessions).toMatchObject([{ subject_key: first.subjectKey, machine_key: "node_b" }]);
  const detail = await page(first.subjectKey);
  expect(detail.turns).toMatchObject([{ user: body.text, assistant: "好" }]);
  expect(detail.messages).toMatchObject([{ status: "completed", turn_seq: 1 }]);
  expect((await post({ op: "replySession", requestId: crypto.randomUUID(), subjectKey: first.subjectKey, version: detail.version, text: "下一句" })).status).toBe(200);
  for (let i = 0; i < 30 && !replies.length; i++) { web.core.tick(); await Bun.sleep(30); }
  expect(replies).toMatchObject([{ session_id: detail.resume_command.split(" ").at(-1), text: "下一句", cwd: "/src/demo" }]);
  expect(web.core.store.all("select * from conversation where how='owner'")).toHaveLength(0);
});

for (const { text, reply, needsOwner } of [
  { text: "hi", reply: "Hi! The `feature/demo` branch is clean, and the last commit is a merge. What would you like to work on?", needsOwner: false },
  { text: "把导出的报表发给客户", reply: "报表已导出。还缺客户的收件地址，发给我之后才能寄出。", needsOwner: true },
]) test("Agents 新建 Claude 会话只问一次帮手，" + (needsOwner ? "没有问号的求助也进待办" : "hi 问候保持未读，不进待办或触发桌宠来找人"), async () => {
  const inputs: unknown[] = [], release = Promise.withResolvers<void>();
  const judge: FauxResponseStep = async context => {
    const message = context.messages.find(one => one.role === "user");
    inputs.push(typeof message?.content === "string" ? JSON.parse(message.content) : message);
    await release.promise;
    return fauxAssistantMessage(JSON.stringify({ needsOwner }));
  };
  const helper = await fauxBrain([judge, judge], "direct-helper");
  const reviews: unknown[] = [];
  const { web, laptop, post, page, body } = await fixture(helper.brain, context => {
    const message = context.messages.find(m => m.role === "user");
    reviews.push(typeof message?.content === "string" ? JSON.parse(message.content) : message);
    return fauxAssistantMessage(JSON.stringify({ needsOwner }));
  });
  const ask = laptop.ask;
  laptop.ask = async request => {
    if (request.do === "directAgents") return { agents: [{ id: "claude", models: [{ id: "sonnet" }] }] };
    if (request.do === "directStart") {
      const result = await ask(request) as DirectResult;
      Object.assign(result.heard, { title: "示例会话", said: reply });
      return { heard: result.heard, update: { message_id: request.input.message_id, status: "completed", text: reply } };
    }
    return ask(request);
  };
  const response = await post({ ...body, agent: "claude", model: "sonnet", text });
  expect(response.status).toBe(200);
  const { subjectKey } = await response.json();
  const waiting = Number(needsOwner);
  const snapshot = async () => {
    const { sessions } = await page("");
    const state = await (await fetch(web.url + "/api/state")).json();
    const view = state.pages.find((p: { id: string }) => p.id === "remote").view;
    const feed = feedOf(web.core, 0);
    const card = feed.items.find(item => item.type === "card" && item.card.subject_ref.id === subjectKey);
    return { sessions, state, view, feed, card };
  };
  const pending = await snapshot();
  try {
    expect(pending.view.sessionMarks).toEqual([[subjectKey, expect.any(Number)]]);
    expect(pending.state.subjectCounts.waiting).toBe(0);
    expect(pending.state.subjectNotices).toEqual([]);
    expect(pending.view.asking).toBe(0);
    expect(pending.sessions).toMatchObject([{ subject_key: subjectKey, asking: false }]);
    expect(pending.feed.status.waiting).toBe(0);
    expect(pending.card).toBeUndefined();
    for (let i = 0; i < 60 && !inputs.length; i++) { web.core.tick(); await Bun.sleep(10); }
    // 分支名中的路径会被隐去，问候末尾的原话应保留。
    expect(inputs).toEqual([{ request: text, reply: needsOwner ? reply : expect.stringContaining("What would you like to work on?") }]);
  } finally { release.resolve(); }

  for (let i = 0; i < 60; i++) {
    const result = await snapshot();
    if (result.card && result.view.asking === waiting) break;
    await Bun.sleep(10);
  }
  for (let i = 0; i < 2; i++) {
    const { sessions, state, view, feed, card } = await snapshot();
    expect(view.sessionMarks).toEqual(pending.view.sessionMarks);
    expect(reviews).toEqual(needsOwner ? [{ context: expect.any(Object), request: text, reply }] : []);
    expect(view.asking).toBe(waiting);
    expect(sessions).toMatchObject([{ subject_key: subjectKey, asking: needsOwner }]);
    expect(state.subjectCounts.waiting).toBe(waiting);
    expect(state.subjectNotices).toMatchObject(needsOwner ? [{ session: subjectKey, question: reply }] : []);
    expect(feed.status.waiting).toBe(waiting);
    expect(card).toMatchObject({ card: needsOwner ? { kind: "decide", tone: "wait" } : { kind: "delivered", tone: "done" } });
  }
  expect(inputs).toHaveLength(1);
  expect(helper.left()).toBe(1);
  expect(web.core.options.brain.failures).toBe(0);
  expect(web.core.store.all("select * from conversation where how='owner'")).toHaveLength(0);
});

test("网页、越权路径、坏模型、未装的 Agent、同名换机、隐藏项目均不得开会话", async () => {
  const { web, project, laptop, post, body, starts } = await fixture();
  expect((await post(body, false)).status).toBe(403);
  for (const change of [{ cwd: "/tmp" }, { policy: {} }, { model: "--bad" }, { text: "  " }, { text: "/approve" }, { agent: "claude" }]) {
    expect((await post({ ...body, requestId: crypto.randomUUID(), ...change })).ok).toBe(false);
  }
  laptop.id = "new-b";
  expect((await post(body)).status).toBe(409);
  laptop.id = "node_b";
  web.projects.set(project.id, { hidden: true });
  expect((await post({ ...body, requestId: crypto.randomUUID() })).status).toBe(409);
  expect(starts).toHaveLength(0);
});

test("没有登记的项目也能从自己的会话开新聊，原电脑下线不落到本机", async () => {
  const { sites, starts, post, body, page } = await fixture();
  const ask = sites[1].ask;
  sites[1].ask = async request => request.do === "list" ? [{ agent: "claude", id: "old", cwd: "/src/other", project: "other", branch: "", host: "host-b",
    title: "上次", said: "好", promptAt: 10, stopAt: 20, ended: false }] : ask(request);
  const target = ((await page("new")) as DirectOptions).targets.find(t => t.project === "other");
  expect(target).toMatchObject({ machineKey: "node_b", path: "/src/other" });
  sites.pop();
  expect((await post({ ...body, target: target!.id })).status).toBe(409);
  expect(starts).toHaveLength(0);
});

test("首句原样交给指定 Agent，凭据不留在中枢的会话登记里", async () => {
  const { post, body, starts } = await fixture();
  const text = "检查本地配置 token=fixture-private-value";
  expect((await post({ ...body, text })).status).toBe(200);
  expect(starts[0].text).toBe(text);
  expect(await Bun.file(join(dir, "plugins/remote/book.json")).text()).not.toContain("fixture-private-value");
});

test("Codex 新会话从项目带出思考与 Fast，首句交到原机且重试只能用同一设置", async () => {
  const { web, laptop, project, starts, page, body, post } = await fixture();
  web.projects.set(project.id, { effort: "high", speed: "fast" });
  const ask = laptop.ask;
  laptop.ask = async request => request.do === "directAgents" ? {
    codexSettings: true, agents: [{ id: "codex", models: [
      { id: "test-model", efforts: ["low", "high"], fast: true }, { id: "slow", efforts: ["low"], fast: false },
    ] }],
  } : ask(request);
  const options = await page("new") as DirectOptions;
  expect(options.targets.find(t => t.id === body.target)).toMatchObject({ effort: "high", speed: "fast" });
  expect(options.machines.find(m => m.key === laptop.id)).toMatchObject({ codexSettings: true });
  for (const settings of [{ speed: "priority" }, { effort: "guess" }, { effort: "max" }, { model: "slow", speed: "fast" }]) {
    expect((await post({ ...body, ...settings })).ok).toBe(false);
  }
  const request = { ...body, effort: "high", speed: "fast" };
  expect((await post(request)).status).toBe(200);
  expect((await post(request)).status).toBe(200);
  expect((await post({ ...request, effort: "low" })).status).toBe(409);
  expect((await post({ ...request, speed: "standard" })).status).toBe(409);
  expect(starts).toMatchObject([{ model: "test-model", effort: "high", speed: "fast" }]);
});

test("远端不支持 Codex 新设置时明确拒绝，普通对话继续可用，不能给其他 Agent 带上设置", async () => {
  const { starts, post, body, options } = await fixture();
  expect((await post({ ...body, speed: "fast" })).status).toBe(409);
  expect((await post({ ...body, agent: "claude", target: options.targets.find(row => row.machineKey === "local")!.id, model: "sonnet", effort: "high" })).status).toBe(409);
  expect(starts).toHaveLength(0);
  expect((await post(body)).status).toBe(200);
  expect(starts).toHaveLength(1);
});

test("首轮还在执行时工作台就能看到档位，默认模型的额外思考档也可以用于续聊", async () => {
  const { laptop, body, post, page, replies, web } = await fixture();
  const ask = laptop.ask;
  const models = [{ id: "test-model", efforts: ["ultra"], fast: true, isDefault: true }];
  const directSettings = { effort: "ultra", speed: "fast" } as const;
  let message_id = "";
  laptop.ask = async request => {
    if (request.do === "directAgents") return { codexSettings: true, agents: [{ id: "codex", models }] };
    if (request.do === "directStart") {
      const result = await ask(request) as DirectResult;
      message_id = result.update.message_id;
      return { ...result, update: { message_id, status: "running" } };
    }
    if (request.do === "status") return { message_id, status: "completed" };
    if (request.do === "inspect") return { can_reply: true, directSettings, models };
    return ask(request);
  };
  const { subjectKey } = await (await post({ ...body, model: undefined, ...directSettings })).json();
  const current = await page(subjectKey);
  expect(current.continuation).toMatchObject({ can_reply: false, directSettings });
  for (let i = 0; i < 40 && !(await page(subjectKey)).continuation.can_reply; i++) { web.core.tick(); await Bun.sleep(25); }
  expect((await post({ op: "replySession", requestId: crypto.randomUUID(), subjectKey, version: current.version,
    text: "再想一下", settings: { effort: "ultra", speed: "standard" } })).status).toBe(200);
  for (let i = 0; i < 40 && !replies.length; i++) { web.core.tick(); await Bun.sleep(25); }
  expect(replies).toMatchObject([{ settings: { effort: "ultra", speed: "standard" } }]);
});
