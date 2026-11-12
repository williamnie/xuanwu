import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { SELF } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getPiMemoryItem } from "../../db/repositories/pi.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { runInboxProposalAutonomy } from "../../http/pi/piInboxAutonomyExecution.ts";
import { autonomyFixture, SOURCE } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { chatCircle } from "../circle/chatCircle.ts";
import { parseTellOutput, tellPi } from "./tellPi.ts";
import { undoTell } from "./tellUndo.ts";

// "告诉 Pi"与消息页结论行（personal-agent-experience 5.4）。全部为构造数据、假模型。
useProcessTimeZone("Asia/Shanghai");
const setup = autonomyFixture("xuanwu-tell-");
const say = (output: Record<string, unknown>): TriageModel => async () => ({ output: `好的\n\`\`\`json\n${JSON.stringify({ reply: "好", text: "", project_id: "", tier: "", ...output })}\n\`\`\``, model: "fake" });

describe("告诉 Pi", () => {
  test("remembers a fact about the person you are talking to, as your own words; undo removes it once", async () => {
    const f = await setup();
    const chatId = f.chats["chat-a"]!;
    const result = await tellPi(f.db, { text: "她是做落地页的", chatId, actor: "owner", model: say({ action: "remember_person", text: "u-alice 负责落地页开发" }) });
    expect(result).toMatchObject({ action: "remember_person", receipt: "我记下了：u-alice 负责落地页开发" });
    const circle = chatCircle(f.db, chatId)!;
    expect(circle.person?.memories).toEqual([expect.objectContaining({ content: "u-alice 负责落地页开发", confirmed: true })]);
    const memoryId = circle.person!.memories[0]!.id;
    expect(getPiMemoryItem(f.db, memoryId)).toMatchObject({ authority: "user_explicit", scope: "person", scope_id: `${SOURCE}:u-alice` });
    undoTell(f.db, result.undo_id, "owner");
    expect(getPiMemoryItem(f.db, memoryId)).toBeNull();
    expect(() => undoTell(f.db, result.undo_id, "owner")).toThrow("已经撤销过了");
    // 又说了一遍：可以重新记下
    expect((await tellPi(f.db, { text: "她是做落地页的", chatId, actor: "owner", model: say({ action: "remember_person", text: "u-alice 负责落地页开发" }) })).receipt).toContain("我记下了");
  });

  test("not this project: moves only its not-yet-started engineering issue without binding; undo restores the issue", async () => {
    const f = await setup();
    const repo = join(dirname(f.db.path), "other-repo");
    mkdirSync(repo, { recursive: true });
    createProject(f.db, { id: "other-project", name: "Other", cwd: repo });
    const chatId = f.chats["chat-a"]!;
    const proposal = f.inboxProposal({ type: "issue.create", event: "a2" });
    const created = await runInboxProposalAutonomy(f.context, proposal.id);
    expect(created.status).toBe("auto_executed");
    const issueId = Number(f.db.sqlite.query<{ id: number }, [string]>("select id from issues where source_turn_id=?").get(`inbox_chat:${chatId}`)?.id);
    expect(getIssue(f.db, issueId!)?.project_id).toBe("demo-project");
    const result = await tellPi(f.db, { text: "不是 demo，是 other", chatId, actor: "owner", model: say({ action: "bind_project", project_id: "other-project" }) });
    expect(result.receipt).toBe("改好了：这个会话里 1 件还没开始的工程活已改到 Other");
    expect(getInboxChat(f.db, chatId)).toMatchObject({ project_id: "", project_binding: "none" });
    expect(getIssue(f.db, issueId!)?.project_id).toBe("other-project");
    undoTell(f.db, result.undo_id, "owner");
    expect(getInboxChat(f.db, chatId)).toMatchObject({ project_id: "", project_binding: "none" });
    expect(getIssue(f.db, issueId!)?.project_id).toBe("demo-project");
    // 不存在的项目：只回答，不改
    expect((await tellPi(f.db, { text: "是 nope", chatId, actor: "owner", model: say({ action: "bind_project", project_id: "nope" }) })).action).toBe("none");
  });

  test("undoing a historical bind event never restores its old chat binding", async () => {
    const f = await setup();
    const chatId = f.chats["chat-a"]!;
    const id = `tell:${crypto.randomUUID()}`;
    createPiActionEvent(f.db, { action_id: id, actor: "owner", event_type: "tell.applied", payload_json: JSON.stringify({
      change: { kind: "bind_project", chat_id: chatId, before: { project_id: "demo-project", binding: "user_bound" }, after: "other-project", issues: [] }
    }) });
    undoTell(f.db, id, "owner");
    expect(getInboxChat(f.db, chatId)).toMatchObject({ project_id: "", project_binding: "none" });
  });

  test("moving projects leaves started engineering work alone", async () => {
    const f = await setup();
    createProject(f.db, { id: "other-project", name: "Other", cwd: dirname(f.db.path) });
    const chatId = f.chats["chat-a"]!;
    const proposal = f.inboxProposal({ type: "issue.create", event: "a2" });
    await runInboxProposalAutonomy(f.context, proposal.id);
    const issueId = Number(f.db.sqlite.query<{ id: number }, [string]>("select id from issues where source_turn_id=?").get(`inbox_chat:${chatId}`)?.id);
    f.db.sqlite.run("update issues set status='running' where id=?", [issueId]);
    const result = await tellPi(f.db, { text: "改到 other", chatId, actor: "owner", model: say({ action: "bind_project", project_id: "other-project" }) });
    expect(getIssue(f.db, issueId)?.project_id).toBe("demo-project");
    expect(getInboxChat(f.db, chatId)).toMatchObject({ project_id: "", project_binding: "none" });
    undoTell(f.db, result.undo_id, "owner");
    expect(getIssue(f.db, issueId)?.project_id).toBe("demo-project");
  });

  test("person rules and group chats: no counterpart means no person changes", async () => {
    const f = await setup();
    const direct = await tellPi(f.db, { text: "她的闲聊都不用管", chatId: f.chats["chat-a"]!, actor: "owner", model: say({ action: "person_tier", tier: "context_only" }) });
    expect(direct.receipt).toBe("好的：以后他的消息我只当背景看");
    expect(findInboxPerson(f.db, SOURCE, "u-alice")?.tier_override).toBe("context_only");
    undoTell(f.db, direct.undo_id, "owner");
    expect(findInboxPerson(f.db, SOURCE, "u-alice")?.tier_override).toBe("");
    const group = await tellPi(f.db, { text: "他的闲聊不用管", chatId: f.chats["group-x"]!, actor: "owner", model: say({ action: "person_tier", tier: "excluded" }) });
    expect(group).toMatchObject({ action: "none", undo_id: "" });
    await expect(tellPi(f.db, { text: "你好", chatId: 0, actor: "owner" })).rejects.toThrow("还没接上模型");
    expect(parseTellOutput('{"reply":"嗯","action":"delete_all","tier":"weird"}')).toMatchObject({ action: "none", tier: "" });
  });

  test("api: tell and undo; managed executors are refused; chat circle shows outcomes", async () => {
    const f = await setup();
    const proposal = f.inboxProposal({ type: "reminder.create" });
    expect((await f.call("/api/pi/tell", { method: "POST", json: { text: "x" }, headers: { "x-xuanwu-managed-execution": "1" } })).status).toBe(403);
    expect((await f.call("/api/pi/tell", { method: "POST", json: { text: "" } })).status).toBe(400);
    expect((await f.call("/api/pi/tell/undo", { method: "POST", json: { undo_id: "bad" } })).status).toBe(400);
    const circle = await f.call(`/api/circle/chats/${f.chats["chat-a"]}`);
    expect(circle.status).toBe(200);
    expect(circle.body.person).toMatchObject({ person_key: "u-alice" });
    expect((await f.call("/api/circle/chats/99999")).status).toBe(404);
    expect(proposal.status).toBe("proposed");
  });

  test("conclusion outcomes: waiting on you, you already replied, issue built", async () => {
    const f = await setup();
    const chatId = f.chats["chat-a"]!;
    const decide = (conclusion: string, proposalId: string) => createInboxDecision(f.db, {
      triage_run_id: 0, inbox_chat_id: chatId, conclusion: conclusion as never, event_ids: [f.ids.a1!], proposal_id: proposalId
    });
    const waiting = f.inboxProposal({ type: "reminder.create" });
    const draft = f.inboxProposal({ type: "message.reply_draft" });
    const issue = f.inboxProposal({ type: "issue.create", event: "a2" });
    const ids = [decide("reminder", waiting.id).id, decide("reply_draft", draft.id).id, decide("triage_issue", issue.id).id];
    await runInboxProposalAutonomy(f.context, issue.id);
    ingestInboxEvent(f.db, {
      type: "event", id: "self-x", occurred_at: "2026-10-31T09:30:00.000Z", chat: { key: "chat-a", type: "direct", label: "chat-a-label" },
      thread_key: "", sender: { key: SELF, name: "me" }, is_self: true, text: "好的", truncated: false, reply_target: { chat: "chat-a" }, hints: {}, url: ""
    }, { source: SOURCE, selfIds: [SELF] });
    const outcomes = new Map(chatCircle(f.db, chatId)!.outcomes.map((item) => [item.decision_id, item]));
    expect(outcomes.get(ids[0]!)?.state).toBe("waiting");
    expect(outcomes.get(ids[1]!)?.state).toBe("replied");
    expect(outcomes.get(ids[2]!)).toMatchObject({ state: "done", issue: { status: "triage" } });
  });
});
