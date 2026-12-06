import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { flushAppPush } from "../../app/appPush.ts";
import { checkAppContract, type AppFeedPage } from "../../app/appContract.ts";
import { writeUserSchedule } from "../../pi/contact/userSchedule.ts";
import { createRequestHandler } from "../server.ts";
import { pushMessage, type SessionPushNotice } from "../../app/fcm.ts";
const setup = autonomyFixture("xuanwu-agent-sessions-test-");

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const report = (event: "prompt" | "stop" | "end", at: string, text?: string, session = "sess-1") => ({
  agent: "codex", event, session_id: session, at, machine: "xiaobei-linux", cwd: "/home/xiaobei/xuanwu", branch: "feat/mobile-app",
  ...(text === undefined ? {} : { text })
});

test("hook token only posts reports, phone token cannot report; revoking stops reports", async () => {
  const f = await setup();
  const handle = createRequestHandler(f.router, "master", { database: f.db });
  const call = async (path: string, token: string, init: { method?: string; json?: unknown } = {}) => (await handle(new Request(`http://127.0.0.1:3008${path}`, {
    method: init.method ?? "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: init.json === undefined ? undefined : JSON.stringify(init.json)
  }))).status;
  const minted = await f.call("/api/agent-sessions/tokens", { method: "POST", json: { machine: "xiaobei-linux" } });
  expect(minted.status).toBe(200);
  const hook = minted.body as { token: string; device: { id: string } };
  const phone = createDeviceToken(f.db, "phone");
  const post = (token: string, body: unknown) => call("/api/agent-sessions/report", token, { method: "POST", json: body });
  expect(await post(hook.token, report("prompt", ago(1000), "hi"))).toBe(200);
  expect(await post(phone.token, report("prompt", ago(1000), "hi"))).toBe(403);
  expect(await post("master", report("prompt", ago(1000), "hi"))).toBe(403);
  expect(await post(hook.token, { ...report("prompt", ago(1000)), session_id: "../x" })).toBe(400);
  expect(await call("/api/app/feed", hook.token)).toBe(403);
  expect(await call("/api/auth/devices", hook.token)).toBe(403);
  expect(await call("/api/agent-sessions/report", hook.token)).toBe(403);
  await f.call(`/api/auth/devices/${hook.device.id}`, { method: "DELETE" });
  expect(await post(hook.token, report("prompt", ago(1000), "hi"))).toBe(401);
});

test("finished turn shows a card only when unanswered for two minutes; phone reads the session and dismisses it", async () => {
  const f = await setup();
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  const phone = createDeviceToken(f.db, "phone");
  const auth = { authorization: `Bearer ${phone.token}` };
  const post = (body: unknown) => f.call("/api/agent-sessions/report", { method: "POST", headers: { authorization: `Bearer ${hook.token}` }, json: body });
  const feed = async () => (await f.call("/api/app/feed", { headers: auth })).body as AppFeedPage;
  const sessionCards = async () => (await feed()).items.flatMap(item => item.type === "card" && item.card.subject_ref.type === "agent_session" ? [item.card] : []);

  // Answered on the desktop within the window: no card.
  await post([report("prompt", ago(10 * 60_000), "修一下首页错位"), report("stop", ago(9 * 60_000), "改好了"), report("prompt", ago(8 * 60_000), "再补个测试")]);
  expect(await sessionCards()).toHaveLength(0);
  // Fresh finish: still inside the window.
  await post(report("stop", ago(30_000), "测试补好了\n\n全部通过"));
  expect(await sessionCards()).toHaveLength(0);
  // Unanswered plain completion: stays out of main feed, available in /api/app/agent-sessions.
  f.db.sqlite.run("update external_agent_sessions set last_turn_at=?", [ago(3 * 60_000)]);
  expect(await sessionCards()).toHaveLength(0);
  expect((await feed()).status.waiting).toBe(0);

  const list = (await f.call("/api/app/agent-sessions", { headers: auth })).body as { contract: string; sessions: Array<Record<string, unknown>> };
  expect(checkAppContract("app.agent_session_list.v1", list)).toEqual([]);
  expect(list.sessions).toHaveLength(1);
  expect(list.sessions[0]).toMatchObject({ id: "codex:sess-1", agent: "codex", project: "xuanwu", title: "修一下首页错位", summary: "全部通过", open: true, asking: false });

  const session = (await f.call(`/api/app/agent-sessions/${encodeURIComponent("codex:sess-1")}`, { headers: auth })).body as Record<string, unknown>;
  expect(checkAppContract("app.agent_session.v1", session)).toEqual([]);
  expect(session).toMatchObject({ project: "xuanwu", open: true, title: "修一下首页错位", resume_command: "codex resume sess-1" });
  expect((session.turns as unknown[]).map(turn => [(turn as { user?: string }).user, (turn as { assistant?: string }).assistant]))
    .toEqual([["修一下首页错位", "改好了"], ["再补个测试", "测试补好了\n\n全部通过"]]);
  expect((await f.call("/api/app/agent-sessions/nope", { headers: auth })).status).toBe(404);

  // When the agent asks the user, it enters the main feed as a decide card and can be dismissed.
  await post([report("prompt", ago(6 * 60_000), "继续"), report("stop", ago(5 * 60_000), "改完了，要不要我直接提交？")]);
  const [card] = await sessionCards();
  expect(card).toBeDefined();
  expect(checkAppContract("app.card.v1", card)).toEqual([]);
  expect(card!).toMatchObject({ id: "agent_session:codex:sess-1", kind: "decide", tone: "wait", label: "codex · 在问你", headline: "修一下首页错位",
    body: "改完了，要不要我直接提交？", source: "xuanwu · feat/mobile-app · xiaobei-linux", primary_navigation: { action: "open_session" }, secondary: [{label:"先不看",decision:"approve"}], resume_command:"codex resume sess-1" });
  expect((await f.call(`/api/app/cards/${encodeURIComponent(card!.id)}/decision`, { method: "POST", headers: auth, json: { decision: "reject", reason: "ignore", expected_updated_at: card!.updated_at } })).status).toBe(400);
  expect((await f.call(`/api/app/cards/${encodeURIComponent(card!.id)}/decision`, { method: "POST", headers: auth, json: { decision: "approve", expected_updated_at: card!.updated_at } })).status).toBe(200);
  expect(await sessionCards()).toHaveLength(0);

  // A later unanswered question brings the card back; plain completion stays in the sessions list only.
  f.db.sqlite.run("update external_agent_sessions set seen_at=?", [ago(7 * 60_000)]); // dismissed a while ago
  await post([report("prompt", ago(4 * 60_000), "继续"), report("stop", ago(3 * 60_000), "还要继续修吗？"), report("end", ago(2 * 60_000))]);
  expect((await sessionCards())[0]?.headline).toBe("修一下首页错位");
});

