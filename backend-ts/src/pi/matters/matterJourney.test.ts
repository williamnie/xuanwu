/**
 * 用构造的收件箱消息重放 #396。分拣和 PI 只替换模型，贯穿真实的 SQLite、工具、审批、手机及 Web 路由。
 * 额外跑已打开的 Chrome 页面：先构建 frontend，再把 XUANWU_E2E_PLAYWRIGHT 指向本机 playwright/index.mjs。
 */
import { expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import type { AppFeedPage } from "../../app/appContract.ts";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { deliverAppContactMessage } from "../contact/appContactDelivery.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getPiAction, listPiActions, upsertPiGuardianWatchdogStatus } from "../../db/repositories/pi.ts";
import { EventBus } from "../../events/bus.ts";
import { staticWebResponse } from "../../http/staticWeb.ts";
import { buildConfig } from "../../config/env.ts";
import { createDefaultRouter, registerSystemStatusRoute } from "../../http/server.ts";
import { useFauxPi } from "../../testing/fauxPi.ts";
import { at, say, useMatterChat } from "../../testing/matterChat.ts";
import { buildTriageJob } from "../inbox/inboxScheduler.ts";
import { runInboxTriage } from "../inbox/triageRunner.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { runMatterSessions } from "./matterSession.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { listMatters, matterForEntity, pendingMatterEvents, readMatterView } from "./matterStore.ts";

const open = useMatterChat("matter-journey-");
const modelFor = useFauxPi("journey-396");
const mobile = "xuanwu-mobile";
const topic = "小林明天发工作台打字机效果样式";
const stopWords = "你不用再查这个了";
const noStop = () => fauxAssistantMessage(JSON.stringify({ quote: "", scope: "", work: "" }));
const stop = () => fauxAssistantMessage(JSON.stringify({ quote: stopWords, scope: "whole", work: "w1" }));
const question = "设计包已经收到，录屏也需要核对吗？";
const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

// 录屏参数核对用一个 1 像素 PNG，保留 #396 的 ffprobe 参数，不带真实附件。
const probe = "ffprobe -v error -show_entries format=duration:stream=codec_name,width,height -of default=noprint_wrappers=1 './demo.png'";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR5kAAAAASUVORK5CYII=";
// 只包含一个空文件的 ZIP。文件名只在真实执行 unzip 后才能从审批结果读到。
const archive = "UEsDBBQAAAAAALd2mF0AAAAAAAAAAAAAAAAXAAAAYXBwcm92YWwtcmVzdWx0LTM5Ni50eHRQSwECFAMUAAAAAAC3dphdAAAAAAAAAAAAAAAAFwAAAAAAAAAAAAAAgAEAAAAAYXBwcm92YWwtcmVzdWx0LTM5Ni50eHRQSwUGAAAAAAEAAQBFAAAANQAAAAAA";

async function segment(db: RunnerDatabase, sec: number, texts: string[], decision: Record<string, unknown>) {
  const messages = texts.map((text, i) => say(db, `design-${sec}-${i}`, sec + i, "lin", text));
  const now = at(sec + 60);
  const job = buildTriageJob(db, getInboxChat(db, messages[0]!.inboxChatId)!, now);
  const result = await runInboxTriage(db, job, new AbortController().signal, {
    now: () => now, rules: { compiled: "", hash: "" },
    model: async () => ({ output: { summary: "设计稿", decisions: [{
      event_refs: messages.map(msg => `e${msg.eventId}`), confidence: 0.95, risk: "low", ...decision
    }] } })
  });
  expect(result.status).toBe("applied");
  syncMatterLinks(db, { now });
  return messages.map(msg => matterForEntity(db, "external_event", msg.eventId));
}

async function setup(withdraw = true) {
  const db = await open();
  const bus = new EventBus();
  const faux = modelFor(db);
  const router = createDefaultRouter({ database: db, bus });
  async function api<T>(path: string, body?: object): Promise<T> {
    const result = await router.handle(new Request("http://localhost/api/" + path, body ? {
      method: "POST", headers: { "content-type": "application/json", "x-runner-actor": "user:mobile" }, body: JSON.stringify(body)
    } : {}));
    if (!result.ok) throw Error(`${path}: ${result.status} ${await result.text()}`);
    return await result.json() as T;
  }
  const [id] = await segment(db, 0, [topic], {
    conclusion: "remember", reason: topic, memories: [{ kind: "commitment", text: topic }]
  });
  if (!id) throw Error("missing commitment");
  expect(readMatterView(db, id)).toMatchObject({ status: "waiting_others", waiting_person_key: "demo-im:lin" });
  const incoming = await segment(db, 300, ["[文件] design.zip", "[文件] demo.mov", "主要是昨天说的这里"], {
    conclusion: "remember", reason: "对方已按约交付", memories: [{ kind: "episode", text: "小林交付了样式和录屏" }],
    matter: { ref: "m1" }, ...(withdraw ? { withdraw: [{ ref: "m1", reason: "样式和录屏已收到" }] } : {})
  });
  expect(incoming).toEqual([id, id, id]);
  const dir = dirname(db.path);
  writeFileSync(join(dir, "demo.png"), Buffer.from(png, "base64"));
  writeFileSync(join(dir, "design.zip"), Buffer.from(archive, "base64"));
  const run = () => runMatterSessions(db, { runtime: { bus } });
  const shell = (command = "unzip -l './design.zip'") => tool("host_shell", { command, cwd: dir, reason: "核对设计包" });
  const actions = () => listPiActions(db, {}).filter(a => a.conversation_id === matterConversationId(id) && a.action_type.startsWith("host.shell_"));
  const feed = () => api<AppFeedPage>("app/feed");
  const chat = (text: string) => api("app/messages", { text });
  const web = () => api<{ transcript: Array<{ text: string; role: string }> }>("pi/conversations/" + mobile);
  async function approve(program = "unzip") {
    const pending = actions().filter(a => a.status === "pending" && JSON.parse(a.payload_json).command.startsWith(program + " "));
    expect(pending).toHaveLength(1);
    const cardId = "action:" + pending[0]!.id;
    const card = (await feed()).items.find(item => item.type === "card" && item.card.id === cardId);
    if (card?.type !== "card") throw Error("mobile approval missing");
    await api(`app/cards/${encodeURIComponent(cardId)}/decision`, { decision: "approve_always", expected_updated_at: card.card.updated_at });
    const action = getPiAction(db, pending[0]!.id)!;
    expect(action.status).toBe("completed");
    const expected = program === "unzip" ? "approval-result-396.txt" : "codec_name=png";
    expect(JSON.parse(action.result_json)).toMatchObject({ exit_code: 0, stdout: expect.stringContaining(expected) });
  }
  return { db, id, faux, router, bus, api, run, feed, shell, actions, approve, chat, web, dir };
}

test("promised files → background approval → result once → App stop → queued and late messages stay silent", async () => {
  const { db, id, faux, run, shell, actions, approve, chat, web, feed, dir } = await setup();
  expect(readMatterView(db, id)!.status).toBe("in_progress");
  expect(pendingMatterEvents(db).map(e => e.kind)).toEqual(["waited_reply"]);
  faux.setResponses([() => shell(), () => fauxAssistantMessage("已申请读取清单")]);
  expect(await run()).toMatchObject({ status: "ran", waiting: 1, fallback: 0 });
  expect((await run()).status).toBe("skipped");
  await approve();
  let next = "";
  faux.setResponses([
    ctx => {
      next = JSON.stringify(ctx.messages.at(-1));
      return shell("mkdir should-not-run");
    },
    () => fauxAssistantMessage("等你确认")
  ]);
  expect(await run()).toMatchObject({ status: "ran", waiting: 1, fallback: 0 });
  expect(next).toContain("approval-result-396.txt");
  expect(next).not.toContain("waited_reply");
  const pending = actions().filter(a => a.status === "pending");
  expect(pending).toHaveLength(1);
  expect((await run()).status).toBe("skipped");

  let context = "", lookup = "";
  faux.setResponses([
    noStop,
    ctx => {
      context = JSON.stringify(ctx);
      return tool("matter_list", { query: "小林 消息 样式 设计 验收" });
    },
    ctx => {
      lookup = JSON.stringify(ctx.messages.at(-1));
      return fauxAssistantMessage("正在核对小林发来的设计包");
    }
  ]);
  await chat("你在查什么呢");
  expect(context).toContain(`matter:${id} `);
  expect(context).toContain(topic);
  expect(lookup).toContain(topic);
  faux.setResponses([
    stop,
    () => fauxAssistantMessage("已停止检查设计包")
  ]);
  await chat(stopWords);
  expect(readMatterView(db, id)!.status).toBe("dropped");
  expect(getPiAction(db, pending[0]!.id)?.status).toBe("rejected");
  const late = await segment(db, 600, ["再补充一段演示"], {
    conclusion: "direct_task", purpose: "查看录屏", reason: "检查设计", matter: { ref: "m1" }
  });
  expect(late).toEqual([id]);
  for (let i = 0; i < 2; i++) expect((await run()).status).toBe("skipped");
  expect(pendingMatterEvents(db)).toEqual([]);
  expect(actions()).toHaveLength(2);
  expect(existsSync(join(dir, "should-not-run"))).toBe(false);
  expect(listMatters(db)).toHaveLength(0);
  expect((await feed()).items.some(item => item.type === "card" && item.id.startsWith("action:"))).toBe(false);
  expect((await web()).transcript.at(-1)?.text).toBe("已停止检查设计包");
}, 15000);

test("Always Allow on the phone is honored by the real background policy only for the authorized read", async () => {
  const { db, id, faux, shell, run, approve, actions, dir } = await setup(false);
  faux.setResponses([() => shell(), () => fauxAssistantMessage("已申请")]);
  expect((await run()).waiting).toBe(1);
  await approve();
  faux.setResponses([() => shell(), () => shell("unzip './design.zip'"), () => fauxAssistantMessage("等待确认")]);
  expect((await run()).waiting).toBe(1);
  expect(actions().filter(a => a.status === "completed")).toHaveLength(2);
  const pending = actions().filter(a => a.status === "pending");
  expect(pending).toHaveLength(1);
  expect(JSON.parse(pending[0]!.payload_json).command).toBe("unzip './design.zip'");
  expect(existsSync(join(dir, "approval-result-396.txt"))).toBe(false);
  expect(readMatterView(db, id)!.events.filter(e => e.kind === "action_result")).toHaveLength(1);
}, 15000);

test.skipIf(!Bun.which("ffprobe"))("two mobile grants return both outputs once, then both reads run without another card", async () => {
  const { id, dir, faux, run, approve, actions, db } = await setup();
  const pair = () => fauxAssistantMessage(["unzip -l './design.zip'", probe].map(command =>
    fauxToolCall("host_shell", { command, cwd: dir, reason: "查看本地文件" })), { stopReason: "toolUse" });
  faux.setResponses([pair, () => fauxAssistantMessage("等批准")]);
  expect((await run()).waiting).toBe(1);
  await approve("ffprobe");
  await approve("unzip");
  let returned = "";
  faux.setResponses([
    ctx => { returned = JSON.stringify(ctx.messages.at(-1)); return pair(); },
    () => tool("matter_deliver", { matter_id: id, mode: "silent", text: "" }),
    () => fauxAssistantMessage("核对完成")
  ]);
  expect(await run()).toMatchObject({ status: "ran", waiting: 0, fallback: 0 });
  expect(returned).toContain("approval-result-396.txt");
  expect(returned).toContain("codec_name=png");
  expect(returned).not.toContain("waited_reply");
  expect(actions().map(a => a.status)).toEqual(Array(4).fill("completed"));
  expect((await run()).status).toBe("skipped");
  expect(readMatterView(db, id)!.events.filter(e => e.kind === "action_result")).toHaveLength(2);
}, 15000);

test("a background question reaches the App and the already open Web conversation exactly once", async () => {
  const { faux, id, router, bus, run, chat, feed, api, web, shell, approve, db, dir } = await setup(false);
  const initial = "会话已经打开";
  faux.setResponses([noStop, () => fauxAssistantMessage(initial)]);
  await chat("在吗");
  expect((await web()).transcript.at(-1)?.text).toBe(initial);

  async function deliver() {
    faux.setResponses([() => shell(), () => fauxAssistantMessage("等批准")]);
    expect((await run()).waiting).toBe(1);
    await approve();
    faux.setResponses([
      () => tool("matter_ask_user", { matter_id: id, question }),
      () => fauxAssistantMessage("已询问")
    ]);
    const events: string[] = [];
    const unsubscribe = bus.observe(event => {
      if (event.conversationId === mobile) events.push(event.type);
    });
    try {
      expect(await run()).toMatchObject({ status: "ran", fallback: 0 });
    } finally {
      unsubscribe();
    }
    expect(events).toContain("app.feed_changed");
    expect((await feed()).items.filter(item => item.type === "message" && item.text === question)).toHaveLength(1);
    expect((await web()).transcript.filter(item => item.text === question)).toHaveLength(1);
  }
  const playwright = process.env.XUANWU_E2E_PLAYWRIGHT;
  async function stopFromPhone() {
    let received = "";
    faux.setResponses([
      stop,
      ctx => {
        received = JSON.stringify(ctx.messages);
        return fauxAssistantMessage("已停止检查设计包");
      }
    ]);
    await chat(stopWords);
    expect(received).toContain(`[matter_id=${id}]`);
    expect(received).toContain(question);
    expect(readMatterView(db, id)?.status).toBe("dropped");
    expect((await run()).status).toBe("skipped");
    const history = (await web()).transcript;
    expect(history.filter(item => item.text === question)).toHaveLength(1);
    expect(history.at(-1)?.text).toBe("已停止检查设计包");
  }
  if (!playwright) {
    await deliver();
    return stopFromPhone();
  }

  // 浏览器走临时服务的真实 SSE 和详情接口，不模拟事件，也不连接用户运行中的玄武。
  const dist = join(import.meta.dir, "../../../../frontend/dist");
  expect(existsSync(join(dist, "index.html"))).toBe(true);
  const heartbeat = new Date().toISOString();
  upsertPiGuardianWatchdogStatus(db, {
    checked_components_json: [{ component: "outbox", status: "ok" }],
    last_seen_at: heartbeat, last_success_at: heartbeat
  });
  registerSystemStatusRoute(router, { authToken: "", database: db, config: buildConfig({ stateDir: dirname(db.path) }) });
  await api("pi/onboarding/dismiss", { dismissed: true });
  const { chromium } = await import(playwright);
  const browser = await chromium.launch({ channel: process.env.XUANWU_E2E_BROWSER || "chrome", headless: true });
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1", idleTimeout: 30,
    async fetch(request) {
      if (request.method !== "GET") return new Response(null, { status: 405 });
      if (new URL(request.url).pathname.startsWith("/api/")) return router.handle(request);
      return (await staticWebResponse(request, dist)) ?? new Response(null, { status: 404 });
    }
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    await page.addInitScript(() => localStorage.setItem("xuanwu-auth-token", "fixture"));
    await page.goto(`${server.url}#/ask-xuanwu?conversationId=${mobile}`);
    const thread = page.locator(".pi-chat-thread");
    await thread.getByText(initial, { exact: true }).waitFor({ timeout: 6000 });
    let reloads = 0;
    page.on("load", () => reloads++);
    // 另一进程只共享 SQLite，不能靠当前进程的 bus 或切换焦点来通知 Web。
    const worker = await openDatabase({ stateDir: dir, dbPath: db.path });
    const message = "另一个后台会话的通知";
    try {
      deliverAppContactMessage(worker, {
        idempotencyKey: "app:worker:other", sourceKind: "pi_user_notice", text: message, summary: message
      });
    } finally {
      worker.close();
    }
    expect((await web()).transcript.at(-1)?.text).toBe(message);
    const workerNotice = thread.getByText(message, { exact: true });
    await workerNotice.waitFor({ timeout: 16000 });
    expect(await workerNotice.count()).toBe(1);

    await deliver();
    const notice = thread.getByText(question, { exact: true });
    await notice.waitFor({ timeout: 5000 });
    expect(await notice.count()).toBe(1);
    await stopFromPhone();
    await thread.getByText("已停止检查设计包", { exact: true }).waitFor({ timeout: 5000 });
    expect(await notice.count()).toBe(1);

    expect(reloads).toBe(0);
  } finally {
    await browser.close();
    server.stop(true);
  }
}, 40000);

