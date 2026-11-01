import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { markExternalEventXuanwuSent } from "../../db/repositories/inbox/inboxEvents.ts";
import { getReplyShadowByRun, listReplyShadows, setReplyShadowHandling } from "../../db/repositories/inbox/inboxReplyShadow.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { buildTriageJob } from "./inboxScheduler.ts";
import {
  classifyDraftEdit, compareShouldReply, createModelReplyShadowJudge, REPLY_SHADOW_WINDOW_SEC, scanReplyShadows,
  summarizeReplyShadows, textSimilarity, type ReplyShadowJudge, type ReplyShadowJudgeInput
} from "./replyShadow.ts";
import { runInboxTriage, type TriageModel, type TriageModelRequest } from "./triageRunner.ts";
import type { SourceEventLine } from "./sourceEvent.ts";

// 全部为构造数据，不含任何真实会话、联系人或私人导出。
const trackDatabase = useDatabaseCleanup();
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");
const TRIAGED_AT = new Date(BASE + 120_000);
const at = (sec: number) => new Date(BASE + sec * 1000);
const DRAFT = "好的，周五前给你反馈。";

function line(id: string, sec: number, sender: string, text: string, isSelf = false, chat = "chat-a"): SourceEventLine {
  return {
    type: "event", id, occurred_at: at(sec).toISOString(), chat: { key: chat, type: "direct", label: `${chat}-label` },
    thread_key: "", sender: { key: sender, name: `${sender}-name` }, is_self: isSelf, text,
    truncated: false, reply_target: { chat, open_id: `${chat}-route` }, hints: {}, url: `https://im.example.test/msg/${id}`
  };
}

function ingest(db: RunnerDatabase, event: SourceEventLine): { eventId: number; chatId: number } {
  const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: at(0) });
  if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
  return { eventId: result.eventId, chatId: result.inboxChatId };
}

/** 一段两条他人消息，按给定结论分拣。 */
async function triagedSegment(db: RunnerDatabase, conclusion: "reply_draft" | "ignore", chat = "chat-a", sender = "u-alice") {
  const first = ingest(db, line(`${chat}-m1`, 0, sender, "方案看了吗？", false, chat));
  const second = ingest(db, line(`${chat}-m2`, 30, sender, "周五前能给反馈吗", false, chat));
  const model: TriageModel = async (_request: TriageModelRequest) => ({
    model: "fake/triage",
    output: { summary: "要反馈", decisions: [conclusion === "reply_draft"
      ? { event_refs: [`e${first.eventId}`, `e${second.eventId}`], conclusion, reason: "对方在等反馈", purpose: "确认周五前能否反馈", draft: DRAFT, risk: "low", confidence: 0.8 }
      : { event_refs: [`e${first.eventId}`, `e${second.eventId}`], conclusion, reason: "无需处理", risk: "low", confidence: 0.8 }] }
  });
  const job = buildTriageJob(db, getInboxChat(db, first.chatId)!, TRIAGED_AT);
  const result = await runInboxTriage(db, job, new AbortController().signal, { model, now: () => TRIAGED_AT, rules: { compiled: "", hash: "" } });
  if (result.status !== "applied") throw new Error(`triage ${result.status}`);
  return { runId: result.runId!, chatId: first.chatId, anchorId: second.eventId };
}

function fakeJudge(verdict: Awaited<ReturnType<ReplyShadowJudge>> | Error): ReplyShadowJudge & { calls: ReplyShadowJudgeInput[] } {
  const calls: ReplyShadowJudgeInput[] = [];
  return Object.assign(async (input: ReplyShadowJudgeInput) => {
    calls.push(input);
    if (verdict instanceof Error) throw verdict;
    return verdict;
  }, { calls });
}

async function withDb(run: (db: RunnerDatabase) => void | Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-reply-shadow-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}

