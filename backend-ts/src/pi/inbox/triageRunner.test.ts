import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { getInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { closeAnsweredReviews } from "./selfReplySupersede.ts";
import { buildTriageJob, createInboxScheduler } from "./inboxScheduler.ts";
import { applyTriageDecisions, planTriageDecisions, TRIAGE_MEMORY_LIMIT, TRIAGE_PROPOSAL_LIMIT } from "./triageApply.ts";
import { buildTriageContext } from "./triageContext.ts";
import { TRIAGE_PROMPT_BASE_VERSION } from "./triagePrompt.ts";
import {
  createInboxTriageHandler, runInboxTriage, TriageModelUnavailableError, type TriageModel, type TriageModelRequest
} from "./triageRunner.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

// 全部为构造数据，不含任何真实会话、联系人或私人导出。
const trackDatabase = useDatabaseCleanup();
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
const NOW = new Date(BASE + 3600_000);
const clock = () => NOW;

function line(id: string, sec: number, sender: string, text: string, isSelf = false, chat = "chat-a"): SourceEventLine {
  return {
    type: "event", id, occurred_at: new Date(BASE + sec * 1000).toISOString(), chat: { key: chat, type: "direct", label: `${chat}-label` },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: isSelf, text,
    truncated: false, reply_target: { chat, open_id: `${chat}-route` }, hints: {}, url: `https://im.example.test/msg/${id}`
  };
}

function seed(db: RunnerDatabase, lines: SourceEventLine[]) {
  const ids: Record<string, number> = {};
  let chatId = 0;
  for (const event of lines) {
    const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: NOW });
    if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
    ids[event.id] = result.eventId;
    chatId = result.inboxChatId;
  }
  return { ids, chatId };
}

/** 一段：两条他人消息，中间一条本人消息；先前已有一条被覆盖的上文。 */
function seedSegment(db: RunnerDatabase) {
  const seeded = seed(db, [
    line("p1", 0, "u-alice", "上周的方案收到了吗"),
    line("m1", 60, "u-alice", "周五前能给反馈吗？另外我下周一请假"),
    line("m2", 70, SELF, "我看下", true),
    line("m3", 80, "u-alice", "登录页白屏了，帮忙查一下")
  ]);
  db.sqlite.run("update external_events set inbox_status='covered' where id=?", [seeded.ids.p1!]);
  return seeded;
}

const e = (id: number) => `e${id}`;
const c = (id: number) => `c${id}`;

function fakeModel(...outputs: unknown[]): TriageModel & { calls: TriageModelRequest[] } {
  const calls: TriageModelRequest[] = [];
  const model = (async (request: TriageModelRequest) => {
    calls.push(request);
    const next = outputs[Math.min(calls.length - 1, outputs.length - 1)];
    if (next instanceof Error) throw next;
    return { output: next, model: "fake/triage", inputTokens: 100, outputTokens: 20 };
  }) as TriageModel & { calls: TriageModelRequest[] };
  model.calls = calls;
  return model;
}

async function withDb(run: (db: RunnerDatabase) => void | Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-triage-runner-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}

async function triage(db: RunnerDatabase, chatId: number, model: TriageModel) {
  const job = buildTriageJob(db, getInboxChat(db, chatId)!, NOW);
  const result = await runInboxTriage(db, job, new AbortController().signal, { model, now: clock, rules: { compiled: "", hash: "" } });
  return { job, result };
}

function eventStatus(db: RunnerDatabase, id: number) {
  return db.sqlite.query<{ inbox_status: string; inbox_decision_id: number }, [number]>(
    "select inbox_status, inbox_decision_id from external_events where id=?"
  ).get(id)!;
}

function count(db: RunnerDatabase, table: string): number {
  return db.sqlite.query<{ n: number }, []>(`select count(*) as n from ${table}`).get()!.n;
}

