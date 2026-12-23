/** ADR-XW-0104：批准结果只回到提交它的那段会话，且只回一次；没有来源会话的普通卡片不猜。执行者是假的，数据全部是构造的。 */
import { expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { getIssue, listIssues } from "../../db/repositories/issues.ts";
import { createPiConversation, getPiAction, listPiActions } from "../../db/repositories/pi.ts";
import { continueChatsWithActionResults } from "../../http/pi/piConversationActionResults.ts";
import { approveAndExecuteActionProposal } from "../../http/pi/piActionProposalExecution.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.ts";
import { autonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { useDatabaseCleanup, useTempDirs } from "../../testing/harness.ts";
import { createPendingPiAction } from "../actions/actionEngine.ts";
import { unreturnedActions } from "../actions/actionReturns.ts";
import { createPiDispatchPlanTools } from "../brain/dispatchPlanTool.ts";
import { entrustMatter } from "./entrustedMatter.ts";
import { recordIssueAccepted } from "./matterIssueEvents.ts";
import { runMatterSessions } from "./matterSession.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { addMatterIntent, appendMatterEvent, createMatter, matterForEntity, readMatterView } from "./matterStore.ts";
import { createMatterTools } from "./matterTools.ts";

const tempDir = useTempDirs("approval-returns-");
const track = useDatabaseCleanup();
const inbox = autonomyFixture("approval-returns-inbox-");
const CHAT = "web-chat";
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);

type Origin = "matter" | "chat";
async function submitted(origin: Origin, payload: Record<string, unknown> = {}) {
  const stateDir = join(await tempDir(), "state");
  let db = track(await openDatabase({ stateDir }));
  const matter = createMatter(db, { title: "换配置", originKind: "owner_chat", status: "in_progress" });
  addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "owner", rawQuote: "换完配置重启", sourceText: "换完配置重启" });
  if (origin === "matter") appendMatterEvent(db, { matterId: matter.id, kind: "take_on", dedupeKey: "take_on", needsDecision: true });
  ensureDefaultPiAgent(db);
  createPiConversation(db, { id: CHAT, pi_agent_id: "runner-default", session_file: "chat.jsonl" });
  const conversation = origin === "matter" ? matterConversationId(matter.id) : CHAT;
  let id = "";
  const submit = async () => {
    id = (createPendingPiAction(db, { source: "pi_main", conversationID: conversation }, { actionType: "system.restart", payload: { reason: "配置已更新", ...payload }, rationale: "重启让配置生效" }) as { action_id: string }).action_id;
  };
  if (origin === "matter") expect(await runMatterSessions(db, { decide: submit })).toMatchObject({ waiting: 1, decided: 0, fallback: 0 });
  else await submit();
  expect(getPiAction(db, id)).toMatchObject({ status: "pending", gate_decision: "ask", conversation_id: conversation });
  let ran = 0;
  const heard = { matter: [] as string[], chat: [] as string[] };
  /** 两条路各轮询两次，看结果送到了谁那里。 */
  const poll = async () => {
    for (let round = 0; round < 2; round++) {
      await runMatterSessions(db, { decide: async (_db, prompt) => { heard.matter.push(prompt); await call(db, "matter_deliver", { matter_id: matter.id, mode: "silent", text: "" }); } });
      await continueChatsWithActionResults({ database: db } as never, { waitForIdle: async () => true,
        prompt: (async (_context: unknown, input: { conversationId: string; prompt: string }) => { heard.chat.push(`${input.conversationId}\n${input.prompt}`); return { status: "completed", text: "" }; }) as never });
    }
  };
  return {
    heard, id, poll, ran: () => ran, db: () => db,
    decide: (decision: "approve" | "reject") => resolvePiActionDecision({ database: db, restartDelayMs: 0, restartProcess: () => { ran += 1; }, supervisorManaged: true }, { actionID: id, decision, actor: "user" }),
    reopen: async () => { db.close(); db = track(await openDatabase({ stateDir })); }
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test.each(["matter", "chat"] as const)("an approval submitted from a %s session: nothing runs before the owner says so, and the result goes back there once, across a restart", async (origin) => {
  const f = await submitted(origin);
  await f.poll();
  expect(f.heard).toEqual({ matter: [], chat: [] });
  expect(f.ran()).toBe(0);
  await f.decide("approve");
  await settle();
  expect(getPiAction(f.db(), f.id)!.status).toBe("completed");
  expect(f.ran()).toBe(1);
  await f.reopen();
  await f.poll();
  const other = origin === "matter" ? "chat" : "matter";
  expect(f.heard[origin]).toHaveLength(1);
  expect(f.heard[origin][0]).toContain(f.id);
  expect(f.heard[origin][0]).toContain("completed");
  if (origin === "chat") expect(f.heard.chat[0]).toStartWith(`${CHAT}\n`);
  expect(f.heard[other]).toEqual([]);
  await f.reopen();
  await f.poll();
  expect(f.heard[origin]).toHaveLength(1);
  expect(f.ran()).toBe(1);
});

test.each([["reject", "declined_by_owner"], ["expire", "expired_without_answer"]] as const)("%s: the action never runs; the matter hears it once, a chat only with the owner's next message", async (how, outcome) => {
  for (const origin of ["matter", "chat"] as const) {
    const f = await submitted(origin, how === "expire" ? { lease_expires_at: new Date(Date.now() + 40).toISOString() } : {});
    if (how === "reject") await f.decide("reject");
    else { await new Promise((resolve) => setTimeout(resolve, 60)); await expect(f.decide("approve")).rejects.toThrow("expired"); }
    await f.reopen();
    await f.poll();
    expect(f.ran()).toBe(0);
    expect(f.heard.chat).toEqual([]);
    if (origin === "matter") {
      expect(f.heard.matter).toHaveLength(1);
      expect(f.heard.matter[0]).toContain(outcome);
    } else expect(unreturnedActions(f.db(), { conversationId: CHAT }).map((action) => action.id)).toEqual([f.id]);
  }
});

test("a colleague's task card: approving it creates the task, and only the finished task wakes the matter again", async () => {
  const f = await inbox();
  const id = entrustMatter(f.db, { title: "导出按钮没反应", source: "demo-im", chatId: f.chats["chat-a"]!, projectId: "demo-project", eventIds: [f.ids.a2!], now: new Date() });
  const dispatch = createPiDispatchPlanTools(f.db, { source: "pi_main", conversationID: matterConversationId(id) }).find((tool) => tool.name === "dispatch_start")!;
  let proposalID = "";
  const first = await runMatterSessions(f.db, { decide: async () => {
    const done = await dispatch.execute("d", { title: "修导出按钮", body: "修好导出按钮", project_id: "demo-project", provider: "codex", acceptance: "能导出" } as never, undefined, undefined, undefined as never);
    expect(done.details).toMatchObject({ started: false, waiting_for_owner: true });
    proposalID = (done.details as { proposal_id: string }).proposal_id;
  } });
  expect(first).toMatchObject({ status: "ran", reason: "" });
  expect(listIssues(f.db, {})).toEqual([]);
  const asleep = async () => expect((await runMatterSessions(f.db, { decide: async () => { throw new Error("must not wake yet"); } })).reason).toBe("idle");
  await asleep();

  await approveAndExecuteActionProposal(f.context, { proposalID, actor: "user" });
  const [issue] = listIssues(f.db, {});
  expect(listPiActions(f.db, {})[0]).toMatchObject({ action_type: "issue.create", status: "completed", conversation_id: "" });
  expect(unreturnedActions(f.db)).toEqual([]);
  // 建出任务不是做完任务：不叫醒、不结案。
  await asleep();
  expect(readMatterView(f.db, id)!.status).not.toBe("done");

  recordIssueAccepted(f.db, getIssue(f.db, issue!.id)!, { resultSummary: "导出恢复了", fingerprint: "fp-1" });
  expect(matterForEntity(f.db, "issue", issue!.id)).toBe(id);
  recordIssueAccepted(f.db, getIssue(f.db, issue!.id)!, { resultSummary: "导出恢复了", fingerprint: "fp-1" });
  const prompts: string[] = [];
  const result = await runMatterSessions(f.db, { decide: async (_db, prompt, turn) => { prompts.push(prompt); expect(turn.matterId).toBe(id); await call(f.db, "matter_deliver", { matter_id: id, mode: "push", text: "导出恢复了。" }); } });
  expect(result).toMatchObject({ status: "ran", reason: "", decided: 1, fallback: 0 });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("导出恢复了");
  expect(readMatterView(f.db, id)!.status).not.toBe("done");
  await asleep();
});

test("an ordinary inbox card has no session to go back to, whatever else is open for the same person and project", async () => {
  const f = await inbox();
  ensureDefaultPiAgent(f.db);
  createPiConversation(f.db, { id: CHAT, pi_agent_id: "runner-default", session_file: "chat.jsonl" });
  const other = createMatter(f.db, { title: "同一个人的另一件事", originKind: "inbox_proposal", projectId: "demo-project", status: "in_progress" });
  const proposal = f.inboxProposal({ type: "issue.create", event: "a2", payload: { title: "修导出", body: "修导出", project_id: "demo-project", status: "triage", inbox_chat_id: f.chats["chat-a"], source: "demo-im" } });
  const done = await approveAndExecuteActionProposal(f.context, { proposalID: proposal.id, actor: "user" });
  expect(done.executions[0]!.execution_status).toBe("completed");
  expect(getPiAction(f.db, done.executions[0]!.pi_action_id)!.conversation_id).toBe("");
  expect(unreturnedActions(f.db)).toEqual([]);
  let woke = 0;
  await runMatterSessions(f.db, { decide: async () => { woke += 1; } });
  await continueChatsWithActionResults({ database: f.db } as never, { waitForIdle: async () => true, prompt: (async () => { woke += 1; return { status: "completed", text: "" }; }) as never });
  expect(woke).toBe(0);
  expect(readMatterView(f.db, other.id)!.events).toEqual([]);
  expect(f.db.sqlite.query("select * from pi_action_returns").all()).toEqual([]);
});
