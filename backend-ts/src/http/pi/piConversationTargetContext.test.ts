import { describe, expect, test } from "bun:test";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { listPiActionEvents } from "../../db/repositories/pi.ts";
import { cancelSupervisorCommitment, createSupervisorCommitment } from "../../pi/supervisor/supervisorCommitments.ts";
import { preparePiConversationTurn } from "./piConversationApi.preparePiConversationTurn.ts";
import { activePiRuns } from "./piConversationView.ts";
import { createTestFixture } from "./piConversationMessagesApi.testFixture.ts";

const { piFixture } = createTestFixture();

describe("conversation runtime target identity", () => {
  for (const status of ["cancelled", "active"] as const) {
    for (const sameConversation of [false, true]) {
      test(`prepares a global turn with a ${status} orphan in ${sameConversation ? "the current" : "another"} conversation`, async () => {
        const { database, open } = await piFixture();
        const conversationID = "feishu-chat-orphan-target";
        const originID = sameConversation ? conversationID : "feishu-chat-historical";
        await open(conversationID);
        if (!sameConversation) await open(originID);
        const issue = createIssue(database, { project_id: "demo", title: "Deleted historical task", status: "todo" });
        const { watch } = createSupervisorCommitment(database, {
          issue_ids: [issue.id],
          project_id: "demo",
          origin_conversation_id: originID,
          source_event_id: `historical-${issue.id}`,
          condition: { commitment: { schema_version: "xw.supervisor-commitment.v1" } }
        });
        if (status === "cancelled") cancelSupervisorCommitment(database, watch.id);
        // 模拟修复前遗留的悬空引用，不经新的删除清理路径。
        database.sqlite.run("delete from issues where id=?", [issue.id]);
        const turn = await preparePiConversationTurn({ database }, conversationID, { prompt: "你好" });
        try {
          expect(turn.runtime.session.systemPrompt).not.toContain(watch.id);
          expect(turn.runtime.session.systemPrompt).toContain("No active commitments for this context.");
          const audit = listPiActionEvents(database, {
            conversationId: conversationID, eventType: "runtime_context_projected"
          }).at(-1)!;
          expect(JSON.parse(audit.payload_json).target).toEqual({
            binding: "conversation_only", issue_id: 0, project_id: ""
          });
          if (status === "active") {
            expect(listPiActionEvents(database, {
              conversationId: originID, eventType: "supervisor_commitment_missing_work"
            })).toHaveLength(1);
          }
        } finally {
          turn.runtime.dispose();
          activePiRuns.delete(turn.conversation.id);
        }
      });
    }
  }

  test("carries the trusted one-shot Issue into the runtime envelope and audit", async () => {
    const { database, open } = await piFixture();
    const issue = createIssue(database, { project_id: "demo", title: "Notification target", status: "needs_user" });
    await open("feishu-chat-target");
    const turn = await preparePiConversationTurn({ database }, "feishu-chat-target", {
      prompt: "这个我人工处理了，改成完成吧"
    }, { targetIssueId: issue.id });
    try {
      const audit = listPiActionEvents(database, {
        conversationId: turn.conversation.id, eventType: "runtime_context_projected"
      }).at(-1)!;
      // 目标进入信封，但不会扩大工具审计、通知和记忆的默认归属。
      expect(audit.issue_id).toBe(0);
      expect(JSON.parse(audit.payload_json).target).toEqual({
        binding: "one_shot_issue", issue_id: issue.id, project_id: "demo"
      });
    } finally {
      turn.runtime.dispose();
      activePiRuns.delete(turn.conversation.id);
    }
  });

  test("keeps multiple explicit Issues as project context instead of inventing a single Issue", async () => {
    const { database, open } = await piFixture();
    const first = createIssue(database, { project_id: "demo", title: "First target" });
    const second = createIssue(database, { project_id: "demo", title: "Second target" });
    await open("feishu-chat-multiple-targets");
    const turn = await preparePiConversationTurn({ database }, "feishu-chat-multiple-targets", {
      prompt: `查询 #${first.id} 和 #${second.id} 的状态`
    });
    try {
      const audit = listPiActionEvents(database, {
        conversationId: turn.conversation.id, eventType: "runtime_context_projected"
      }).at(-1)!;
      expect(audit.issue_id).toBe(0);
      expect(JSON.parse(audit.payload_json).target).toEqual({
        binding: "explicit_project", issue_id: 0, project_id: "demo"
      });
      const resolved = listPiActionEvents(database, {
        conversationId: turn.conversation.id, eventType: "supervisor_context_resolved"
      }).at(-1)!;
      expect(JSON.parse(resolved.payload_json).target.issue_ids).toEqual([first.id, second.id]);
    } finally {
      turn.runtime.dispose();
      activePiRuns.delete(turn.conversation.id);
    }
  });
});
