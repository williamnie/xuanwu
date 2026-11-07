import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { flushAppPush } from "../../app/appPush.ts";
import { checkAppContract, type AppFeedPage } from "../../app/appContract.ts";
import { writeUserSchedule } from "../../pi/contact/userSchedule.ts";
import { createRequestHandler } from "../server.ts";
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
  // Unanswered for more than two minutes.
  f.db.sqlite.run("update external_agent_sessions set last_turn_at=?", [ago(3 * 60_000)]);
  const [card] = await sessionCards();
  expect(card).toBeDefined();
  expect(checkAppContract("app.card.v1", card)).toEqual([]);
  expect(card!).toMatchObject({ id: "agent_session:codex:sess-1", kind: "delivered", tone: "run", headline: "codex 在 xuanwu 跑完了，等你看看",
    body: "测试补好了\n全部通过", source: "xuanwu · feat/mobile-app · xiaobei-linux", primary: { decision: "approve" }, secondary: [] });
  expect((await feed()).status.waiting).toBe(0);

  const session = (await f.call(`/api/app/agent-sessions/${encodeURIComponent("codex:sess-1")}`, { headers: auth })).body as Record<string, unknown>;
  expect(checkAppContract("app.agent_session.v1", session)).toEqual([]);
  expect(session).toMatchObject({ project: "xuanwu", open: true, title: "修一下首页错位", resume_command: "codex resume sess-1" });
  expect((session.turns as unknown[]).map(turn => [(turn as { user?: string }).user, (turn as { assistant?: string }).assistant]))
    .toEqual([["修一下首页错位", "改好了"], ["再补个测试", "测试补好了\n\n全部通过"]]);
  expect((await f.call("/api/app/agent-sessions/nope", { headers: auth })).status).toBe(404);

  expect((await f.call(`/api/app/cards/${encodeURIComponent(card!.id)}/decision`, { method: "POST", headers: auth, json: { decision: "reject", reason: "ignore", expected_updated_at: card!.updated_at } })).status).toBe(400);
  expect((await f.call(`/api/app/cards/${encodeURIComponent(card!.id)}/decision`, { method: "POST", headers: auth, json: { decision: "approve", expected_updated_at: card!.updated_at } })).status).toBe(200);
  expect(await sessionCards()).toHaveLength(0);

  // A later unanswered turn brings the card back.
  f.db.sqlite.run("update external_agent_sessions set seen_at=?", [ago(7 * 60_000)]); // dismissed a while ago
  await post([report("prompt", ago(6 * 60_000), "继续"), report("stop", ago(5 * 60_000), "完成"), report("end", ago(4 * 60_000))]);
  expect((await sessionCards())[0]?.headline).toBe("codex 在 xuanwu 跑完了，会话已关");
});

test("secrets are redacted, long replies clipped, only the last 20 turns kept", async () => {
  const f = await setup();
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  const post = (body: unknown) => f.call("/api/agent-sessions/report", { method: "POST", headers: { authorization: `Bearer ${hook.token}` }, json: body });
  await post(report("prompt", ago(60_000), "token is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"));
  await post(report("stop", ago(50_000), "x".repeat(20_000)));
  const turn = f.db.sqlite.query<{ user_text: string; assistant_text: string }, []>("select * from external_agent_turns").get()!;
  expect(turn.user_text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  expect(turn.assistant_text.length).toBeLessThanOrEqual(16_001);
  for (let i = 0; i < 25; i++) await post(report("prompt", ago(40_000 - i), `q${i}`));
  expect(f.db.sqlite.query<{ n: number }, []>("select count(*) n from external_agent_turns").get()!.n).toBe(20);
});

test("unseen session pushes once with the agent name only, grouped by session", async () => {
  const f = await setup();
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  createDeviceToken(f.db, "phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where scope='app'");
  writeUserSchedule(f.db, { off_duty: { hold_notices: false } });
  await f.call("/api/agent-sessions/report", { method: "POST", headers: { authorization: `Bearer ${hook.token}` },
    json: [report("prompt", ago(5 * 60_000), "做点事"), report("stop", ago(4 * 60_000), "secret reply body")] });
  const sent: unknown[][] = [];
  const sender = { send: async (...args: unknown[]) => { sent.push(args); return "OK" as const; } };
  await flushAppPush(f.db, sender); await flushAppPush(f.db, sender);
  expect(sent).toHaveLength(1);
  expect(sent[0]![1]).toBe("agent_session:codex:sess-1");
  expect(sent[0]![4]).toBe("codex 跑完了，等你看看");
  expect(JSON.stringify(sent)).not.toContain("secret reply body");
});