test("native session title survives later replies; plain completion leaves feed and answering on desktop removes card", async () => {
  const f = await setup();
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  const post = (body: unknown) => f.call("/api/agent-sessions/report", { method: "POST", headers: { authorization: `Bearer ${hook.token}` }, json: body });
  const cards = async () => ((await f.call("/api/app/feed")).body as AppFeedPage).items.flatMap(item => item.type === "card" && item.card.subject_ref.type === "agent_session" ? [item.card] : []);
  await post([{ ...report("prompt", ago(10 * 60_000), "Overview"), session_title: "移动端验收" }, report("stop", ago(9 * 60_000), "## 结果\n\n已提交并推送 movo-mobile，1,446 项测试通过。未做真机验收。\n\n要不要我接着做真机验收？")]);
  expect((await cards())[0]).toMatchObject({ kind: "decide", headline: "移动端验收", body: "要不要我接着做真机验收？" });
  // 变成普通完成后离开主信息流，仍在 /api/app/agent-sessions 保留原标题。
  await post(report("stop", ago(8 * 60_000), "结果：\n已提交并推送 movo-mobile，1,446 项测试通过。未做真机验收。"));
  expect(await cards()).toHaveLength(0);
  const list = (await f.call("/api/app/agent-sessions")).body as { sessions: Array<{ title: string }> };
  expect(list.sessions[0]?.title).toBe("移动端验收");
  // 再次问你进入信息流；用户在电脑上接着说后不再出卡。
  await post(report("stop", ago(7 * 60_000), "需要我现在发版吗？"));
  expect((await cards())[0]).toMatchObject({ kind: "decide", headline: "移动端验收" });
  await post(report("prompt", ago(6 * 60_000), "好，继续"));
  expect(await cards()).toHaveLength(0);
});

