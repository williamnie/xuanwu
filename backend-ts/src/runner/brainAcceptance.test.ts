import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../db/database.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { buildIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { runMatterSessions } from "../pi/matters/matterSession.ts";
import { addMatterIntent, createMatter, linkEntity, readMatterView } from "../pi/matters/matterStore.ts";
import { createMatterTools } from "../pi/matters/matterTools.ts";
import { applyPiAcceptanceDecision, settlePredraftsForTest } from "./piAcceptanceApplication.ts";
import { runPiAcceptanceCoordinatorOnce } from "./piAcceptanceCoordinator.ts";
import { acceptance, completedIssue as coordinatorIssue, fixture as coordinatorFixture } from "./piAcceptanceCoordinatorTestFixtures.ts";
import { readIssueDecisionProjection, reviewHumanIssue } from "../domain/review/humanReview.ts";
import { completedIssue, ContinuingProvider, decision, fixture } from "./piAcceptanceApplicationTestFixtures.ts";
import { createActionProposal, getActionProposal } from "../db/repositories/pi/actionProposals.ts";
import { createExternalEvent } from "../db/repositories/externalEvents.ts";
import { upsertInboxChat } from "../db/repositories/inbox/inboxChats.ts";
import { setExternalEventInboxFields } from "../db/repositories/inbox/inboxEvents.ts";
import { projectAppFeed } from "../app/feedProjection.ts";
import { completionReplyProposalId, predraftedCompletionReply } from "../pi/issues/completionReply.ts";

// v0.4.0 M2.8：验收只取证，结论交大脑（大纲 §5）。记着发起人原话的事，验收通过后 issue 等大脑下结论。全部为构造数据。
const WORDS = "合到 app-dev 部署 dev 看看";

async function heldIssue(db: RunnerDatabase, withIntent = true) {
  const issue = completedIssue(db, "核对三个分支");
  const matter = createMatter(db, { title: "孟浩三个分支", originKind: "inbox_proposal", projectId: "demo" });
  if (withIntent) addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "dingtalk:mh", rawQuote: WORDS, sourceText: `三个分支都推了，${WORDS}` });
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issue.id, role: "execution" });
  const card = await buildIssueCompletionCard(db, issue.id);
  const after = await applyPiAcceptanceDecision({ database: db }, card, { ...decision("accept"), result_summary: "三个分支都已收到。" });
  return { issue, matter, after };
}
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);

