import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { runMatterSessions, type MatterDecide } from "./matterSession.ts";
import { addMatterIntent, appendMatterEvent, createMatter, linkEntity, readMatterView } from "./matterStore.ts";
import { createMatterTools } from "./matterTools.ts";

const open = useTestDatabase("main-pi-");
const WORDS = "合到 app-dev 部署 dev 看看";

function setup(db: RunnerDatabase, at: Date) {
  const matter = createMatter(db, { title: "孟浩三个分支", originKind: "inbox_proposal", now: at });
  addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "dingtalk:mh", rawQuote: WORDS, sourceText: `三个分支都推了，${WORDS}` });
  linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: "draft-1", role: "draft" });
  appendMatterEvent(db, {
    matterId: matter.id, kind: "issue_accepted", dedupeKey: "issue:1216:accepted", needsDecision: true, now: at,
    payload: { issue_id: 1216, result_summary: "三个分支都已收到，尚未合并部署。" }
  });
  return matter;
}
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t1", input as never, undefined, undefined, undefined as never);

describe("matter session turn", () => {
  test("a change is handled right away; what arrives during the turn goes into the next one", async () => {
    const db = await open();
    const now = new Date();
    const matter = setup(db, now);
    const seen: string[] = [];
    const decide: MatterDecide = async (_db, prompt) => {
      seen.push(prompt);
      if (seen.length === 1) for (const n of [1, 2]) appendMatterEvent(db, { matterId: matter.id, kind: "new_message", dedupeKey: `m${n}`, needsDecision: true, payload: { text: `补充${n}` } });
      await call(db, "matter_deliver", { matter_id: matter.id, mode: "silent", text: "知道了" });
    };
    expect(await runMatterSessions(db, { now, decide })).toMatchObject({ status: "ran", decided: 1 });
    expect(await runMatterSessions(db, { decide })).toMatchObject({ status: "ran", decided: 2 });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain("补充1");
    expect(seen[1]).toContain("补充2");
    expect((await runMatterSessions(db, { decide })).reason).toBe("idle");
  });

  test("cards made by triage a moment ago are already attached when the session looks at the new message", async () => {
    const db = await open();
    const { createActionProposal } = await import("../../db/repositories/pi/actionProposals.ts");
    const matter = createMatter(db, { title: "部署 Dev", originKind: "inbox_proposal" });
    db.sqlite.run("insert into external_events (id,source,external_id,dedupe_key,event_type,content,sender_key,is_self) values (31,'demo','e31','e31','message','好了吗','alice',0)");
    linkEntity(db, { matterId: matter.id, entityType: "external_event", entityId: 31, role: "context" });
    appendMatterEvent(db, { matterId: matter.id, kind: "new_message", dedupeKey: "e31", needsDecision: true, payload: { text: "好了吗" } });
    createActionProposal(db, { id: "just-drafted", origin: "inbox", skill_run_id: "triage:1", source_item_ids: ["inbox_chat:7"], evidence_refs: ["external_event:31"], summary: "回复进度",
      actions: [{ type: "message.reply_draft", requires_approval: true, payload: { draft: "还在部署，好了告诉你" } }] });
    let prompt = "";
    await runMatterSessions(db, { decide: async (_db, input) => { prompt = input; await call(db, "matter_deliver", { matter_id: matter.id, mode: "silent", text: "已有草稿" }); } });
    expect(prompt).toContain("pi_action_proposal:just-drafted");
    expect(prompt).toContain("还在部署，好了告诉你");
  });

  test("a tool decision settles the event; the prompt carries the requester's words and the stale draft", async () => {
    const db = await open();
    const at = new Date(Date.now() - 60_000);
    const matter = setup(db, at);
    let seen = "";
    const decide: MatterDecide = async (_db, prompt) => {
      seen = prompt;
      await call(db, "matter_set_status", { matter_id: matter.id, status: "in_progress", reason: "只核对了收到，还没合并部署" });
      await call(db, "draft_void", { draft_id: "draft-1", reason: "事实已变" }).catch(() => undefined);
    };
    expect(await runMatterSessions(db, { decide })).toMatchObject({ status: "ran", decided: 1, fallback: 0 });
    expect(seen).toContain(WORDS);
    expect(seen).toContain("[STALE draft]");
    expect(readMatterView(db, matter.id)!.events.find((event) => event.kind === "issue_accepted")!.decision_outcome).toBe("decided");
  });

  test("no decision or a failed turn falls back to pushing execution issue results without closing", async () => {
    for (const decide of [async () => undefined, async () => { throw new Error("model down"); }] as MatterDecide[]) {
      const db = await open();
      const matter = setup(db, new Date(Date.now() - 60_000));
      const result = await runMatterSessions(db, { decide });
      expect(result).toMatchObject({ decided: 0, fallback: 1 });
      const view = readMatterView(db, matter.id)!;
      expect(view.status).toBe("open");
      expect(view.events.find((event) => event.kind === "issue_accepted")!.decision_outcome).toBe("fallback");
      expect(view.events.find((event) => event.kind === "delivered")!.payload).toMatchObject({ mode: "push", actor: "fallback", text: "三个分支都已收到，尚未合并部署。" });
      expect(view.links[0].stale_at).not.toBe("");
    }
  });

  test("close needs evidence and marks the matter done", async () => {
    const db = await open();
    const matter = setup(db, new Date(Date.now() - 60_000));
    await runMatterSessions(db, {
      decide: async () => {
        await call(db, "matter_close", { matter_id: matter.id, summary: "三个提交已合入 app-dev 并部署 Dev", evidence_refs: ["issue:1217"], requirements: [{ asked: "合到 app-dev", evidence: "issue:1217 合并记录", met: true }, { asked: "部署 dev", evidence: "Dev 部署成功", met: true }] });
        await call(db, "matter_deliver", { matter_id: matter.id, mode: "brief", text: "孟浩的三个分支已合并部署到 Dev。" });
      }
    });
    expect(readMatterView(db, matter.id)).toMatchObject({ status: "done" });
  });

  test("#1216 场景：验收通过但未满足原意 → 补派一次沿用项目与配置 → 再次未满足达上限只能问小北；主人追加意图后恢复额度", async () => {
    const db = await open();
    const { insertIssue, insertProject } = await import("../../testing/harness.ts");
    const { createAgentProfile } = await import("../../db/repositories/agentProfiles.ts");
    const { getIssue } = await import("../../db/repositories/issues.ts");
    const at = new Date(Date.now() - 120_000);
    insertProject(db, "movo-mobile");
    createAgentProfile(db, { id: "prof-codex-1", name: "Codex 执行者", provider: "codex", model: "gpt-5" });
    const origIssueId = insertIssue(db, {
      project_id: "movo-mobile",
      title: "核对孟浩三个分支并部署 Dev",
      status: "done",
      agent_profile_id: "prof-codex-1"
    });
    const matter = createMatter(db, { title: "孟浩三个分支合并并部署 Dev", originKind: "inbox_proposal", projectId: "movo-mobile", now: at });
    addMatterIntent(db, {
      matterId: matter.id, kind: "original", requester: "dingtalk:mh",
      rawQuote: WORDS, sourceText: `三个分支都推了，${WORDS}`, doneCriteria: ["合并到 app-dev", "部署到 Dev 环境"]
    });
    linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: origIssueId, role: "execution", now: at });
    appendMatterEvent(db, {
      matterId: matter.id, kind: "issue_accepted", dedupeKey: "1216:run1:accepted", needsDecision: true, now: at,
      payload: { issue_id: origIssueId, result_summary: "已核对三个分支均已收到，但尚未合并到 app-dev 也未部署 Dev。" }
    });

    // 第 1 轮：主 Pi 发现未满足「合并并部署 Dev」，调用 matter_redispatch 补派一次
    let redispatchedIssueId = 0;
    const firstTurn = await runMatterSessions(db, {
      decide: async (_db, prompt) => {
        expect(prompt).toContain("管事");
        expect(prompt).toContain(WORDS);
        const res = await call(db, "matter_redispatch", {
          matter_id: matter.id,
          instruction: "上次只核对了分支已收到，未执行合并和部署。请把三个分支合入 app-dev 并完成 Dev 环境部署验证。"
        });
        redispatchedIssueId = (res.details as { issue_id: number }).issue_id;
      }
    });
    expect(firstTurn).toMatchObject({ status: "ran", decided: 1, fallback: 0 });
    expect(redispatchedIssueId).toBeGreaterThan(origIssueId);

    const followUp = getIssue(db, redispatchedIssueId)!;
    expect(followUp.project_id).toBe("movo-mobile");
    expect(followUp.agent_profile_id).toBe("prof-codex-1");
    expect(followUp.status).toBe("todo"); // enqueueIssue 已入队
    expect(followUp.description).toContain(WORDS);
    expect(followUp.description).toContain(`#${origIssueId}`);
    expect(followUp.description).toContain("未执行合并和部署");

    const viewAfterFirst = readMatterView(db, matter.id)!;
    expect(viewAfterFirst.status).toBe("in_progress");
    expect(viewAfterFirst.redispatch_count).toBe(1);
    expect(viewAfterFirst.links.some((l) => l.entity_type === "issue" && l.entity_id === String(redispatchedIssueId) && l.role === "execution")).toBe(true);
    expect(viewAfterFirst.events.some((e) => e.kind === "redispatched")).toBe(true);

    // 第 2 轮：补派任务结束后依然未部署成功 → 再调 matter_redispatch 被上限拒绝，只能改用 matter_ask_user 问小北
    db.sqlite.run("update issues set status = 'done' where id = ?", [redispatchedIssueId]);
    appendMatterEvent(db, {
      matterId: matter.id, kind: "issue_accepted", dedupeKey: "1216:run2:accepted", needsDecision: true,
      now: new Date(Date.now() - 30_000),
      payload: { issue_id: redispatchedIssueId, result_summary: "已合并到 app-dev，但 Dev 部署权限不足未能部署。" }
    });
    let limitError = "";
    const secondTurn = await runMatterSessions(db, {
      decide: async () => {
        try {
          await call(db, "matter_redispatch", { matter_id: matter.id, instruction: "再试一次部署" });
        } catch (error) {
          limitError = error instanceof Error ? error.message : String(error);
        }
        await call(db, "matter_ask_user", {
          matter_id: matter.id,
          question: "三个分支已合入 app-dev，但 Dev 部署权限不足，需要你确认或手动触发部署。"
        });
      }
    });
    expect(secondTurn).toMatchObject({ status: "ran", decided: 1, fallback: 0 });
    expect(limitError).toContain("matter_ask_user");
    expect(readMatterView(db, matter.id)).toMatchObject({ status: "waiting_user", redispatch_count: 1 });

    // 主人追加新意图（owner_amendment）后补派额度清零，允许再补派一次
    addMatterIntent(db, {
      matterId: matter.id, kind: "owner_amendment", requester: "owner",
      rawQuote: "Dev 权限已开好，重新部署一遍", sourceText: "Dev 权限已开好，重新部署一遍"
    });
    const thirdRes = await call(db, "matter_redispatch", { matter_id: matter.id, instruction: "权限已开，重新执行 Dev 部署" });
    expect((thirdRes.details as { redispatch_count: number }).redispatch_count).toBe(1);
  });

  test("#1301/#1302 场景：原执行任务仍在 triage/todo/in_progress 且未进入等大脑验收结论时，拒绝 matter_redispatch 且不消耗补派额度", async () => {
    const db = await open();
    const { insertIssue, insertProject } = await import("../../testing/harness.ts");
    const at = new Date(Date.now() - 60_000);
    insertProject(db, "movo-web");
    for (const status of ["triage", "todo", "in_progress"] as const) {
      const issueId = insertIssue(db, { project_id: "movo-web", title: `按新版设计推进（${status}）`, status });
      const matter = createMatter(db, { title: `推进工作台-${status}`, originKind: "inbox_proposal", projectId: "movo-web", now: at });
      linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution", now: at });
      await expect(call(db, "matter_redispatch", {
        matter_id: matter.id,
        instruction: "请按新版设计推进"
      })).rejects.toThrow(`execution issue #${issueId} is still ${status}`);
      expect(readMatterView(db, matter.id)!.redispatch_count).toBe(0);
    }
  });

  test("宁不结案不乱判、宁进简报不乱推：有一条没做到就拒绝结案；推送不说主人要做什么就进简报", async () => {
    const db = await open();
    const matter = setup(db, new Date(Date.now() - 60_000));
    await expect(call(db, "matter_close", { matter_id: matter.id, summary: "收到了", evidence_refs: ["issue:1216"], requirements: [
      { asked: "确认三个分支收到", evidence: "远端都有", met: true }, { asked: "合到 app-dev 部署 dev", evidence: "", met: false }
    ] })).rejects.toThrow("合到 app-dev 部署 dev");
    expect(readMatterView(db, matter.id)!.status).not.toBe("done");
    const result = await call(db, "matter_deliver", { matter_id: matter.id, mode: "push", text: "三个分支都收到了。" });
    expect(result.details).toMatchObject({ mode: "brief", downgraded_from: "push" });
    const asked = await call(db, "matter_deliver", { matter_id: matter.id, mode: "push", text: "孟浩在等你确认要不要合并。", owner_action: "回复孟浩是否合并到 app-dev" });
    expect(asked.details).toMatchObject({ mode: "push" });
    // 关联了派出去执行的 issue 后，即使不需要主人立即操作，汇报结果也允许直接 push（#1299）
    linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: 1299, role: "execution" });
    const executionResult = await call(db, "matter_deliver", { matter_id: matter.id, mode: "push", text: "评估完成，建议暂不回退，本次无需你操作。" });
    expect(executionResult.details).toMatchObject({ mode: "push" });
  });

  test("草稿在后台回合开始前已被主人批准发送后，自动结掉 draft_created 不再触发后台回合；后续事件提示按执行结果标注是否已发送", async () => {
    const db = await open();
    const { createActionProposal, approveActionProposal } = await import("../../db/repositories/pi/actionProposals.ts");
    const at = new Date(Date.now() - 60_000);
    const matter = createMatter(db, { title: "部署到 Dev：7598c85", originKind: "inbox_proposal", now: at });
    const draftId = "inbox-completion-reply:issue:1306";
    createActionProposal(db, {
      id: draftId,
      skill_run_id: "completion_reply:1306",
      source_item_ids: ["inbox_chat:2"],
      summary: "告诉对方 #1306 已经做完",
      origin: "inbox",
      actions: [{ id: "completion-reply-draft", type: "message.reply_send", summary: "告诉对方 #1306 已经做完", payload: { draft: "已经部署到 Dev" }, risk: "low", requires_approval: true }]
    });
    linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: draftId, role: "draft", now: at });
    appendMatterEvent(db, {
      matterId: matter.id, kind: "draft_created", dedupeKey: `draft_created:${draftId}`, needsDecision: true, now: at,
      payload: { draft_id: draftId }
    });

    // 主人在后台回合开始前直接批准发送草稿 → draft_created 立刻被结掉，不再跑后台回合
    approveActionProposal(db, draftId, "user:mobile");
    expect(readMatterView(db, matter.id)!.events.find((event) => event.kind === "draft_created")!.decision_outcome).toBe("decided");
    let called = false;
    const idleResult = await runMatterSessions(db, { decide: async () => { called = true; } });
    expect(idleResult).toMatchObject({ status: "skipped", reason: "idle" });
    expect(called).toBe(false);

    // 兜底：即便存在历史未结的 draft_created（草稿已 approved），runMatterSessions 也会自动结掉并跳过
    appendMatterEvent(db, {
      matterId: matter.id, kind: "draft_created", dedupeKey: `draft_created:${draftId}:legacy`, needsDecision: true, now: at,
      payload: { draft_id: draftId }
    });
    const legacyResult = await runMatterSessions(db, { decide: async () => { called = true; } });
    expect(legacyResult).toMatchObject({ status: "skipped", reason: "idle" });
    expect(called).toBe(false);
    expect(readMatterView(db, matter.id)!.events.find((event) => event.dedupe_key === `draft_created:${draftId}:legacy`)!.decision_outcome).toBe("decided");

    // 后续若因其他事件再次唤醒同一 Matter，linkFacts 明确标注该回复草稿已批准发送、不再待确认
    // 「批准」不等于「已发送」：按回复动作的执行结果说，发送失败时明说没发出去，大脑才会去补救。
    const { updateActionProposalActions, getActionProposal } = await import("../../db/repositories/pi/actionProposals.ts");
    const promptWith = async (execution: Record<string, unknown>, dedupeKey: string) => {
      const proposal = getActionProposal(db, draftId)!;
      updateActionProposalActions(db, draftId, proposal.actions.map((action) => ({ ...action, ...execution })));
      appendMatterEvent(db, { matterId: matter.id, kind: "new_message", dedupeKey, needsDecision: true, now: at, payload: { text: "收到，辛苦了" } });
      let promptSeen = "";
      await runMatterSessions(db, {
        decide: async (_db, prompt) => {
          promptSeen = prompt;
          await call(db, "matter_deliver", { matter_id: matter.id, mode: "silent", text: "无需处理" });
        }
      });
      return promptSeen;
    };
    expect(await promptWith({}, "new_message:after_sent")).toContain("send result not recorded");
    expect(await promptWith({ execution_status: "completed" }, "new_message:sent")).toContain("handed off for sending; no longer pending confirmation");
    expect(await promptWith({ execution_status: "pending" }, "new_message:pending")).toContain("not confirmed sent yet");
    const failed = await promptWith({ execution_status: "failed", error: "draft is stale" }, "new_message:failed");
    expect(failed).toContain("approved by the owner but NOT sent (draft is stale)");
  });
});
