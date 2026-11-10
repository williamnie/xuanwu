// 会话绑定项目提示的测试夹具。全部为构造数据，不含任何真实会话、联系人或私人导出。
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { listAttentionInboxItems } from "../../db/repositories/intakeRuns.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { autonomyFixture, type AutonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { INBOX_PROJECT_BINDING_SUGGESTION_INTENT } from "./projectBindingSuggestion.ts";

export const OTHER_PROJECT = "other-project";

export function bindingFixture(prefix = "xuanwu-binding-suggestion-") {
  const setup = autonomyFixture(prefix);
  return async () => {
    const f = await setup();
    const repo = join(dirname(f.db.path), "other-repo");
    mkdirSync(repo, { recursive: true });
    createProject(f.db, { id: OTHER_PROJECT, name: "Other", cwd: repo });
    return f;
  };
}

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

export function bindingSuggestions(f: AutonomyFixture, status?: string) {
  return listAttentionInboxItems(f.db, { limit: 100, ...(status ? { status } : {}) })
    .filter((item) => item.primary_intent === INBOX_PROJECT_BINDING_SUGGESTION_INTENT);
}