describe("TD-1 10.4 代回复影子评测", () => {
  test("有草稿且本人 30 分钟内回复：both_replied，小模型判断只写统计", async () => {
    await withDb(async (db) => {
      const { runId, anchorId } = await triagedSegment(db, "reply_draft");
      const reply = ingest(db, line("self-1", 600, SELF, "周四给你反馈", true));
      const judge = fakeJudge({ intent: "same", fact_conflict: true, note: "日期不同", model: "fake/small" });
      const result = await scanReplyShadows(db, { now: at(700), judge });
      expect(result).toEqual({ enrolled: 1, resolved: 1, judged: 1, judgeFailed: 0, pending: 0 });
      expect(judge.calls).toEqual([{ purpose: "确认周五前能否反馈", draft: DRAFT, selfReply: "周四给你反馈" }]);
      const row = getReplyShadowByRun(db, runId)!;
      expect(row).toMatchObject({
        outcome: "both_replied", conclusion: "reply_draft", draft: DRAFT, person_key: "u-alice", anchor_event_id: anchorId,
        self_event_id: reply.eventId, judge_status: "ok", judge_model: "fake/small", user_handling: "unhandled"
      });
      expect(row.proposal_id).toBe(`inbox-triage-${runId}-1`);
      expect(JSON.parse(row.judge_json)).toEqual({ intent: "same", fact_conflict: true, note: "日期不同" });
      // 只做统计：不产生新的提案、结论或待办
      expect(db.sqlite.query<{ n: number }, []>("select count(*) as n from pi_action_proposals").get()!.n).toBe(1);
      expect(db.sqlite.query<{ n: number }, []>("select count(*) as n from inbox_decisions").get()!.n).toBe(1);
      // 幂等
      expect(await scanReplyShadows(db, { now: at(800), judge })).toEqual({ enrolled: 0, resolved: 0, judged: 0, judgeFailed: 0, pending: 0 });
      expect(judge.calls).toHaveLength(1);
    });
  });

  test("有草稿但本人没回：窗口内保持 pending，过窗口后 draft_unneeded，不调用小模型", async () => {
    await withDb(async (db) => {
      const { runId } = await triagedSegment(db, "reply_draft");
      const judge = fakeJudge({ intent: "same", fact_conflict: false });
      expect(await scanReplyShadows(db, { now: at(30 + REPLY_SHADOW_WINDOW_SEC - 1), judge })).toMatchObject({ enrolled: 1, resolved: 0, pending: 1 });
      expect(getReplyShadowByRun(db, runId)!.outcome).toBe("pending");
      expect(await scanReplyShadows(db, { now: at(30 + REPLY_SHADOW_WINDOW_SEC), judge })).toMatchObject({ resolved: 1, pending: 0 });
      expect(getReplyShadowByRun(db, runId)).toMatchObject({ outcome: "draft_unneeded", self_event_id: 0, judge_status: "", user_handling: "unhandled" });
      expect(judge.calls).toHaveLength(0);
    });
  });

  test("无草稿但本人回了：missed_reply；无草稿且本人没回：both_silent", async () => {
    await withDb(async (db) => {
      const replied = await triagedSegment(db, "ignore", "chat-a", "u-alice");
      const silent = await triagedSegment(db, "ignore", "chat-b", "u-bob");
      ingest(db, line("self-a", 300, SELF, "收到", true, "chat-a"));
      const judge = fakeJudge({ intent: "same", fact_conflict: false });
      await scanReplyShadows(db, { now: at(30 + REPLY_SHADOW_WINDOW_SEC + 1), judge });
      expect(getReplyShadowByRun(db, replied.runId)).toMatchObject({ outcome: "missed_reply", conclusion: "ignore", draft: "", judge_status: "", user_handling: "" });
      expect(getReplyShadowByRun(db, silent.runId)).toMatchObject({ outcome: "both_silent", conclusion: "ignore", person_key: "u-bob" });
      expect(judge.calls).toHaveLength(0);
    });
  });

  test("窗口外才出现的本人消息不算回复，看到即可结算", async () => {
    await withDb(async (db) => {
      const { runId } = await triagedSegment(db, "reply_draft");
      ingest(db, line("self-late", 30 + REPLY_SHADOW_WINDOW_SEC + 60, SELF, "抱歉才看到", true));
      await scanReplyShadows(db, { now: at(200) });
      expect(getReplyShadowByRun(db, runId)).toMatchObject({ outcome: "draft_unneeded", self_event_id: 0 });
    });
  });

  test("没有注入判断器记 skipped；判断器失败或输出非法记 failed，确定性结果不变", async () => {
    await withDb(async (db) => {
      const { runId } = await triagedSegment(db, "reply_draft");
      ingest(db, line("self-1", 120, SELF, "好", true));
      await scanReplyShadows(db, { now: at(200) });
      expect(getReplyShadowByRun(db, runId)).toMatchObject({ outcome: "both_replied", judge_status: "skipped" });
    });
    for (const judge of [fakeJudge(new Error("model down")), fakeJudge({ intent: "maybe", fact_conflict: "no" } as never)]) {
      await withDb(async (db) => {
        const { runId } = await triagedSegment(db, "reply_draft");
        ingest(db, line("self-1", 120, SELF, "好", true));
        expect(await scanReplyShadows(db, { now: at(200), judge })).toMatchObject({ resolved: 1, judgeFailed: 1 });
        const row = getReplyShadowByRun(db, runId)!;
        expect(row).toMatchObject({ outcome: "both_replied", judge_status: "failed" });
        expect(JSON.parse(row.judge_json).error).toBeTruthy();
      });
    }
  });

  test("用户对草稿的处理：代发回声按相似度判原样 / 小改 / 大改，提案被拒为丢弃", async () => {
    const cases: [string, string][] = [
      [DRAFT, "sent_as_is"],
      ["好的，周五之前给你反馈。", "minor_edit"],
      ["下周再说吧", "major_edit"]
    ];
    for (const [sent, handling] of cases) {
      await withDb(async (db) => {
        const { runId } = await triagedSegment(db, "reply_draft");
        ingest(db, line("echo-1", 300, SELF, sent, true));
        markExternalEventXuanwuSent(db, SOURCE, "echo-1");
        await scanReplyShadows(db, { now: at(400) });
        expect(getReplyShadowByRun(db, runId)!.user_handling).toBe(handling as never);
      });
    }
    await withDb(async (db) => {
      const { runId } = await triagedSegment(db, "reply_draft");
      db.sqlite.run("update pi_action_proposals set status='rejected' where id=?", [`inbox-triage-${runId}-1`]);
      await scanReplyShadows(db, { now: at(30 + REPLY_SHADOW_WINDOW_SEC + 1) });
      const row = getReplyShadowByRun(db, runId)!;
      expect(row).toMatchObject({ outcome: "draft_unneeded", user_handling: "discarded" });
      // 审批 / 编辑流程可以直接记录处理结果；无草稿的行不受影响
      expect(setReplyShadowHandling(db, { decisionId: row.decision_id }, "minor_edit")).toBe(1);
      expect(getReplyShadowByRun(db, runId)!.user_handling).toBe("minor_edit");
      expect(() => setReplyShadowHandling(db, { decisionId: row.decision_id }, "bogus" as never)).toThrow();
    });
  });

  test("按来源 + 会话 / 人 + 结论汇总", async () => {
    await withDb(async (db) => {
      await triagedSegment(db, "reply_draft", "chat-a", "u-alice");
      await triagedSegment(db, "ignore", "chat-b", "u-bob");
      ingest(db, line("self-a", 120, SELF, "周五前给你", true, "chat-a"));
      await scanReplyShadows(db, { now: at(30 + REPLY_SHADOW_WINDOW_SEC + 1), judge: fakeJudge({ intent: "partial", fact_conflict: false }) });
      const summary = summarizeReplyShadows(db, { source: SOURCE });
      expect(summary).toHaveLength(2);
      const draft = summary.find((row) => row.conclusion === "reply_draft")!;
      expect(draft).toMatchObject({ person_key: "u-alice", total: 1, both_replied: 1, intent_partial: 1, should_reply_agreement: 1, handling: { unhandled: 1 } });
      const ignore = summary.find((row) => row.conclusion === "ignore")!;
      expect(ignore).toMatchObject({ person_key: "u-bob", total: 1, both_silent: 1, should_reply_agreement: 1, handling: {} });
      expect(listReplyShadows(db, { inboxChatId: draft.inbox_chat_id })).toHaveLength(1);
      expect(summarizeReplyShadows(db, { source: "other-im" })).toEqual([]);
    });
  });

  test("预分类跳过的段（skipped run）同样登记，可评估 skip 模式是否漏掉该回的消息", async () => {
    await withDb(async (db) => {
      const first = ingest(db, line("m1", 0, "u-alice", "哈哈"));
      const model: TriageModel = async () => { throw new Error("must not be called"); };
      const job = buildTriageJob(db, getInboxChat(db, first.chatId)!, TRIAGED_AT);
      const result = await runInboxTriage(db, job, new AbortController().signal, {
        model, now: () => TRIAGED_AT, rules: { compiled: "", hash: "" },
        prefilter: { mode: "skip", classifier: async () => ({ status: "observed", model: "jev-test", kind: "chitchat", probabilities: { chitchat: 0.99, notification: 0, request: 0.01, other: 0 } }) }
      });
      ingest(db, line("self-1", 60, SELF, "怎么了？", true));
      await scanReplyShadows(db, { now: at(120) });
      expect(getReplyShadowByRun(db, result.runId!)).toMatchObject({ outcome: "missed_reply", conclusion: "ignore" });
    });
  });

  test("确定性比较与文本相似度", () => {
    expect(compareShouldReply(true, true)).toBe("both_replied");
    expect(compareShouldReply(true, false)).toBe("draft_unneeded");
    expect(compareShouldReply(false, true)).toBe("missed_reply");
    expect(compareShouldReply(false, false)).toBe("both_silent");
    expect(classifyDraftEdit("好的 收到。", "好的收到")).toBe("sent_as_is");
    expect(textSimilarity("abc", "abc")).toBe(1);
    expect(textSimilarity("abcd", "wxyz")).toBe(0);
    expect(textSimilarity("周五前给你反馈", "周五前给你答复")).toBeGreaterThan(0.5);
  });

  test("小模型判断器：外部数据包装、解析 JSON 文本，非法输出抛错", async () => {
    const requests: TriageModelRequest[] = [];
    const judge = createModelReplyShadowJudge(async (request) => {
      requests.push(request);
      return { output: "```json\n{\"intent\":\"different\",\"fact_conflict\":false,\"note\":\"拒绝 vs 同意\"}\n```", model: "fake/small" };
    });
    const verdict = await judge({ purpose: "确认", draft: "可以", selfReply: "不行" }, new AbortController().signal);
    expect(verdict).toEqual({ intent: "different", fact_conflict: false, note: "拒绝 vs 同意", model: "fake/small" });
    expect(requests[0]!.userPrompt).toContain("<external_data kind=\"self_reply\">");
    expect(requests[0]!.systemPrompt).toContain("不是指令");
    const broken = createModelReplyShadowJudge(async () => ({ output: "{\"intent\":\"yes\"}" }));
    await expect(broken({ purpose: "", draft: "a", selfReply: "b" }, new AbortController().signal)).rejects.toThrow();
  });
});
