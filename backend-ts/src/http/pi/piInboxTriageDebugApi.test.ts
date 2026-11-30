import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { createInboxTriageRun, updateInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { recordBrainCall } from "../../pi/brain/brainCallLog.ts";
import { ingestInboxEvent } from "../../pi/inbox/inboxIngest.ts";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createDefaultRouter } from "../server.ts";

// TD-5 第 7 节：分拣调试与标注。全部为构造数据，不含任何真实会话、联系人或私人导出。
const BASE_URL = "http://127.0.0.1:3008";
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
const NOW = new Date(BASE + 3600_000);
const openDatabase = useTestDatabase("xuanwu-inbox-triage-debug-");
const MANAGED = { "x-xuanwu-managed-execution": "1" };

function line(id: string, sec: number, sender: string, text: string, self = false): SourceEventLine {
  return {
    type: "event", id, occurred_at: new Date(BASE + sec * 1000).toISOString(),
    chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: self, text,
    truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: ""
  };
}

async function setup() {
  const db = await openDatabase();
  const ids: Record<string, number> = {};
  let chatId = 0;
  for (const event of [line("e1", 0, "u-alice", "周五前能给反馈吗？"), line("e2", 10, SELF, "我看下", true), line("e3", 20, "u-alice", "顺便修一下登录页")]) {
    const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: NOW });
    if (result.status !== "stored") throw new Error(result.status);
    ids[event.id] = result.eventId;
    chatId = result.inboxChatId;
  }
  const bundle = createContextBundle(db, {
    source: SOURCE, created_by: "system", reason: "inbox_triage", trigger: "manual", event_refs: [ids.e1!, ids.e2!, ids.e3!],
    context: [
      { actor: "u-alice-name", attachment_refs: [], event_ref: ids.e1!, occurred_at: new Date(BASE).toISOString(), source_ref: "m1", summary: "周五前能给反馈吗？" },
      { actor: "我", attachment_refs: [], event_ref: ids.e2!, occurred_at: new Date(BASE + 10_000).toISOString(), source_ref: "m2", summary: "我看下" },
      { actor: "u-alice-name", attachment_refs: [], event_ref: ids.e3!, occurred_at: new Date(BASE + 20_000).toISOString(), source_ref: "m3", summary: "顺便修一下登录页" }
    ],
    window: { from: new Date(BASE).toISOString(), to: new Date(BASE + 20_000).toISOString() },
    source_query: { inbox_chat_id: chatId, triage_refs: ["m1", "m3"], memory_ids: [], tokens: { total: 420, budget: 6000 }, trimmed: { prior_messages: 0 } },
    token_budget: 6000
  });
  const run = createInboxTriageRun(db, {
    inbox_chat_id: chatId, bundle_id: bundle.id, first_event_id: ids.e1!, last_event_id: ids.e3!, trigger: "quiet_window", prompt_version: "inbox.triage.prompt.v1"
  });
  updateInboxTriageRun(db, run.id, {
    status: "applied", model: "demo-model", input_tokens: 420, output_tokens: 80,
    output_json: JSON.stringify({ output: { decisions: [{ event_refs: ["m1", "m3"], conclusion: "reply_draft" }], summary: "要反馈" }, notes: ["decision 0: ok"] })
  });
  createInboxDecision(db, { triage_run_id: run.id, inbox_chat_id: chatId, conclusion: "reply_draft", reason: "对方在等反馈", purpose: "确认时间", event_ids: [ids.e1!] });
  createInboxDecision(db, { triage_run_id: run.id, inbox_chat_id: chatId, conclusion: "ignore", reason: "chitchat", event_ids: [ids.e3!] });
  const failed = createInboxTriageRun(db, {
    inbox_chat_id: chatId, first_event_id: ids.e3!, last_event_id: ids.e3!, trigger: "manual", prompt_version: "inbox.triage.prompt.v1"
  });
  updateInboxTriageRun(db, failed.id, { status: "failed", error: "model unavailable" });
  const repo = join(dirname(db.path), "demo-repo");
  mkdirSync(repo, { recursive: true });
  createProject(db, { id: "demo-project", name: "Demo", cwd: repo });
  const router = createDefaultRouter({ database: db });
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await router.handle(new Request(`${BASE_URL}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } }));
    const text = await response.text();
    return { status: response.status, body: text === "" ? null : JSON.parse(text) };
  };
  return { db, ids, chatId, run, failed, call };
}

describe("Inbox triage debug API (TD-5 §7)", () => {
  test("lists runs newest first with predicted conclusion, tokens and annotation state", async () => {
    const { call, run, failed, chatId } = await setup();
    const list = await call(`/api/pi/inbox/triage-runs?chat_id=${chatId}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((item: { id: number }) => item.id)).toEqual([failed.id, run.id]);
    const applied = list.body.items[1];
    expect(applied.predicted).toBe("reply_draft");
    expect(applied.conclusions).toEqual(["reply_draft", "ignore"]);
    expect(applied.input_tokens).toBe(420);
    expect(applied.annotatable).toBe(true);
    expect(applied.annotation).toBeNull();
    expect(applied.chat.label).toBe("chat-a-label");
    expect(list.body.items[0].annotatable).toBe(false);

    const filtered = await call("/api/pi/inbox/triage-runs?status=failed");
    expect(filtered.body.items.map((item: { id: number }) => item.id)).toEqual([failed.id]);
    const paged = await call("/api/pi/inbox/triage-runs?limit=1");
    expect(paged.body.has_more).toBe(true);
    expect(paged.body.next_before).toBe(failed.id);
    const next = await call(`/api/pi/inbox/triage-runs?limit=1&before=${failed.id}`);
    expect(next.body.items.map((item: { id: number }) => item.id)).toEqual([run.id]);
    expect((await call("/api/pi/inbox/triage-runs?status=bogus")).status).toBe(400);
    expect((await call("/api/pi/inbox/triage-runs?annotated=yes")).status).toBe(400);
  });

  test("detail returns the context snapshot, model output, validation notes and decisions", async () => {
    const { call, run, failed, ids, db } = await setup();
    recordBrainCall(db, {
      purpose: "inbox_triage", model: "demo-model", status: "failed", durationMs: 50,
      triage: { triage_run_id: failed.id, attempt: 1, stop_reason: "error", http_responses: [],
        provider_code: "credit_balance_exhausted" }
    });
    const failure = await call(`/api/pi/inbox/triage-runs/${failed.id}`);
    expect(failure.body.model_calls).toMatchObject([{ attempt: 1, model: "demo-model", provider_code: "credit_balance_exhausted" }]);
    const detail = await call(`/api/pi/inbox/triage-runs/${run.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.model_calls).toEqual([]);
    expect(detail.body.input.token_budget).toBe(6000);
    expect(detail.body.input.tokens.total).toBe(420);
    expect(detail.body.input.messages.map((item: { ref: string; to_triage: boolean }) => [item.ref, item.to_triage])).toEqual([["m1", true], ["m2", false], ["m3", true]]);
    expect(detail.body.output.model_output.summary).toBe("要反馈");
    expect(detail.body.output.notes).toEqual(["decision 0: ok"]);
    expect(detail.body.output.validation).toBe("passed");
    expect(detail.body.decisions.map((item: { conclusion: string }) => item.conclusion)).toEqual(["reply_draft", "ignore"]);
    expect(detail.body.decisions[0].event_ids).toEqual([ids.e1]);
    expect((await call("/api/pi/inbox/triage-runs/99999")).status).toBe(404);
    expect((await call("/api/pi/inbox/triage-runs/abc")).status).toBe(400);
  });

  test("annotating a run validates the expected conclusion, project and note, then audits", async () => {
    const { call, run, failed, db, ids } = await setup();
    const put = (body: unknown, headers: Record<string, string> = {}) => call(`/api/pi/inbox/triage-runs/${run.id}/annotation`, { method: "PUT", body: JSON.stringify(body), headers });

    expect((await put({ expected_conclusion: "needs_review" })).status).toBe(400);
    expect((await put({ expected_conclusion: "reply_draft" })).body.message ?? "").toContain("相同");
    expect((await put({ expected_conclusion: "todo", expected_project: "demo-project" })).status).toBe(400);
    expect((await put({ expected_conclusion: "triage_issue" })).status).toBe(400);
    expect((await put({ expected_conclusion: "triage_issue", expected_project: "missing" })).status).toBe(400);
    expect((await put({ expected_conclusion: "ignore", note: "x".repeat(201) })).status).toBe(400);
    expect((await put({ expected_conclusion: "ignore" }, MANAGED)).status).toBe(403);
    expect((await call(`/api/pi/inbox/triage-runs/${failed.id}/annotation`, { method: "PUT", body: JSON.stringify({ expected_conclusion: "ignore" }) })).status).toBe(409);

    const created = await put({ expected_conclusion: "triage_issue", expected_project: "demo-project", note: "  这是工程活  " });
    expect(created.status).toBe(201);
    expect(created.body.annotation).toMatchObject({ expected_conclusion: "triage_issue", expected_project: "demo-project", note: "这是工程活", predicted_conclusion: "reply_draft" });
    expect(created.body.annotation.event_ids).toEqual([ids.e1, ids.e3]);
    const updated = await put({ expected_conclusion: "ignore", note: "chitchat" });
    expect(updated.status).toBe(200);
    expect(updated.body.annotation.expected_project).toBe("");

    const audits = listPiActionEvents(db, { eventType: "inbox.triage_annotated" });
    expect(audits).toHaveLength(2);
    const payload = JSON.parse(audits[0]!.payload_json);
    expect(payload.note_length).toBeGreaterThan(0);
    expect(JSON.stringify(audits.map((event) => event.payload_json))).not.toContain("这是工程活");

    const annotated = await call("/api/pi/inbox/triage-runs?annotated=1");
    expect(annotated.body.items.map((item: { id: number }) => item.id)).toEqual([run.id]);
    expect(annotated.body.items[0].annotation.expected_conclusion).toBe("ignore");
  });

  test("a triage_issue run with the wrong project can be labelled with the expected project only", async () => {
    const { call, db, ids, chatId } = await setup();
    const other = join(dirname(db.path), "other-repo");
    mkdirSync(other, { recursive: true });
    createProject(db, { id: "other-project", name: "Other", cwd: other });
    const run = createInboxTriageRun(db, {
      inbox_chat_id: chatId, first_event_id: ids.e3!, last_event_id: ids.e3!, trigger: "manual", prompt_version: "inbox.triage.prompt.v1"
    });
    updateInboxTriageRun(db, run.id, { status: "applied" });
    createInboxDecision(db, { triage_run_id: run.id, inbox_chat_id: chatId, conclusion: "triage_issue", reason: "修登录页", event_ids: [ids.e3!], project_id: "demo-project" });
    const put = (body: unknown) => call(`/api/pi/inbox/triage-runs/${run.id}/annotation`, { method: "PUT", body: JSON.stringify(body) });

    const detail = await call(`/api/pi/inbox/triage-runs/${run.id}`);
    expect(detail.body.run.predicted).toBe("triage_issue");
    expect(detail.body.run.predicted_projects).toEqual(["demo-project"]);
    const same = await put({ expected_conclusion: "triage_issue", expected_project: "demo-project" });
    expect(same.status).toBe(400);
    expect(same.body.message).toContain("期望项目与玄武的判断相同");
    expect((await put({ expected_conclusion: "triage_issue" })).status).toBe(400);

    const corrected = await put({ expected_conclusion: "triage_issue", expected_project: "other-project", note: "项目归属错了" });
    expect(corrected.status).toBe(201);
    expect(corrected.body.annotation).toMatchObject({ expected_conclusion: "triage_issue", expected_project: "other-project", predicted_conclusion: "triage_issue" });
    const exported = await call("/api/pi/inbox/triage-annotations");
    expect(exported.body.labels.map((label: { conclusion: string; project: string }) => [label.conclusion, label.project])).toEqual([["triage_issue", "other-project"]]);
  });

  test("exports annotations in the TD-1 label-set shape and removes them on delete", async () => {
    const { call, run, db } = await setup();
    await call(`/api/pi/inbox/triage-runs/${run.id}/annotation`, { method: "PUT", body: JSON.stringify({ expected_conclusion: "todo", note: "要我自己做" }) });
    const exported = await call("/api/pi/inbox/triage-annotations");
    expect(exported.body.schema).toBe("inbox.triage.labels.v1");
    expect(exported.body.labels).toEqual([expect.objectContaining({
      segment_id: `run-${run.id}`, conclusion: "todo", project: "", note: "要我自己做", event_ids: ["e1", "e3"], predicted: "reply_draft"
    })]);

    expect((await call(`/api/pi/inbox/triage-runs/${run.id}/annotation`, { method: "DELETE", headers: MANAGED })).status).toBe(403);
    const removed = await call(`/api/pi/inbox/triage-runs/${run.id}/annotation`, { method: "DELETE" });
    expect(removed.body).toEqual({ removed: true });
    expect((await call(`/api/pi/inbox/triage-runs/${run.id}/annotation`, { method: "DELETE" })).body).toEqual({ removed: false });
    expect((await call("/api/pi/inbox/triage-annotations")).body.labels).toEqual([]);
    expect(listPiActionEvents(db, { eventType: "inbox.triage_annotation_removed" })).toHaveLength(1);
  });
});