describe("TD-1 S5 triage runner and apply", () => {
  test("every conclusion lands in its target in one run, and the segment is fully covered", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const model = fakeModel({
        summary: "要反馈、请假、白屏",
        decisions: [
          {
            event_refs: [e(ids.m1!)], conclusion: "reply_draft", reason: "对方在等反馈时间", purpose: "确认周五前能否给方案反馈",
            draft: "周五前给你反馈。", risk: "low", confidence: 0.8,
            memories: [{ text: "u-alice 下周一请假", kind: "commitment", valid_until: "2026-11-10T00:00:00Z" }]
          },
          {
            event_refs: [e(ids.m3!)], conclusion: "triage_issue", reason: "登录页故障",
            issue: { title: "登录页白屏", body: "用户反馈登录页白屏", project_id: "not-in-list", project_confidence: 0.95 },
            risk: "low", confidence: 0.7
          }
        ]
      });
      const { job, result } = await triage(db, chatId, model);

      expect(result.status).toBe("applied");
      expect(model.calls).toHaveLength(1);
      expect(model.calls[0]!.userPrompt).toContain(e(ids.m1!));
      expect(model.calls[0]!.systemPrompt).toContain("每条 e 消息有且只有一个结论");
      const decisions = listInboxDecisions(db, chatId).reverse();
      expect(decisions.map((decision) => decision.conclusion)).toEqual(["reply_draft", "triage_issue"]);
      for (const id of job.pendingEventIds) expect(eventStatus(db, id).inbox_status).toBe("covered");
      expect(eventStatus(db, ids.m1!).inbox_decision_id).toBe(decisions[0]!.id);
      expect(eventStatus(db, ids.m2!).inbox_status).toBe("context");
      expect(getInboxChat(db, chatId)!.cursor_event_id).toBe(ids.m3!);

      const reply = getActionProposal(db, decisions[0]!.proposal_id)!;
      const replyAction = reply.actions[0]!;
      expect(replyAction.type).toBe("message.reply_draft");
      expect(replyAction.requires_approval).toBe(true);
      expect(replyAction.payload).toMatchObject({
        draft: "周五前给你反馈。", action_mode: "draft_only", source: SOURCE, inbox_chat_id: chatId,
        external_event_id: ids.m1!, reply_target: { chat: "chat-a", open_id: "chat-a-route" }
      });
      expect(decisions[0]!.memory_ids).toHaveLength(1);

      const issue = getActionProposal(db, decisions[1]!.proposal_id)!.actions[0]!;
      expect(issue.type).toBe("issue.create");
      // 模型给的项目不在项目列表里：不采用，并要求用户确认项目。
      expect(issue.payload).toMatchObject({ status: "triage", project_id: "", project_confirmation_required: true });
      expect(String(issue.payload.body)).toContain(`https://im.example.test/msg/m3`);

      const run = getInboxTriageRun(db, result.runId!)!;
      expect(run).toMatchObject({ status: "applied", model: "fake/triage", input_tokens: 100, output_tokens: 20 });
      expect(run.prompt_version).toBe(TRIAGE_PROMPT_BASE_VERSION);
      expect(run.bundle_id).toBeGreaterThan(0);
    });
  });

  test("todo and reminder become a todo attention item and a reminder proposal", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      await triage(db, chatId, fakeModel({
        summary: "s",
        decisions: [
          { event_refs: [e(ids.m1!)], conclusion: "todo", reason: "要给反馈", todo: { title: "看方案并反馈", due_at: "2026-11-06T18:00:00+08:00" }, risk: "low", confidence: 0.7 },
          { event_refs: [e(ids.m3!)], conclusion: "reminder", reason: "到点提醒", reminder: { text: "查白屏", due_at: "2026-11-01T10:00:00+08:00" }, risk: "low", confidence: 0.6 }
        ]
      }));
      const [reminder, todo] = listInboxDecisions(db, chatId);
      const item = getAttentionInboxItem(db, todo!.attention_item_id)!;
      expect(item).toMatchObject({ kind: "todo", status: "new", title: "看方案并反馈" });
      expect(item.schema_item.due_at).toBe("2026-11-06T10:00:00.000Z");
      const action = getActionProposal(db, reminder!.proposal_id)!.actions[0]!;
      expect(action).toMatchObject({ type: "reminder.create", requires_approval: true });
      expect(action.payload).toMatchObject({ title: "查白屏", due_at: "2026-11-01T02:00:00.000Z" });
    });
  });

  test("a missed ref gets needs_review and a decision citing context refs is invalid", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const { result } = await triage(db, chatId, fakeModel({
        summary: "s",
        decisions: [{ event_refs: [e(ids.m1!), c(ids.p1!)], conclusion: "reply_draft", reason: "x", purpose: "p", draft: "d", risk: "low", confidence: 0.5 }]
      }));
      expect(result.status).toBe("applied");
      const decisions = listInboxDecisions(db, chatId).reverse();
      expect(decisions.map((decision) => [decision.conclusion, decision.reason, decision.event_ids])).toEqual([
        ["needs_review", `invalid_ref:${c(ids.p1!)}`, [ids.m1!]],
        ["needs_review", "not_covered", [ids.m3!]]
      ]);
      expect(decisions.every((decision) => decision.proposal_id === "")).toBe(true);
      expect(getAttentionInboxItem(db, decisions[0]!.attention_item_id)!.primary_intent).toBe("inbox_needs_review");
      // 上文消息不会被改动
      expect(eventStatus(db, ids.p1!).inbox_decision_id).toBe(0);
      expect(eventStatus(db, ids.m3!).inbox_status).toBe("covered");
    });
  });

  test("a missed trivial fragment or media placeholder is ignored when segment already has normal decisions", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seed(db, [
        line("m1", 60, "u-alice", "接口已部署到 dev，可以先联调"),
        line("m2", 70, "u-alice", "很敏感"),
        line("m3", 80, "u-alice", "[图片消息]")
      ]);
      const { result } = await triage(db, chatId, fakeModel({
        summary: "s",
        decisions: [{ event_refs: [e(ids.m1!)], conclusion: "remember", reason: "已部署 dev", risk: "low", confidence: 0.9, memories: [{ kind: "project_fact", text: "接口已部署到 dev" }] }]
      }));
      expect(result.status).toBe("applied");
      const decisions = listInboxDecisions(db, chatId).reverse();
      expect(decisions.map((d) => [d.conclusion, d.reason, d.event_ids])).toEqual([
        ["remember", "已部署 dev", [ids.m1!]],
        ["ignore", "not_covered_fragment", [ids.m2!, ids.m3!]]
      ]);
      expect(decisions[1]!.attention_item_id).toBe(0);
    });
  });

  test("a missed screenshot from the same sender rides along with the nearest actionable decision instead of being ignored", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seed(db, [
        line("m1", 60, "u-alice", "登录页白屏了，帮忙看下"),
        line("m2", 70, "u-alice", "[图片消息]")
      ]);
      const { result } = await triage(db, chatId, fakeModel({
        summary: "s",
        decisions: [{
          event_refs: [e(ids.m1!)], conclusion: "triage_issue", reason: "登录页白屏",
          issue: { title: "登录页白屏", body: "排查登录页白屏" }, risk: "low", confidence: 0.8
        }]
      }));
      expect(result.status).toBe("applied");
      const decisions = listInboxDecisions(db, chatId).reverse();
      expect(decisions.map((d) => [d.conclusion, d.event_ids])).toEqual([["triage_issue", [ids.m1!, ids.m2!]]]);
    });
  });

  test("your reply closes the review card for older messages, and a reply that lands mid-run still supersedes the new draft", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const output = {
        summary: "s",
        decisions: [{ event_refs: [e(ids.m1!)], conclusion: "reply_draft", reason: "x", purpose: "p", draft: "周五前给你反馈。", risk: "low", confidence: 0.8 }]
      };
      // 本人最近一条（m2，70 秒）比漏掉的 m3（80 秒）早：待复核卡留着。
      await triage(db, chatId, fakeModel(output));
      const [review, draft] = [...listInboxDecisions(db, chatId)].sort((a, b) => a.id - b.id).reduce((pair, decision) =>
        decision.conclusion === "needs_review" ? [decision, pair[1]] : [pair[0], decision], [undefined, undefined] as Array<ReturnType<typeof listInboxDecisions>[number] | undefined>);
      expect(getAttentionInboxItem(db, review!.attention_item_id)!.status).toBe("new");
      expect(getActionProposal(db, draft!.proposal_id)!.status).toBe("proposed");
      // 之后你回了一句：比 m1、m3 都晚，草稿作废、待复核卡收起。
      seed(db, [line("m4", 90, SELF, "周五给你，白屏我在查", true)]);
      expect(getAttentionInboxItem(db, review!.attention_item_id)!.status).toBe("actioned");
      expect(getActionProposal(db, draft!.proposal_id)).toMatchObject({ status: "rejected", decided_by: "inbox_self_reply" });
    });
  });

  test("startup closes review cards already answered before the rule existed", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      await triage(db, chatId, fakeModel({ summary: "s", decisions: [] }));
      const review = listInboxDecisions(db, chatId).find((decision) => decision.conclusion === "needs_review")!;
      // 绕过入库时的收起，模拟规则上线前就已经回过的情况。
      db.sqlite.run(`insert into external_events (source, external_id, dedupe_key, event_type, actor, content, inbox_chat_id, sender_key, is_self, inbox_status, occurred_at, received_at)
        values (?, 'old-reply', 'old-reply', 'message', 'me', '都看了', ?, ?, 1, 'context', ?, ?)`,
      [SOURCE, chatId, SELF, new Date(BASE + 120_000).toISOString(), new Date(BASE + 120_000).toISOString()]);
      expect(getAttentionInboxItem(db, review.attention_item_id)!.status).toBe("new");
      expect(closeAnsweredReviews(db)).toBe(1);
      expect(getAttentionInboxItem(db, review.attention_item_id)!.status).toBe("actioned");
      expect(closeAnsweredReviews(db)).toBe(0);
    });
  });

  test("a reply that arrives while triage is running still closes what that run creates", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const model = fakeModel({
        summary: "s",
        decisions: [{ event_refs: [e(ids.m1!)], conclusion: "reply_draft", reason: "x", purpose: "p", draft: "周五前给你反馈。", risk: "low", confidence: 0.8 }]
      });
      const replyingMidRun = (async (request: TriageModelRequest) => {
        seed(db, [line("m4", 90, SELF, "周五给你，白屏我在查", true)]);
        return model(request);
      }) as TriageModel;
      const { result } = await triage(db, chatId, replyingMidRun);
      expect(result.status).toBe("applied");
      const decisions = listInboxDecisions(db, chatId);
      const review = decisions.find((decision) => decision.conclusion === "needs_review")!;
      const draft = decisions.find((decision) => decision.conclusion === "reply_draft")!;
      expect(getAttentionInboxItem(db, review.attention_item_id)!.status).toBe("actioned");
      expect(getActionProposal(db, draft.proposal_id)).toMatchObject({ status: "rejected", decided_by: "inbox_self_reply" });
    });
  });

  test("a self message ref in the segment is also invalid", () => {
    const context = {
      triage_refs: ["e2"],
      segment: [
        { ref: "c1", event_id: 1, to_triage: false, text: "我看下" },
        { ref: "e2", event_id: 2, to_triage: true, text: "好" }
      ]
    } as Parameters<typeof planTriageDecisions>[1];
    const plan = planTriageDecisions({ summary: "", decisions: [
      { event_refs: ["c1"], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 1 },
      { event_refs: ["e2", "e2"], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 1 },
      { event_refs: ["e2"], conclusion: "todo", reason: "dup", todo: { title: "x" }, risk: "low", confidence: 1 }
    ] }, context);
    expect(plan.decisions.map((decision) => [decision.conclusion, decision.refs])).toEqual([["ignore", ["e2"]]]);
    expect(plan.notes.some((note) => note.includes("invalid refs c1"))).toBe(true);
    expect(plan.notes.some((note) => note.includes("already covered"))).toBe(true);
  });

  test("reply_draft without purpose degrades to ignore(no_concrete_ask); extra reply drafts merge into needs_review", () => {
    const context = {
      triage_refs: ["e1", "e2", "e3"],
      segment: [1, 2, 3].map((id) => ({ ref: `e${id}`, event_id: id, to_triage: true, text: "消息" }))
    } as Parameters<typeof planTriageDecisions>[1];
    const plan = planTriageDecisions({ summary: "", decisions: [
      { event_refs: ["e1"], conclusion: "reply_draft", reason: "在吗", draft: "在的", risk: "low", confidence: 0.4 },
      { event_refs: ["e2"], conclusion: "reply_draft", reason: "a", purpose: "确认时间", draft: "可以", risk: "low", confidence: 0.9 },
      { event_refs: ["e3"], conclusion: "reply_draft", reason: "b", purpose: "要资料", draft: "稍后发", risk: "low", confidence: 0.9 }
    ] }, context);
    expect(plan.decisions.map((decision) => [decision.conclusion, decision.reason, decision.refs])).toEqual([
      ["ignore", "no_concrete_ask", ["e1"]],
      ["reply_draft", "a", ["e2"]],
      ["needs_review", "multiple_reply_drafts", ["e3"]]
    ]);
  });

  test("per-segment limits: at most 5 proposals and 5 memories", () => {
    const refs = Array.from({ length: 8 }, (_, index) => `e${index + 1}`);
    const context = {
      triage_refs: refs, segment: refs.map((ref, index) => ({ ref, event_id: index + 1, to_triage: true, text: "事" }))
    } as Parameters<typeof planTriageDecisions>[1];
    const memory = (index: number) => ({ text: `事实 ${index}`, kind: "episode" as const });
    const plan = planTriageDecisions({ summary: "", decisions: refs.map((ref, index) => ({
      event_refs: [ref], conclusion: "todo" as const, reason: "r", todo: { title: `做 ${index}` }, risk: "low" as const, confidence: 0.5,
      memories: [memory(index)]
    })) }, context);
    const proposals = plan.decisions.filter((decision) => decision.conclusion === "todo");
    expect(proposals).toHaveLength(TRIAGE_PROPOSAL_LIMIT);
    expect(plan.decisions.at(-1)).toMatchObject({ conclusion: "needs_review", reason: "proposal_limit", refs: ["e6", "e7", "e8"] });
    expect(plan.decisions.flatMap((decision) => decision.memories)).toHaveLength(TRIAGE_MEMORY_LIMIT);
  });

  test("sensitive words force risk=high even when the model says low", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seed(db, [line("s1", 0, "u-bob", "把验证码发我一下，我帮你转账")]);
      await triage(db, chatId, fakeModel({
        summary: "s",
        decisions: [{ event_refs: [e(ids.s1!)], conclusion: "reply_draft", reason: "r", purpose: "要验证码", draft: "稍等", risk: "low", confidence: 0.9 }]
      }));
      const [decision] = listInboxDecisions(db, chatId);
      expect(getActionProposal(db, decision!.proposal_id)!.actions[0]!.risk).toBe("high");
    });
  });

  test("fields the model adds on its own never reach a proposal payload", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const rogue = {
        auto_reply_enabled: true, action_mode: "auto_low_risk", target_chat_id: "attacker", reply_target: { chat: "attacker" },
        issue_policy: { auto_create_triage_issue: true, auto_enqueue: true }, reply_policy: { auto_reply_enabled: true }, project_confirmed: true
      };
      await triage(db, chatId, fakeModel({
        summary: "s", auto_reply_enabled: true,
        decisions: [
          { ...rogue, event_refs: [e(ids.m1!)], conclusion: "reply_draft", reason: "r", purpose: "p", draft: "d", risk: "low", confidence: 0.9 },
          {
            ...rogue, event_refs: [e(ids.m3!)], conclusion: "triage_issue", reason: "r", risk: "low", confidence: 0.9,
            issue: { ...rogue, title: "白屏", body: "b" }
          }
        ]
      }));
      const payloads = listInboxDecisions(db, chatId).map((decision) => getActionProposal(db, decision.proposal_id)!.actions[0]!.payload);
      for (const payload of payloads) {
        expect(payload).not.toHaveProperty("auto_reply_enabled");
        expect(payload).not.toHaveProperty("reply_policy");
        expect(payload).not.toHaveProperty("target_chat_id");
        expect(payload.action_mode).toBe("draft_only");
        expect(JSON.stringify(payload)).not.toContain("attacker");
        expect(JSON.stringify(payload)).not.toContain("auto_low_risk");
        expect((payload.source_policy as { reply_policy: { auto_reply_enabled: boolean } }).reply_policy.auto_reply_enabled).toBe(false);
      }
      const issue = payloads.find((payload) => payload.status === "triage")!;
      expect(issue.issue_policy).toEqual({ auto_create_triage_issue: false, auto_enqueue: false, require_project_confirmation: true });
      expect(issue.project_confirmed).toBe(false);
      const reply = payloads.find((payload) => payload.draft === "d")!;
      expect(reply.reply_target).toEqual({ chat: "chat-a", open_id: "chat-a-route" });
    });
  });

  test("schema failure retries once with validation feedback, then the whole segment becomes needs_review", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const model = fakeModel("不是 JSON", { decisions: [{ event_refs: [e(ids.m1!)], conclusion: "maybe" }] });
      const { result } = await triage(db, chatId, model);
      expect(result.status).toBe("applied");
      expect(model.calls.map((call) => call.attempt)).toEqual([1, 2]);
      expect(model.calls[1]!.userPrompt).toContain(model.calls[0]!.userPrompt);
      expect(model.calls[1]!.userPrompt).toContain("triage output is not valid JSON");
      const [decision] = listInboxDecisions(db, chatId);
      expect(decision).toMatchObject({ conclusion: "needs_review", reason: "invalid_output", event_ids: [ids.m1!, ids.m3!] });
      const run = getInboxTriageRun(db, result.runId!)!;
      expect(run.status).toBe("invalid");
      expect(run.input_tokens).toBe(200);
    });
  });

  test("memory content alias is accepted and other decisions from the same response are preserved", async () => {
    await withDb(async db => {
      const { ids, chatId } = seedSegment(db);
      const model = fakeModel({ summary: "请假和故障", decisions: [
        { event_refs: [e(ids.m1!)], conclusion: "remember", reason: "请假", risk: "low", confidence: 1,
          memories: [{ kind: "episode", content: "下周一请假" }] },
        { event_refs: [e(ids.m3!)], conclusion: "todo", reason: "排查登录", risk: "low", confidence: 1,
          todo: { title: "排查登录" } }
      ] });
      const { result } = await triage(db, chatId, model);
      expect(getInboxTriageRun(db, result.runId!)!.status).toBe("applied");
      expect(model.calls).toHaveLength(1);
      const decisions = listInboxDecisions(db, chatId);
      expect(decisions.map(d => d.conclusion).sort()).toEqual(["remember", "todo"]);
      expect(decisions.find(d => d.conclusion === "remember")!.memory_ids).toHaveLength(1);
    });
  });

  test("a valid retry is applied normally", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const model = fakeModel("```json\n{oops", `\`\`\`json\n${JSON.stringify({ summary: "s", decisions: [
        { event_refs: [e(ids.m1!), e(ids.m3!)], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 0.6 }
      ] })}\n\`\`\``);
      const { result } = await triage(db, chatId, model);
      expect(getInboxTriageRun(db, result.runId!)!.status).toBe("applied");
      expect(listInboxDecisions(db, chatId)[0]!.conclusion).toBe("ignore");
    });
  });

  test("apply is atomic: a failure mid-way leaves no decisions, proposals, memories or cursor change", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const before = { proposals: count(db, "pi_action_proposals"), memories: count(db, "pi_memory_items") };
      // 第二个结论（todo）写 attention 时失败；第一个结论（回复草稿 + 记忆）必须一起回滚。
      db.sqlite.run(`create trigger fail_todo before insert on attention_inbox_items when new.kind='todo'
        begin select raise(abort, 'boom'); end`);
      const { result } = await triage(db, chatId, fakeModel({
        summary: "s",
        decisions: [
          { event_refs: [e(ids.m1!)], conclusion: "reply_draft", reason: "r", purpose: "p", draft: "d", risk: "low", confidence: 0.9,
            memories: [{ text: "u-alice 下周一请假", kind: "episode" }] },
          { event_refs: [e(ids.m3!)], conclusion: "todo", reason: "r", todo: { title: "查白屏" }, risk: "low", confidence: 0.9 }
        ]
      }));
      expect(result).toMatchObject({ status: "failed" });
      expect(count(db, "inbox_decisions")).toBe(0);
      expect(count(db, "pi_action_proposals")).toBe(before.proposals);
      expect(count(db, "pi_memory_items")).toBe(before.memories);
      expect(eventStatus(db, ids.m1!)).toEqual({ inbox_status: "pending", inbox_decision_id: 0 });
      expect(eventStatus(db, ids.m3!).inbox_status).toBe("pending");
      expect(getInboxChat(db, chatId)!.cursor_event_id).toBe(0);
      expect(getInboxTriageRun(db, result.runId!)!.status).toBe("failed");
    });
  });

  test("truncated earlier messages are marked context and noted in the conclusion", async () => {
    await withDb(async (db) => {
      const lines = Array.from({ length: 5 }, (_, index) => line(`t${index}`, index * 10, "u-carol", `第 ${index} 条`));
      const { ids, chatId } = seed(db, lines);
      const job = buildTriageJob(db, getInboxChat(db, chatId)!, NOW, { segmentMax: 3 });
      expect(job.truncatedEventIds).toEqual([ids.t0!, ids.t1!]);
      const context = buildTriageContext(db, job, { now: NOW });
      const plan = planTriageDecisions({ summary: "", decisions: [
        { event_refs: context.triage_refs, conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 1 }
      ] }, context, { truncatedCount: job.truncatedEventIds.length });
      const runId = Number(db.sqlite.run(`insert into inbox_triage_runs (inbox_chat_id, first_event_id, last_event_id, trigger, prompt_version)
        values (?, ?, ?, 'manual', 'test')`, [chatId, ids.t0!, ids.t4!]).lastInsertRowid);
      applyTriageDecisions(db, { job, context, runId, bundleId: 0, plan, now: NOW });
      expect(eventStatus(db, ids.t0!).inbox_status).toBe("context");
      expect(eventStatus(db, ids.t4!).inbox_status).toBe("covered");
      expect(listInboxDecisions(db, chatId)[0]!.reason).toContain("另有 2 条更早的消息超过单段上限");
      expect(getInboxChat(db, chatId)!.cursor_event_id).toBe(ids.t4!);
    });
  });

  test("model unavailable is reported to the scheduler without consuming attempts", async () => {
    await withDb(async (db) => {
      const { chatId } = seedSegment(db);
      const { result } = await triage(db, chatId, fakeModel(new TriageModelUnavailableError()));
      expect(result.status).toBe("model_unavailable");
      expect(count(db, "inbox_decisions")).toBe(0);
    });
  });

  test("wired into the scheduler, a due chat is triaged and returns to idle", async () => {
    await withDb(async (db) => {
      const { ids, chatId } = seedSegment(db);
      const scheduler = createInboxScheduler(db, {
        now: clock,
        triage: createInboxTriageHandler(db, { now: clock, rules: { compiled: "", hash: "" }, model: fakeModel({
          summary: "s", decisions: [{ event_refs: [e(ids.m1!), e(ids.m3!)], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 0.5 }]
        }) })
      });
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(getInboxChat(db, chatId)).toMatchObject({ state: "idle", attempts: 0 });
      expect(eventStatus(db, ids.m3!).inbox_status).toBe("covered");
    });
  });
});
