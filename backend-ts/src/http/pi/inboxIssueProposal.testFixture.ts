import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import type { AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";

/** 按分拣落地的形状造一个 triage issue 提案：提案加一条指向它的结论。 */
export function issueProposal(f: AutonomyFixture, projectId = "demo-project", chat = "chat-a") {
  const proposal = f.inboxProposal({
    chat, type: "issue.create", event: chat === "chat-a" ? "a2" : undefined,
    payload: { title: "导出按钮没反应", body: "用户反馈", status: "triage", project_id: projectId, inbox_chat_id: f.chats[chat] }
  });
  const eventId = Number(proposal.evidence_refs[0]!.split(":")[1]);
  createInboxDecision(f.db, {
    triage_run_id: 1, inbox_chat_id: f.chats[chat]!, conclusion: "triage_issue", event_ids: [eventId],
    project_id: projectId, proposal_id: proposal.id
  });
  return proposal;
}

/** 用户在待我处理里批准（与网页 / App 同一入口）。 */
export async function approveAsUser(f: AutonomyFixture, id: string, body: Record<string, unknown> = {}) {
  const response = await f.call(`/api/pi/action-proposals/${id}/approve`, { method: "POST", json: body });
  if (response.status !== 200) throw new Error(`approve failed: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body;
}

