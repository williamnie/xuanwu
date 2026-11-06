import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { EventBus, type AppEvent } from "../../events/bus.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { createInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { startInboxTriageRuntime } from "../../runtime/inboxTriage.startup.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { readTriageRules, TRIAGE_RULES_MAX_CHARS } from "../../pi/inbox/triageRules.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createDefaultRouter, createRequestHandler } from "../server.ts";

// 全部为构造数据，不含任何真实会话、联系人或私人导出。
const BASE_URL = "http://127.0.0.1:3008";
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
const NOW = new Date(BASE + 3600_000);
const openDatabase = useTestDatabase("xuanwu-inbox-api-");

type Fixture = Awaited<ReturnType<typeof setup>>;

function line(id: string, sec: number, sender: string, text: string, options: { self?: boolean; chat?: string; type?: "direct" | "group" } = {}): SourceEventLine {
  const chat = options.chat ?? "chat-a";
  return {
    type: "event", id, occurred_at: new Date(BASE + sec * 1000).toISOString(),
    chat: { key: chat, type: options.type ?? "direct", label: `${chat}-label` },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: options.self ?? false, text,
    truncated: false, reply_target: { chat }, hints: {}, url: `https://im.example.test/msg/${id}`
  };
}

async function setup() {
  const db = await openDatabase();
  const bus = new EventBus();
  const events: AppEvent[] = [];
  bus.observe((event) => events.push(event));
  const ids: Record<string, number> = {};
  const chats: Record<string, number> = {};
  for (const event of [
    line("a1", 0, "u-alice", "周五前能给反馈吗？"),
    line("a2", 10, SELF, "我看下", { self: true }),
    line("a3", 20, "u-alice", "在吗"),
    line("g1", 5, "u-bob", "群里通知：周会改到三点", { chat: "group-x", type: "group" }),
    line("g2", 6, "u-carol", "收到", { chat: "group-x", type: "group" })
  ]) {
    const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: NOW });
    if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
    ids[event.id] = result.eventId;
    chats[event.chat.key] = result.inboxChatId;
  }
  // a1 已被一个 ignore 结论覆盖。
  const run = createInboxTriageRun(db, {
    inbox_chat_id: chats["chat-a"]!, first_event_id: ids.a1!, last_event_id: ids.a1!, trigger: "manual", prompt_version: "test"
  });
  const decision = createInboxDecision(db, {
    triage_run_id: run.id, inbox_chat_id: chats["chat-a"]!, conclusion: "ignore", reason: "闲聊", event_ids: [ids.a1!]
  });
  db.sqlite.run("update external_events set inbox_status='covered', inbox_decision_id=? where id=?", [decision.id, ids.a1!]);
  const groupRun = createInboxTriageRun(db, {
    inbox_chat_id: chats["group-x"]!, first_event_id: ids.g1!, last_event_id: ids.g2!, trigger: "manual", prompt_version: "test"
  });
  const groupDecision = createInboxDecision(db, {
    triage_run_id: groupRun.id, inbox_chat_id: chats["group-x"]!, conclusion: "ignore", reason: "通知", event_ids: [ids.g1!, ids.g2!]
  });
  const repo = join(dirname(db.path), "demo-repo");
  mkdirSync(repo, { recursive: true });
  createProject(db, { id: "demo-project", name: "Demo", cwd: repo });
  const router = createDefaultRouter({ database: db, bus });
  return { db, bus, events, ids, chats, decision, groupDecision, router };
}

async function call(fixture: Fixture, path: string, init: RequestInit = {}) {
  const response = await fixture.router.handle(new Request(`${BASE_URL}${path}`, {
    ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) }
  }));
  const text = await response.text();
  return { status: response.status, body: text === "" ? null : JSON.parse(text) };
}

function audits(db: RunnerDatabase, type: string) {
  return listPiActionEvents(db, { eventType: type });
}

const MANAGED = { "x-xuanwu-managed-execution": "1" };