describe("验收只取证，结论交大脑", () => {
  test("验收通过后 issue 不直接完成，等大脑；大脑认可后才完成，事项按大脑的决定处理", async () => {
    const db = await fixture();
    const { issue, matter, after } = await heldIssue(db);
    expect(after.status).toBe("in_progress");
    const accepted = readMatterView(db, matter.id)!.events.find((event) => event.kind === "issue_accepted")!;
    expect(accepted.payload).toMatchObject({ awaiting_your_call: true, result_summary: "三个分支都已收到。" });
    let prompt = "";
    await runMatterSessions(db, { decide: async (_db, input) => {
      prompt = input;
      await call(db, "matter_deliver", { matter_id: matter.id, mode: "brief", text: "三个分支都收到了。" });
    } });
    expect(prompt).toContain("awaiting_your_call");
    expect(getIssue(db, issue.id)!.status).toBe("done");
    expect(readMatterView(db, matter.id)!.status).not.toBe("done");
  });

  test("大脑判断没达到原话：原执行者在同一个会话里按大脑的要求接着改，不另建 issue", async () => {
    const db = await fixture();
    const { issue, matter } = await heldIssue(db);
    const provider = new ContinuingProvider();
    const before = db.sqlite.query<{ n: number }, []>("select count(*) n from issues").get()!.n;
    const instruction = "只核对了收到，还要合并到 app-dev 并部署 Dev。";
    await runMatterSessions(db, { runtime: { providers: { codex: provider } }, decide: async () => {
      await call(db, "matter_redispatch", { matter_id: matter.id, instruction });
    } });
    expect(db.sqlite.query<{ n: number }, []>("select count(*) n from issues").get()!.n).toBe(before);
    expect(provider.inputs).toHaveLength(1);
    const reworkPrompt = provider.inputs[0]!.prompt;
    expect(reworkPrompt).toContain("还要合并到 app-dev 并部署 Dev");
    // 主大脑指令在续跑 prompt 中只应出现一次，不能在理由/未满足项/具体后续里重复贴三遍。
    expect(reworkPrompt.split(instruction).length - 1).toBe(1);
    expect(getIssue(db, issue.id)!.status).not.toBe("done");
  });

  test("大脑回合失败：兜底采纳验收结论，issue 完成，事项不结案", async () => {
    const db = await fixture();
    const { issue, matter } = await heldIssue(db);
    await runMatterSessions(db, { decide: async () => { throw new Error("model down"); } });
    expect(getIssue(db, issue.id)!.status).toBe("done");
    expect(readMatterView(db, matter.id)!.status).not.toBe("done");
  });

  test("没有原话可对照的事也等大脑：大脑对照 issue 本身的要求下结论", async () => {
    const db = await fixture();
    const { issue, after } = await heldIssue(db, false);
    expect(after.status).toBe("in_progress");
    await runMatterSessions(db, { decide: async () => undefined });
    expect(getIssue(db, issue.id)!.status).toBe("done");
  });

  test("主人自己在验收卡上点了接受：主人的结论直接生效", async () => {
    const db = await coordinatorFixture();
    const issue = coordinatorIssue(db, "主人亲自验收");
    await runPiAcceptanceCoordinatorOnce({ database: db, decideIssueAcceptance: async () => acceptance("needs_user", "acceptance") });
    const review = readIssueDecisionProjection(db, issue.id).request!;
    await reviewHumanIssue(db, issue.id, { action: "accept", review_request_id: review.id, review_revision: review.revision });
    await runPiAcceptanceCoordinatorOnce({ database: db, decideIssueAcceptance: async () => acceptance("accept") });
    expect(getIssue(db, issue.id)!.status).toBe("done");
  });

  test("等结论期间后台预起草回复：放行前不建卡、大脑看过才不二次唤醒；打回作废、兜底放行仍唤醒大脑", async () => {
    const setupDirectIssue = async (db: RunnerDatabase, title: string) => {
      const issue = completedIssue(db, title);
      const chat = upsertInboxChat(db, { source: "dingtalk-test", chat_key: `chat-${issue.id}`, chat_type: "direct" });
      const event = createExternalEvent(db, {
        source: chat.source, dedupe_key: `msg-${issue.id}`, content: "麻烦帮忙上一下 Dev",
        raw_json: { reply_target: { chat: "direct", conversationId: chat.chat_key } }
      });
      setExternalEventInboxFields(db, event.id, { inbox_chat_id: chat.id, sender_key: "menghao", actor: "Jackson 孟浩", is_self: false, inbox_status: "covered" });
      createActionProposal(db, {
        id: `source-${issue.id}`, origin: "inbox", skill_run_id: `triage:${issue.id}`, summary: title,
        source_item_ids: [`inbox_chat:${chat.id}`], evidence_refs: [`external_event:${event.id}`],
        actions: [{ type: "issue.create", payload: { title } }]
      });
      db.sqlite.run("update issues set source_turn_id=?, source_excerpt=? where id=?", [`inbox_chat:${chat.id}`, `proposal:source-${issue.id}`, issue.id]);
      const card = await buildIssueCompletionCard(db, issue.id);
      const held = await applyPiAcceptanceDecision({ database: db }, card, { ...decision("accept"), result_summary: "已部署到 Dev 并验证通过。" });
      // 预起草在后台跑，不拖住验收：返回时 issue 已在等结论。
      expect(held.status).toBe("in_progress");
      await settlePredraftsForTest();
      return { issue, fingerprint: card.fingerprint };
    };
    const latestMatter = (db: RunnerDatabase) => Number(db.sqlite.query<{ id: number }, []>("select id from matters order by id desc limit 1").get()!.id);
    const replyCardShown = (db: RunnerDatabase, id: string) => projectAppFeed(db).page.items.some((item) => item.type === "card" && item.card.id === `proposal:${id}`);
    const draftCreated = (db: RunnerDatabase, matterId: number) => readMatterView(db, matterId)!.events.find((event) => event.kind === "draft_created");

    // 场景 1：大脑看过预起草并放行 → 回复卡这时才建（用预起草的正文），记一笔 draft_created 但不再唤醒大脑。
    const db1 = await fixture();
    const { issue: issue1, fingerprint: fp1 } = await setupDirectIssue(db1, "部署到 Dev：7598c85");
    const draftId1 = completionReplyProposalId(issue1.id);
    expect(getActionProposal(db1, draftId1)).toBeNull();
    expect(predraftedCompletionReply(db1, issue1.id, fp1)).toBeTruthy();
    expect(replyCardShown(db1, draftId1)).toBe(false);
    let promptSeen = "";
    const run1 = await runMatterSessions(db1, {
      decide: async (_db, prompt) => {
        promptSeen = prompt;
        await call(db1, "matter_deliver", { matter_id: latestMatter(db1), mode: "push", text: "已部署到 Dev 并验证完成；已拟好给孟浩的回复，确认后可发。" });
      }
    });
    expect(run1.status).toBe("ran");
    expect(promptSeen).toContain("pre-drafted reply to the requester");
    expect(getIssue(db1, issue1.id)!.status).toBe("done");
    expect(getActionProposal(db1, draftId1)!.actions[0]!.payload.draft).toBe(predraftedCompletionReply(db1, issue1.id, fp1));
    expect(replyCardShown(db1, draftId1)).toBe(true);
    expect(draftCreated(db1, latestMatter(db1))).toMatchObject({ needs_decision: false });
    expect((await runMatterSessions(db1, { decide: async () => undefined })).reason).toBe("idle");

    // 回复还在后台写：先不叫醒，免得结果和回复分两次说；过了时限就不等了。
    const dbWait = await fixture();
    const { issue: issueWait } = await setupDirectIssue(dbWait, "部署到 Dev：回复还没写好");
    dbWait.sqlite.run("delete from issue_events where issue_id = ? and type = 'issue.completion_reply_predrafted.v1'", [issueWait.id]);
    const silent = async () => { await call(dbWait, "matter_deliver", { matter_id: latestMatter(dbWait), mode: "silent", text: "好" }); };
    expect((await runMatterSessions(dbWait, { decide: silent })).reason).toBe("predraft");
    expect((await runMatterSessions(dbWait, { now: new Date(Date.now() + 41_000), decide: async () => { throw new Error("model down"); } })).status).toBe("failed");

    // 场景 2：大脑打回重做 → 从没建过回复卡，旧结果写的正文不会被新一轮复用（按验收卡指纹取）。
    const db2 = await fixture();
    const { issue: issue2 } = await setupDirectIssue(db2, "部署到 Dev：待重做");
    const draftId2 = completionReplyProposalId(issue2.id);
    await runMatterSessions(db2, {
      runtime: { providers: { codex: new ContinuingProvider() } },
      decide: async () => { await call(db2, "matter_redispatch", { matter_id: latestMatter(db2), instruction: "请再补测移动端视频切换" }); }
    });
    expect(getActionProposal(db2, draftId2)).toBeNull();
    expect(replyCardShown(db2, draftId2)).toBe(false);
    expect(getIssue(db2, issue2.id)!.status).not.toBe("done");

    // 场景 3：大脑回合失败、兜底放行 → 大脑没看过这份回复，建卡后仍写待决的 draft_created，让它去问主人要不要发。
    const db3 = await fixture();
    const { issue: issue3 } = await setupDirectIssue(db3, "部署到 Dev：大脑回合失败");
    const run3 = await runMatterSessions(db3, { decide: async () => { throw new Error("model unavailable"); } });
    expect(run3.status).toBe("failed");
    expect(getIssue(db3, issue3.id)!.status).toBe("done");
    expect(getActionProposal(db3, completionReplyProposalId(issue3.id))?.status).toBe("proposed");
    expect(draftCreated(db3, latestMatter(db3))).toMatchObject({ needs_decision: true, decision_outcome: "pending" });
  });
});
