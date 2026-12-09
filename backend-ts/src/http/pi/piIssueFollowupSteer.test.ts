import { expect, test } from "bun:test";
import { autonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { approveAndExecuteActionProposal } from "./piActionProposalExecution.ts";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { createMatter, linkEntity } from "../../pi/matters/matterStore.ts";
import { appendInboxIssueFollowup } from "../../pi/inbox/triageIssueFollowup.ts";
import type { ExecutorProvider } from "../../providers/types.ts";

const setup = autonomyFixture("issue-followup-steer-");

test("approving a follow-up card sends the colleague's message into the running session", async () => {
  const f = await setup();
  f.db.sqlite.run("insert into issues(project_id,title,description,status,created_at,updated_at) values('demo-project','导出按钮','原文','in_progress','2026-12-09T00:00:00Z','2026-12-09T00:00:00Z')");
  const issueId = f.db.sqlite.query<{ id: number }, []>("select max(id) id from issues").get()!.id;
  const matter = createMatter(f.db, { title: "导出按钮", originKind: "issue", status: "open" });
  linkEntity(f.db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution" });
  upsertAgentSession(f.db, { provider: "codex", provider_session_id: "thread-1", issue_id: issueId, project_id: "demo-project", status: "running" });
  const eventId = f.ids.a2!;
  appendInboxIssueFollowup(f.db, matter.id, "demo-project", [eventId], [{
    event_id: eventId, to_triage: true, text: "导出也要支持 CSV", ref: "e1", occurred_at: "", local_time: "",
    sender_key: "u-alice", sender_name: "Alice", is_self: false
  }]);
  const proposal = listActionProposals(f.db, { status: "proposed" }).find((item) => item.id.startsWith("issue-followup-steer:"))!;
  expect(proposal.source_item_ids).toEqual([`inbox_chat:${f.chats["chat-a"]}`]);
  // 会话在等待批准期间继续推进，批准时不能因此判过期。
  upsertAgentSession(f.db, { provider: "codex", provider_session_id: "thread-1", issue_id: issueId, project_id: "demo-project", status: "running", preview: "next turn" });

  const calls: Array<{ prompt: string; sessionId: string; mode: string }> = [];
  const provider = { sendSessionMessage: async (input: { prompt: string; sessionId: string; mode: string }) => { calls.push(input); return { turn_id: "turn-2" }; } } as unknown as ExecutorProvider;
  const result = await approveAndExecuteActionProposal({ ...f.context, providers: { codex: provider } }, { proposalID: proposal.id, actor: "user" });
  expect(result.executions[0]?.error ?? "").toBe("");
  expect(result.executions[0]?.execution_status).toBe("completed");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ sessionId: "thread-1", mode: "steer" });
  expect(calls[0]!.prompt).toContain("导出也要支持 CSV");
});