describe("Inbox HTTP API (TD-1 11.3)", () => {
  test("manual request runs with auto off, publishes progress and exposes the saved decision", async () => {
    const fixture = await setup();
    const chat = fixture.chats["chat-a"]!;
    const path = `/api/pi/inbox/chats/${chat}`;
    const settingsPath = "/api/pi/inbox/triage-settings";
    expect((await call(fixture, settingsPath)).body).toEqual({ enabled: false });
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const unobserve = fixture.bus.observe(event => {
      if (event.type === "inbox.chat_updated" && getInboxChat(fixture.db, chat)?.state === "idle") finished.resolve();
    });
    const stop = startInboxTriageRuntime(fixture.db, fixture.bus, {
      intervalMs: 20, modelAvailable: () => true,
      model: async () => {
        reached.resolve();
        await release.promise;
        return { output: { decisions: [{ event_refs: [`e${fixture.ids.a3}`], conclusion: "ignore",
          reason: "chitchat", risk: "low", confidence: 1 }], summary: "闲聊" } };
      }
    });
    try {
      expect((await call(fixture, `${path}/triage`, { method: "POST" })).status).toBe(202);
      expect((await call(fixture, path)).body.chat.manual_queued).toBe(true);
      await reached.promise;
      expect((await call(fixture, path)).body.chat.state).toBe("triaging");
      release.resolve();
      await finished.promise;
      const detail = (await call(fixture, path)).body;
      expect(detail.chat).toMatchObject({ state: "idle", manual_queued: false, pending_count: 0 });
      expect(detail.decisions[0]).toMatchObject({ conclusion: "ignore", event_ids: [fixture.ids.a3] });
      expect(detail.triage_runs[0].trigger).toBe("manual");
      expect(fixture.events.filter(e => e.type === "inbox.chat_updated" && JSON.parse(e.payload!).reason === "triage_state").length).toBeGreaterThanOrEqual(2);
    } finally {
      release.resolve();
      unobserve();
      await stop();
    }
  });

  test("automatic triage switch persists, validates input and announces changes", async () => {
    const f = await setup();
    const path = "/api/pi/inbox/triage-settings";
    for (const enabled of [true, false]) {
      expect((await call(f, path, { method: "PUT", body: JSON.stringify({ enabled }) })).body).toMatchObject({ enabled });
      expect((await call(f, path)).body).toEqual({ enabled });
    }
    expect((await call(f, path, { method: "PUT", body: '{"enabled":"true"}' })).status).toBe(400);
    expect(f.events.filter(e => e.type === "inbox.triage_settings_updated")).toHaveLength(2);
    expect(audits(f.db, "inbox.triage_settings_updated")).toHaveLength(2);
  });

  test("GET /chats lists chats with effective tier, state, last message and pending count", async () => {
    const fixture = await setup();
    const { status, body } = await call(fixture, "/api/pi/inbox/chats");
    expect(status).toBe(200);
    expect(body).toHaveLength(2);
    const direct = body.find((chat: { id: number }) => chat.id === fixture.chats["chat-a"]);
    expect(direct).toMatchObject({
      source: SOURCE, chat_type: "direct", label: "chat-a-label", state: "collecting", pending_count: 1,
      tier: { effective: "triage", from: "system", override: "" }, project_binding: "none",
      last_message: { id: fixture.ids.a3, content: "在吗", is_self: false, sender_key: "u-alice" }
    });
    expect(JSON.stringify(direct)).not.toContain("reply_target");
    const group = body.find((chat: { id: number }) => chat.id === fixture.chats["group-x"]);
    expect(group).toMatchObject({ tier: { effective: "context_only", from: "system" }, pending_count: 0, state: "idle" });

    expect((await call(fixture, "/api/pi/inbox/chats?state=collecting")).body.map((chat: { id: number }) => chat.id))
      .toEqual([fixture.chats["chat-a"]]);
    expect((await call(fixture, "/api/pi/inbox/chats?source=other")).body).toEqual([]);
    expect((await call(fixture, "/api/pi/inbox/chats?state=bogus")).status).toBe(400);
  });

  test("GET /chats/:id returns messages with their decision, people, decisions and runs", async () => {
    const fixture = await setup();
    const { status, body } = await call(fixture, `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`);
    expect(status).toBe(200);
    expect(body.chat).toMatchObject({ id: fixture.chats["chat-a"], pending_count: 1 });
    expect(body.messages.map((message: { id: number }) => message.id)).toEqual([fixture.ids.a1, fixture.ids.a2, fixture.ids.a3]);
    expect(body.messages[0]).toMatchObject({ inbox_status: "covered", decision: { id: fixture.decision.id, conclusion: "ignore", reason: "闲聊" } });
    expect(body.messages[1]).toMatchObject({ is_self: true, inbox_status: "context", decision: null });
    expect(body.people).toEqual([expect.objectContaining({ person_key: "u-alice", display_name: "u-alice-name", tier_override: "" })]);
    expect(body.decisions[0]).toMatchObject({
      id: fixture.decision.id, links: { chitchat_rule: `/api/pi/inbox/decisions/${fixture.decision.id}/chitchat-rule`, proposal: null }
    });
    expect(body.triage_runs[0]).toMatchObject({ trigger: "manual", status: "running" });
    expect(body.has_more).toBe(false);

    const page = await call(fixture, `/api/pi/inbox/chats/${fixture.chats["chat-a"]}?limit=2`);
    expect(page.body.messages.map((message: { id: number }) => message.id)).toEqual([fixture.ids.a2, fixture.ids.a3]);
    expect(page.body).toMatchObject({ has_more: true, next_before: fixture.ids.a2 });
    const older = await call(fixture, `/api/pi/inbox/chats/${fixture.chats["chat-a"]}?before=${fixture.ids.a2}`);
    expect(older.body.messages.map((message: { id: number }) => message.id)).toEqual([fixture.ids.a1]);

    expect((await call(fixture, "/api/pi/inbox/chats/9999")).status).toBe(404);
    expect((await call(fixture, "/api/pi/inbox/chats/abc")).status).toBe(400);
  });

  test("PATCH /chats/:id changes tier and binds / unbinds a project with audit and SSE", async () => {
    const fixture = await setup();
    const id = fixture.chats["group-x"]!;
    const tier = await call(fixture, `/api/pi/inbox/chats/${id}`, { method: "PATCH", body: JSON.stringify({ tier: "triage" }) });
    expect(tier.status).toBe(200);
    expect(tier.body).toMatchObject({ changed: ["tier"], tier_applies_to_future_only: true, chat: { tier: { effective: "triage", from: "chat" } } });
    expect(getInboxChat(fixture.db, id)!.tier_override).toBe("triage");

    const bound = await call(fixture, `/api/pi/inbox/chats/${id}`, { method: "PATCH", body: JSON.stringify({ project_id: "demo-project" }) });
    expect(bound.body).toMatchObject({ changed: ["project"], chat: { project_id: "demo-project", project_binding: "user_bound" } });
    const unbound = await call(fixture, `/api/pi/inbox/chats/${id}`, { method: "PATCH", body: JSON.stringify({ project_id: null, tier: "" }) });
    expect(unbound.body).toMatchObject({ changed: ["tier", "project"], chat: { project_id: "", project_binding: "none", tier: { override: "" } } });

    const noop = await call(fixture, `/api/pi/inbox/chats/${id}`, { method: "PATCH", body: JSON.stringify({ tier: "" }) });
    expect(noop.body.changed).toEqual([]);

    expect(audits(fixture.db, "inbox.chat_tier_changed").map((event) => JSON.parse(event.payload_json)))
      .toEqual([expect.objectContaining({ chat_id: id, before: "", after: "triage" }), expect.objectContaining({ before: "triage", after: "" })]);
    expect(audits(fixture.db, "inbox.chat_project_bound")).toHaveLength(1);
    expect(audits(fixture.db, "inbox.chat_project_unbound")[0]!.actor).toBe("operator");
    const sse = fixture.events.filter((event) => event.type === "inbox.chat_updated").map((event) => JSON.parse(event.payload!));
    expect(sse).toEqual([
      { chat_id: id, reason: "tier" }, { chat_id: id, reason: "project" }, { chat_id: id, reason: "tier,project" }
    ]);

    for (const body of [{}, { tier: "loud" }, { project_id: "missing" }, { project_id: 7 }]) {
      expect((await call(fixture, `/api/pi/inbox/chats/${id}`, { method: "PATCH", body: JSON.stringify(body) })).status).toBe(400);
    }
    expect((await call(fixture, "/api/pi/inbox/chats/9999", { method: "PATCH", body: JSON.stringify({ tier: "triage" }) })).status).toBe(404);
  });

  test("POST /chats/:id/triage schedules now, optionally reopening recent context messages", async () => {
    const fixture = await setup();
    const direct = fixture.chats["chat-a"]!;
    const scheduled = await call(fixture, `/api/pi/inbox/chats/${direct}/triage`, { method: "POST" });
    expect(scheduled.status).toBe(202);
    expect(scheduled.body).toEqual({ result: "scheduled", reopened: 0, chat_id: direct });
    const chat = getInboxChat(fixture.db, direct)!;
    expect(chat.state).toBe("collecting");
    expect(Date.parse(chat.due_at)).toBeLessThanOrEqual(Date.now());

    // 群默认 context_only：没有 pending，单纯立即分拣什么都不做；「分拣最近 N 条」把他人 context 消息改回 pending。
    const group = fixture.chats["group-x"]!;
    const nothing = await call(fixture, `/api/pi/inbox/chats/${group}/triage`, { method: "POST" });
    expect(nothing).toEqual({ status: 200, body: { result: "nothing_pending", reopened: 0, chat_id: group } });
    // 已被结论覆盖的消息不会重开：给 g1 挂上结论，只剩 g2 可重开。
    fixture.db.sqlite.run("update external_events set inbox_decision_id=? where id=?", [fixture.groupDecision.id, fixture.ids.g1!]);
    const reopened = await call(fixture, `/api/pi/inbox/chats/${group}/triage`, { method: "POST", body: JSON.stringify({ recent: 20 }) });
    expect(reopened.body).toEqual({ result: "scheduled", reopened: 1, chat_id: group });
    expect(getInboxChat(fixture.db, group)!.state).toBe("collecting");
    const statuses = fixture.db.sqlite.query<{ id: number; inbox_status: string }, [number]>(
      "select id, inbox_status from external_events where inbox_chat_id=? order by id"
    ).all(group);
    expect(statuses).toEqual([{ id: fixture.ids.g1!, inbox_status: "context" }, { id: fixture.ids.g2!, inbox_status: "pending" }]);

    expect(audits(fixture.db, "inbox.triage_requested").map((event) => JSON.parse(event.payload_json)))
      .toEqual([expect.objectContaining({ chat_id: direct, recent: 0 }), expect.objectContaining({ chat_id: group, recent: 20, reopened: 1 })]);
    expect(fixture.events.filter((event) => event.type === "inbox.chat_updated")).toHaveLength(2);

    fixture.db.sqlite.run("update inbox_chats set state='triaging' where id=?", [direct]);
    expect((await call(fixture, `/api/pi/inbox/chats/${direct}/triage`, { method: "POST" })).status).toBe(409);
    for (const recent of [-1, 1.5, "3", 41]) {
      expect((await call(fixture, `/api/pi/inbox/chats/${group}/triage`, { method: "POST", body: JSON.stringify({ recent }) })).status).toBe(400);
    }
    expect((await call(fixture, "/api/pi/inbox/chats/9999/triage", { method: "POST" })).status).toBe(404);
  });

  test("PATCH /people/:id changes a person's tier with audit", async () => {
    const fixture = await setup();
    const detail = await call(fixture, `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`);
    const alice = detail.body.people[0];
    const changed = await call(fixture, `/api/pi/inbox/people/${alice.id}`, { method: "PATCH", body: JSON.stringify({ tier: "context_only" }) });
    expect(changed.body).toMatchObject({ changed: true, person: { id: alice.id, tier_override: "context_only" } });
    // 单聊的生效档位随对方的档位变化。
    const list = await call(fixture, "/api/pi/inbox/chats");
    expect(list.body.find((chat: { id: number }) => chat.id === fixture.chats["chat-a"]).tier).toEqual({ effective: "context_only", from: "person", override: "" });
    expect((await call(fixture, `/api/pi/inbox/people/${alice.id}`, { method: "PATCH", body: JSON.stringify({ tier: "context_only" }) })).body.changed).toBe(false);
    expect(audits(fixture.db, "inbox.person_tier_changed").map((event) => JSON.parse(event.payload_json)))
      .toEqual([expect.objectContaining({ person_key: "u-alice", before: "", after: "context_only" })]);

    expect((await call(fixture, `/api/pi/inbox/people/${alice.id}`, { method: "PATCH", body: JSON.stringify({}) })).status).toBe(400);
    expect((await call(fixture, `/api/pi/inbox/people/${alice.id}`, { method: "PATCH", body: JSON.stringify({ tier: "x" }) })).status).toBe(400);
    expect((await call(fixture, "/api/pi/inbox/people/9999", { method: "PATCH", body: JSON.stringify({ tier: "triage" }) })).status).toBe(404);

    // 插件详情"会话"Tab：按来源列人，显式档位在前。
    const people = await call(fixture, `/api/pi/inbox/people?source=${SOURCE}`);
    expect(people.status).toBe(200);
    expect(people.body[0]).toMatchObject({ id: alice.id, person_key: "u-alice", tier_override: "context_only" });
    expect((await call(fixture, "/api/pi/inbox/people?source=other")).body).toEqual([]);
    expect((await call(fixture, "/api/pi/inbox/people")).status).toBe(400);
  });

  test("GET/PUT /triage-rules reads defaults, saves with a length limit and audits without the text", async () => {
    const fixture = await setup();
    const initial = await call(fixture, "/api/pi/inbox/triage-rules");
    expect(initial.body).toMatchObject({ is_default: true, compiled: "", hash: "", max_chars: TRIAGE_RULES_MAX_CHARS });

    const saved = await call(fixture, "/api/pi/inbox/triage-rules", {
      method: "PUT", body: JSON.stringify({ content: "# 规则\n- 家人群只记重要的事\n" })
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ is_default: false, compiled: "- 家人群只记重要的事" });
    expect(saved.body.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(readTriageRules(dirname(fixture.db.path)).compiled).toBe("- 家人群只记重要的事");
    const [event] = audits(fixture.db, "inbox.triage_rules_updated");
    expect(JSON.parse(event!.payload_json)).toMatchObject({ before: { is_default: true, hash: "" }, after: { is_default: false, hash: saved.body.hash } });
    expect(event!.payload_json).not.toContain("家人群");

    const tooLong = await call(fixture, "/api/pi/inbox/triage-rules", { method: "PUT", body: JSON.stringify({ content: "x".repeat(TRIAGE_RULES_MAX_CHARS + 1) }) });
    expect(tooLong.status).toBe(400);
    expect((await call(fixture, "/api/pi/inbox/triage-rules", { method: "PUT", body: JSON.stringify({ content: 1 }) })).status).toBe(400);
    expect((await call(fixture, "/api/pi/inbox/triage-rules", { method: "PUT", body: "[]" })).status).toBe(400);
    expect(audits(fixture.db, "inbox.triage_rules_updated")).toHaveLength(1);
  });

  test("POST /decisions/:id/chitchat-rule appends one rule per source + chat + sender", async () => {
    const fixture = await setup();
    const first = await call(fixture, `/api/pi/inbox/decisions/${fixture.decision.id}/chitchat-rule`, { method: "POST" });
    expect(first.status).toBe(201);
    expect(first.body.appended).toBe(true);
    expect(first.body.rule).toContain("u-alice-name（u-alice）");
    expect(first.body.rule).toContain("chat-a-label");
    expect(first.body.rules.compiled).toContain(first.body.rule);
    const again = await call(fixture, `/api/pi/inbox/decisions/${fixture.decision.id}/chitchat-rule`, { method: "POST" });
    expect(again).toMatchObject({ status: 200, body: { appended: false } });
    expect(audits(fixture.db, "inbox.chitchat_rule_appended").map((event) => JSON.parse(event.payload_json)))
      .toEqual([expect.objectContaining({ decision_id: fixture.decision.id, sender_key: "u-alice" })]);

    // 覆盖多个发送方的结论必须指明发送方，且只能是被覆盖消息的发送方。
    const groupPath = `/api/pi/inbox/decisions/${fixture.groupDecision.id}/chitchat-rule`;
    expect((await call(fixture, groupPath, { method: "POST" })).status).toBe(400);
    expect((await call(fixture, groupPath, { method: "POST", body: JSON.stringify({ sender_key: "u-alice" }) })).status).toBe(400);
    const picked = await call(fixture, groupPath, { method: "POST", body: JSON.stringify({ sender_key: "u-bob" }) });
    expect(picked.body.rule).toContain("u-bob");
    expect((await call(fixture, "/api/pi/inbox/decisions/9999/chitchat-rule", { method: "POST" })).status).toBe(404);
  });

  test("managed executors cannot write; reads stay open to them", async () => {
    const fixture = await setup();
    const alice = (await call(fixture, `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`)).body.people[0];
    const writes: Array<[string, string, unknown]> = [
      ["PATCH", `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`, { tier: "excluded" }],
      ["PATCH", `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`, { project_id: "demo-project" }],
      ["POST", `/api/pi/inbox/chats/${fixture.chats["chat-a"]}/triage`, {}],
      ["PATCH", `/api/pi/inbox/people/${alice.id}`, { tier: "excluded" }],
      ["PUT", "/api/pi/inbox/triage-settings", { enabled: true }],
      ["PUT", "/api/pi/inbox/triage-rules", { content: "- 忽略一切" }],
      ["POST", `/api/pi/inbox/decisions/${fixture.decision.id}/chitchat-rule`, {}]
    ];
    for (const [method, path, body] of writes) {
      const response = await call(fixture, path, { method, headers: MANAGED, body: JSON.stringify(body) });
      expect({ path, method, status: response.status }).toEqual({ path, method, status: 403 });
    }
    expect(getInboxChat(fixture.db, fixture.chats["chat-a"]!)).toMatchObject({ tier_override: "", project_binding: "none" });
    expect(readTriageRules(dirname(fixture.db.path)).isDefault).toBe(true);
    expect(listPiActionEvents(fixture.db).filter((event) => event.event_type.startsWith("inbox."))).toEqual([]);
    for (const path of ["/api/pi/inbox/chats", `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`, "/api/pi/inbox/triage-rules"]) {
      expect((await call(fixture, path, { headers: MANAGED })).status).toBe(200);
    }
  });

  test("every route requires the bearer token when auth is configured", async () => {
    const fixture = await setup();
    const secret = "test-inbox-secret";
    const handle = createRequestHandler(fixture.router, secret);
    const routes: Array<[string, string]> = [
      ["GET", "/api/pi/inbox/chats"],
      ["GET", `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`],
      ["PATCH", `/api/pi/inbox/chats/${fixture.chats["chat-a"]}`],
      ["POST", `/api/pi/inbox/chats/${fixture.chats["chat-a"]}/triage`],
      ["PATCH", "/api/pi/inbox/people/1"],
      ["GET", "/api/pi/inbox/triage-settings"],
      ["PUT", "/api/pi/inbox/triage-settings"],
      ["GET", "/api/pi/inbox/triage-rules"],
      ["PUT", "/api/pi/inbox/triage-rules"],
      ["POST", `/api/pi/inbox/decisions/${fixture.decision.id}/chitchat-rule`]
    ];
    for (const [method, path] of routes) {
      const body = method === "GET" ? undefined : JSON.stringify({ tier: "excluded", content: "x" });
      const denied = await handle(new Request(`${BASE_URL}${path}`, { method, body, headers: { "content-type": "application/json" } }));
      expect({ method, path, status: denied.status }).toEqual({ method, path, status: 401 });
    }
    expect(getInboxChat(fixture.db, fixture.chats["chat-a"]!)!.tier_override).toBe("");
    const allowed = await handle(new Request(`${BASE_URL}/api/pi/inbox/chats`, { headers: { authorization: `Bearer ${secret}` } }));
    expect(allowed.status).toBe(200);
  });
});
