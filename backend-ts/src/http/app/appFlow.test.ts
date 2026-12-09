import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { createInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { expect, spyOn, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listSyncOutbox } from "../../db/repositories/imReplyOutbox.ts";
import { listPiActions } from "../../db/repositories/pi/actions.ts";
import { decideAppCard } from "./appDecisions.ts";
import { createRouter } from "../router.ts";
import { registerAppRoutes } from "./appApi.ts";
import { createDeviceToken } from "./deviceTokens.ts";

const setup = autonomyFixture("xuanwu-app-flow-");

test("mobile approves the same reply and issue proposals as desktop, without duplicates", async () => {
  const f = await setup();
  const reply = f.inboxProposal({ type: "message.reply_draft" });
  const issue = f.inboxProposal({ type: "issue.create" });
  const page = projectAppFeed(f.db).page;
  expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
  expect(page.status.waiting).toBe(2);
  for (const proposal of [reply, issue]) {
    const item = page.items.find(item => item.type === "card" && item.card.subject_ref.id === proposal.id);
    if (!item || item.type !== "card") throw new Error("missing card");
    const path = `/api/app/cards/${encodeURIComponent(item.card.id)}/decision`;
    const body = { decision: "approve", expected_updated_at: item.card.updated_at };
    expect((await f.call(path, { method: "POST", json: { ...body, expected_updated_at: "2000-01-01T00:00:00Z" } })).status).toBe(409);
    expect((await f.call(path, { method: "POST", json: { ...body, decision: "approve_always" } })).status).toBe(400);
    const result = await f.call(path, { method: "POST", json: body });
    expect(result.status).toBe(200);
    expect(getActionProposal(f.db, proposal.id)?.status).toBe("approved");
    expect((await f.call(path, { method: "POST", json: body })).status).toBe(409);
  }
  expect(listSyncOutbox(f.db, {}).filter(item => item.operation_kind === "source_plugin_send")).toHaveLength(1);
  expect(listPiActions(f.db).map(action => action.action_type)).toContain("message.reply_send");
  expect(listPiActions(f.db).map(action => action.action_type)).toContain("issue.create");
  const desktop = await f.call("/api/command-center/inbox?limit=50");
  expect(JSON.stringify(desktop.body)).not.toContain(`inbox:proposal:${reply.id}`);
});

test("revision preserves the card ID and reply target, requires confirmation, rejects authority edits", async () => {
  const f = await setup();
  const reply = f.inboxProposal({ type: "message.reply_draft" });
  const item = projectAppFeed(f.db).page.items.find(item => item.type === "card");
  if (!item || item.type !== "card") throw new Error("missing card");
  const request = { decision: "request_changes" as const, expected_updated_at: item.card.updated_at, instruction: "改到周五" };
  await decideAppCard({ ...f.context, revisionModel: async () => ({ output: { draft: "周五见" } }) }, item.card.id, request);
  const updated = projectAppFeed(f.db).page.items.find(item => item.type === "card");
  expect(updated).toMatchObject({ id: item.id, card: { body: "周五见", revised_by_user: true, kind: "decide", risk: "high" } });
  expect(getActionProposal(f.db, reply.id)?.status).toBe("proposed");
  expect(listSyncOutbox(f.db, {})).toHaveLength(0);
  if (!updated || updated.type !== "card") throw new Error("missing updated card");
  await expect(decideAppCard({ ...f.context, revisionModel: async () => ({ output: { source_policy: "auto" } }) }, item.card.id,
    { ...request, expected_updated_at: updated.card.updated_at })).rejects.toThrow("invalid revision fields");
});

test("reject requires a desktop reason; snooze survives another projection", async () => {
  const f = await setup(); f.inboxProposal();
  const item = projectAppFeed(f.db).page.items[0];
  if (item.type !== "card") throw new Error("missing card");
  const path = `/api/app/cards/${encodeURIComponent(item.card.id)}/decision`;
  expect((await f.call(path, { method: "POST", json: { decision: "reject", expected_updated_at: item.card.updated_at } })).status).toBe(400);
  expect((await f.call(path, { method: "POST", json: { decision: "snooze", expected_updated_at: item.card.updated_at } })).status).toBe(200);
  expect(projectAppFeed(f.db).page.status.waiting).toBe(0);
  expect(projectAppFeed(f.db, new Date(Date.now() + 61 * 60_000)).page.status.waiting).toBe(1);
});

test("SSE delivers contract-shaped changes and closes on cancellation", async () => {
  const f = await setup();
  const abort = new AbortController();
  const response = await f.router.handle(new Request("http://localhost/api/app/events", { signal: abort.signal }));
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let received = decoder.decode((await reader.read()).value);
  f.inboxProposal(); f.bus.publish({ type: "app.feed_changed" });
  while (!received.includes('"feed.upsert"')) received += decoder.decode((await reader.read()).value);
  for (const line of received.split("\n").filter(line => line.startsWith("data: "))) {
    expect(checkAppContract("app.stream_event.v1", JSON.parse(line.slice(6)))).toEqual([]);
  }
  abort.abort(); await reader.cancel();
});

test("Run logs skip the feed; one change is projected once for push and every SSE client", async () => {
  const originalFile = process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE;
  let f: Awaited<ReturnType<typeof setup>>;
  try {
    process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE = "/nonexistent/test-fcm.json";
    f = await setup();
  } finally {
    if (originalFile === undefined) delete process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE;
    else process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE = originalFile;
  }
  const abort = new AbortController();
  const projections = spyOn(await import("../../app/feedProjection.ts"), "projectAppFeed");
  async function connect() {
    const device = createDeviceToken(f.db, "test");
    const response = await f.router.handle(new Request("http://localhost/api/app/events", {
      headers: { authorization: `Bearer ${device.token}` }, signal: abort.signal
    }));
    const reader = response.body!.getReader();
    await reader.read(); // 连接帧
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"status"');
    return { reader, id: device.device.id };
  }
  try {
    const phone = await connect(), revoked = await connect();
    projections.mockClear();
    for (let i = 0; i < 24; i++) {
      f.bus.publish({ type: "issue.log", issueId: 1028 });
      await Promise.resolve();
    }
    // Run 日志不改变信息流：跨过一个合并窗口也不重新投影。
    await Bun.sleep(700);
    expect(projections).toHaveBeenCalledTimes(0);
    f.db.sqlite.run("update app_devices set revoked_at=? where id=?", [new Date().toISOString(), revoked.id]);
    const proposal = f.inboxProposal();
    for (let i = 0; i < 5; i++) f.bus.publish({ type: "app.feed_changed" });
    const frame = new TextDecoder().decode((await phone.reader.read()).value);
    expect(frame).toContain('"feed.upsert"');
    expect(frame).toContain(proposal.id);
    expect((await revoked.reader.read()).done).toBe(true);
    expect(f.db.sqlite.query("select kind from app_push_cards where id=?").get(`proposal:${proposal.id}`)).toEqual({ kind: "decide" });
    expect(projections).toHaveBeenCalledTimes(1);
  } finally {
    abort.abort();
    projections.mockRestore();
  }
});

test("messages use the shared supervisor conversation and become feed messages", async () => {
  const f = await setup(); const router = createRouter(); let prompt = "";
  registerAppRoutes(router, { ...f.context, conversationPrompt: async (_, input) => {
    prompt = input.prompt;
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture", session_file: "", status: "completed", text: "收到", title: "玄武", turn_id: "turn" };
  } });
  const response = await router.handle(new Request("http://localhost/api/app/messages", { method: "POST", body: JSON.stringify({ text: "记一下" }) }));
  expect(response.status).toBe(200); expect(prompt).toBe("记一下");
  expect(projectAppFeed(f.db).page.items.map(item => item.type)).toEqual(["message", "message"]);
});


test("approving an inbox issue card starts the issue on the same card, and snooze is shared with desktop", async () => {
  const f = await setup(); const proposal = f.inboxProposal({ type: "issue.create" });
  const run = createInboxTriageRun(f.db, { inbox_chat_id: f.chats["chat-a"]!, first_event_id: f.ids.a1!, last_event_id: f.ids.a1!, trigger: "manual", prompt_version: "fixture" });
  createInboxDecision(f.db, { triage_run_id: run.id, inbox_chat_id: f.chats["chat-a"]!, conclusion: "triage_issue", event_ids: [f.ids.a1!], proposal_id: proposal.id });
  const card = () => {
    const page = projectAppFeed(f.db).page;
    expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
    const item = page.items.find(item => item.type === "card");
    if (!item || item.type !== "card") throw new Error("missing card");
    return item.card;
  };
  const before = card();
  await decideAppCard(f.context, before.id, { decision: "snooze", expected_updated_at: before.updated_at });
  expect(projectAppFeed(f.db).page.status.waiting).toBe(0);
  expect((await f.call("/api/command-center/inbox")).body.counts.inbox).toBe(0);
  f.db.sqlite.run("update app_card_state set snoozed_until=''");
  await decideAppCard(f.context, before.id, { decision: "approve", expected_updated_at: card().updated_at });
  // 小北 2026-12-09：点一次「好」就开工，不再停在 triage 等第二次点「开始」。
  expect(f.db.sqlite.query("select status from issues").get()).toEqual({ status: "todo" });
  expect(f.db.sqlite.query("select count(*) as n from inbox_triage_annotations").get()).toEqual({ n: 1 });
  expect(card()).toMatchObject({ id: before.id, kind: "running", progress: { stage: "已排队，等待执行" } });
});

test("玄武判断这件在等别人（matter 等对方）时，开工卡先撤下；事情重新打开再出现", async () => {
  const { createMatter, linkEntity, setMatterStatus } = await import("../../pi/matters/matterStore.ts");
  const f = await setup(); const proposal = f.inboxProposal({ type: "issue.create" });
  const run = createInboxTriageRun(f.db, { inbox_chat_id: f.chats["chat-a"]!, first_event_id: f.ids.a1!, last_event_id: f.ids.a1!, trigger: "manual", prompt_version: "fixture" });
  createInboxDecision(f.db, { triage_run_id: run.id, inbox_chat_id: f.chats["chat-a"]!, conclusion: "triage_issue", event_ids: [f.ids.a1!], proposal_id: proposal.id });
  const decide = () => projectAppFeed(f.db).page.items.filter(item => item.type === "card" && item.card.kind === "decide").length;
  expect(decide()).toBe(1);
  const matter = createMatter(f.db, { title: "排查 403", originKind: "inbox_proposal", originRef: proposal.id });
  linkEntity(f.db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft" });
  setMatterStatus(f.db, matter.id, "waiting_others");
  expect(decide()).toBe(0);
  setMatterStatus(f.db, matter.id, "open");
  expect(decide()).toBe(1);
});