test("secrets are redacted, long replies clipped, only the last 20 turns kept", async () => {
  const f = await setup();
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  const post = (body: unknown) => f.call("/api/agent-sessions/report", { method: "POST", headers: { authorization: `Bearer ${hook.token}` }, json: body });
  await post(report("prompt", ago(60_000), "token is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"));
  await post(report("stop", ago(50_000), "x".repeat(20_000)));
  const turn = f.db.sqlite.query<{ user_text: string; assistant_text: string }, []>("select user_text,final_message as assistant_text from agent_turns where origin='desktop_hook' and provider='codex'").get()!;
  expect(turn.user_text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  expect(turn.assistant_text.length).toBeLessThanOrEqual(16_001);
  for (let i = 0; i < 25; i++) await post(report("prompt", ago(40_000 - i), `q${i}`));
  expect(f.db.sqlite.query<{ n: number }, []>("select count(*) n from agent_turns where origin='desktop_hook' and provider='codex'").get()!.n).toBe(20);
});

test("a direct final question enters waiting, preserves revision, and can be dismissed without Inbox reasons", async () => {
  const f=await setup(), hook=createDeviceToken(f.db,"hook","agent_report"), phone=createDeviceToken(f.db,"phone");
  const finished=ago(4*60_000);
  await f.call("/api/agent-sessions/report",{method:"POST",headers:{authorization:`Bearer ${hook.token}`},json:[
    report("prompt",ago(5*60_000),"  检查手机推送\n这里是任务细节"),report("stop",finished,"## 过程\n\n已检查配置。\n\n需要我先加一条测试推送吗？")
  ]});
  const page=(await f.call("/api/app/feed")).body as AppFeedPage;
  const card=page.items.flatMap(item=>item.type==="card"&&item.card.subject_ref.type==="agent_session"?[item.card]:[])[0]!;
  expect(card).toMatchObject({kind:"decide",tone:"wait",label:"codex · 在问你",headline:"检查手机推送",updated_at:finished});
  expect(card.body).toBe("需要我先加一条测试推送吗？");
  expect(page.status.waiting).toBe(1);
  expect((await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`,{method:"POST",headers:{authorization:`Bearer ${phone.token}`},json:{decision:"open_session",expected_updated_at:card.updated_at}})).status).toBe(400);
  expect((await f.call(`/api/app/cards/${encodeURIComponent(card.id)}/decision`,{method:"POST",headers:{authorization:`Bearer ${phone.token}`},json:{decision:"approve",expected_updated_at:card.updated_at}})).status).toBe(200);
  expect(((await f.call("/api/app/feed")).body as AppFeedPage).status.waiting).toBe(0);
});

test("plain session completion never pushes; question pushes once and same-kind edits do not resend", async () => {
  const f=await setup(), hook=createDeviceToken(f.db,"hook","agent_report");
  createDeviceToken(f.db,"phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where scope='app'");
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  const post=(body:unknown)=>f.call("/api/agent-sessions/report",{method:"POST",headers:{authorization:`Bearer ${hook.token}`},json:body});
  const now=new Date();
  const lines:Array<string | undefined>=[];
  const sender={send:async(token:string,card:string,count:number,group:string,line?:string,session?:SessionPushNotice)=>{lines.push(pushMessage(token,card,count,group,line,session).message.notification.body);return "OK" as const;}};
  // 普通完成不推送
  await post([report("prompt",ago(20*60_000),"帮我修复"),report("stop",ago(19*60_000),"已完成。")]);
  await flushAppPush(f.db,sender,now);
  expect(lines).toEqual([]);
  // 转为「在问你」后推送一次
  await post([report("prompt",ago(18*60_000),"继续检查"),report("stop",ago(17*60_000),"是否需要我继续部署？")]);
  await flushAppPush(f.db,sender,new Date(+now+61_000));
  expect(f.db.sqlite.query("select kind,pending from app_push_cards where id='agent_session:codex:sess-1'").get()).toEqual({kind:"decide",pending:0});
  // 同为 decide 的后续编辑不重推
  await post(report("stop",ago(16*60_000),"要不要我先补测试？"));
  await flushAppPush(f.db,sender,new Date(+now+122_000));
  expect(lines).toEqual(["继续检查 — 在问你"]);
  // 回到普通完成后也不推送
  await post(report("stop",ago(15*60_000),"已完成，全部通过。"));
  await flushAppPush(f.db,sender,new Date(+now+183_000));
  expect(lines).toEqual(["继续检查 — 在问你"]);
  expect(f.db.sqlite.query("select count(*) as n from app_push_deliveries where card_id='agent_session:codex:sess-1'").get()).toEqual({n:1});
});

test("unseen question session pushes its redacted prompt title once, grouped by session, never the reply", async () => {
  const f = await setup();
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  createDeviceToken(f.db, "phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where scope='app'");
  writeUserSchedule(f.db, { off_duty: { hold_notices: false } });
  await f.call("/api/agent-sessions/report", { method: "POST", headers: { authorization: `Bearer ${hook.token}` },
    json: [report("prompt", ago(5 * 60_000), "做点事"), report("stop", ago(4 * 60_000), "secret reply body\n\n要继续吗？")] });
  const sent: unknown[][] = [];
  const sender = { send: async (...args: unknown[]) => { sent.push(args); return "OK" as const; } };
  await flushAppPush(f.db, sender); await flushAppPush(f.db, sender);
  expect(sent).toHaveLength(1);
  expect(sent[0]![1]).toBe("agent_session:codex:sess-1");
  expect(sent[0]![4]).toBeUndefined();
  const notification=pushMessage(sent[0]![0] as string,sent[0]![1] as string,sent[0]![2] as number,sent[0]![3] as string,undefined,sent[0]![5] as SessionPushNotice).message.notification;
  expect(notification).toEqual({title:"codex · xuanwu",body:"做点事 — 在问你"});
  expect(JSON.stringify(sent)).not.toContain("secret reply body");
});

test("coalesced session notifications use the latest turn title with redaction and no session metadata", async () => {
  const f=await setup(), hook=createDeviceToken(f.db,"hook","agent_report");
  createDeviceToken(f.db,"phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where scope='app'");
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  const post=(body:unknown)=>f.call("/api/agent-sessions/report",{method:"POST",headers:{authorization:`Bearer ${hook.token}`},json:body});
  const notifications:Array<{title:string;body?:string}>=[];
  const sender={send:async(token:string,card:string,count:number,group:string,line?:string,session?:SessionPushNotice)=>{
    notifications.push(pushMessage(token,card,count,group,line,session).message.notification);return "OK" as const;
  }};
  const now=new Date();
  await post([report("prompt",ago(20*60_000),"第一轮"),report("stop",ago(19*60_000),"第一轮要继续吗？")]);
  await flushAppPush(f.db,sender,now);
  await flushAppPush(f.db,sender,new Date(+now+10_000),{contract:"app.v1",status:{waiting:0,running:0},items:[]});
  const secret="sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
  await post([report("prompt",ago(18*60_000),"中间标题"),report("stop",ago(17*60_000),"中间回复")]);
  await flushAppPush(f.db,sender,new Date(+now+20_000));
  await post([report("prompt",ago(16*60_000),`检查 token is ${secret}`),report("stop",ago(15*60_000),"PRIVATE ASSISTANT REPLY\n\n是否需要我继续？")]);
  await flushAppPush(f.db,sender,new Date(+now+30_000));
  expect(notifications).toHaveLength(1);
  await flushAppPush(f.db,sender,new Date(+now+61_000));
  expect(notifications).toHaveLength(2);
  expect(notifications[1]).toEqual({title:"codex · xuanwu",body:"检查 token [redacted] — 在问你"});
  const text=JSON.stringify(notifications);
  for(const forbidden of [secret,"PRIVATE ASSISTANT REPLY","feat/mobile-app","xiaobei-linux","/home/xiaobei/xuanwu","中间标题"]) expect(text).not.toContain(forbidden);
});

test("session notify mode: immediate pushes question at once and skips leave-app grace, off never pushes, unseen waits two minutes", async () => {
  const f = await setup();
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  const phone = createDeviceToken(f.db, "phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where scope='app'");
  writeUserSchedule(f.db, { off_duty: { hold_notices: false } });
  const handle = createRequestHandler(f.router, "master", { database: f.db });
  const setMode = async (mode: unknown) => (await handle(new Request("http://localhost/api/app/settings/session-notify", {
    method: "POST", headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" }, body: JSON.stringify({ session_notify: mode })
  })));
  const post = (body: unknown) => f.call("/api/agent-sessions/report", { method: "POST", headers: { authorization: `Bearer ${hook.token}` }, json: body });
  const sent: string[] = [];
  const sender = { send: async (_token: string, card: string) => { sent.push(card); return "OK" as const; } };

  // 默认：刚问完 10 秒不出卡、不推送。
  await post([report("prompt", ago(60_000), "修一下"), report("stop", ago(10_000), "改好了，要我现在提交吗？")]);
  await flushAppPush(f.db, sender);
  expect(sent).toEqual([]);

  expect((await setMode("soon")).status).toBe(400);
  const updated = await (await setMode("immediate")).json() as { session_notify: string };
  expect(updated.session_notify).toBe("immediate");
  // 刚离开 App（还在 60 秒宽限期内）也立即推送「在问你」会话卡。
  const now = Date.now();
  f.db.sqlite.run("update app_devices set online_until=0, offline_since=? where scope='app'", [now - 5_000]);
  await flushAppPush(f.db, sender, new Date(now));
  expect(sent).toEqual(["agent_session:codex:sess-1"]);

  // 不推送：新「在问你」会话照常（2 分钟后）出卡，但不推送。
  expect((await setMode("off")).status).toBe(200);
  await post([report("prompt", ago(5 * 60_000), "再看看", "sess-2"), report("stop", ago(4 * 60_000), "看完了，要接着改吗？", "sess-2")]);
  const page = await f.call("/api/app/feed");
  expect(JSON.stringify(page.body)).toContain("agent_session:codex:sess-2");
  await flushAppPush(f.db, sender, new Date(now + 120_000));
  expect(sent).toEqual(["agent_session:codex:sess-1"]);
  expect(checkAppContract("app.settings.v1", (await (await handle(new Request("http://localhost/api/app/settings", { headers: { authorization: `Bearer ${phone.token}` } }))).json()))).toEqual([]);
});