test("a phone closure invalidates a stale approval and a tool reply still in flight", async () => {
  const { db, id, api, router, shell, faux, run, actions, feed } = await setup(false);
  let close!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>(resolve => { close = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  faux.setResponses([
    () => shell(),
    async () => {
      started();
      await blocked;
      return tool("matter_ask_user", { matter_id: id, question });
    },
    () => fauxAssistantMessage("迟到的追问")
  ]);
  const turn = run();
  try {
    await Promise.race([ready, turn.then(() => { throw Error("turn ended before the approval was posted"); })]);
    const [action] = actions();
    expect(action?.status).toBe("pending");
    const path = "app/cards/" + encodeURIComponent("action:" + action!.id);
    const card = await api<{ updated_at: string }>(path);
    await api(`app/matters/${id}/status`, { status: "dropped", reason: "已转交其他同事" });
    const stale = await router.handle(new Request("http://localhost/api/" + path + "/decision", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve", expected_updated_at: card.updated_at })
    }));
    expect([404, 409]).toContain(stale.status);
  } finally {
    close();
    await turn;
  }
  expect(actions().map(a => a.status)).toEqual(["rejected"]);
  const later = await segment(db, 960, ["工作台打字机效果样式的补充文件"], {
    conclusion: "direct_task", purpose: "核对工作台打字机效果样式", reason: "继续核对", matter: { ref: "m1" }
  });
  expect(later).toEqual([id]);
  expect((await run()).status).toBe("skipped");
  expect(readMatterView(db, id)?.status).toBe("dropped");
  expect((await feed()).items.some(item => item.type === "message" && item.text === question)).toBe(false);
}, 15000);

test("a text-only 'stopped' reply cannot reach the phone or Web while approval is still live", async () => {
  const { id, faux, shell, run, router, feed, web, db, actions } = await setup(false);
  faux.setResponses([() => shell(), () => fauxAssistantMessage("等待批准")]);
  expect((await run()).waiting).toBe(1);
  const falseClaim = "已经彻底停掉了这件事";
  // 对话模型只作出口头承诺，额外判断也没有提供可用的目标，不能把承诺当成执行凭据。
  faux.setResponses([fauxAssistantMessage("invalid"), fauxAssistantMessage(falseClaim), fauxAssistantMessage("invalid")]);
  const response = await router.handle(new Request("http://localhost/api/app/messages", {
    method: "POST", headers: { accept: "text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ text: stopWords })
  }));
  const stream = await response.text();
  expect(stream).toContain("event: completed");
  const phone = (await feed()).items.flatMap(item => item.type === "message" && item.role === "xuanwu" ? [item.text] : []);
  const transcript = (await web()).transcript;
  expect(readMatterView(db, id)!.status).not.toBe("dropped");
  expect(actions().map(a => a.status)).toEqual(["pending"]);
  expect(stream).not.toContain(falseClaim);
  expect(phone.join("")).not.toContain(falseClaim);
  expect(transcript.map(item => item.text).join("")).not.toContain(falseClaim);
  expect(transcript.at(-1)?.role).toBe("assistant");
  expect(phone).toContain(transcript.at(-1)!.text);
}, 15000);

test("a follow-up without a model ref cannot restart the stopped commitment, but a new topic can", async () => {
  const { id, db, faux, chat, run } = await setup(false);
  faux.setResponses([
    noStop,
    () => tool("matter_stop", { matter_id: id, quote: stopWords }),
    () => fauxAssistantMessage("停止")
  ]);
  await chat(stopWords);
  expect(readMatterView(db, id)?.status).toBe("dropped");
  const followup = await segment(db, 900, ["工作台打字机效果样式还有这个录屏"], {
    conclusion: "direct_task", reason: "补充资料", purpose: "检查工作台打字机效果样式"
  });
  expect(followup).toEqual([id]);
  expect((await run()).status).toBe("skipped");
  const [other] = await segment(db, 1100, ["请查一下支付回调的日志"], {
    conclusion: "direct_task", reason: "查询支付", purpose: "检查支付回调"
  });
  expect(other).toBeTruthy();
  expect(other).not.toBe(id);
  expect(pendingMatterEvents(db).map(event => event.matter_id)).toEqual([other!]);
});
