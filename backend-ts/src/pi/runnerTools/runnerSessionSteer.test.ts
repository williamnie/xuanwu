import { describe, expect, test } from "bun:test";
import { getPiAction } from "../../db/repositories/pi.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.piRuntimeModelMetadata.ts";
import type { ExecutorProvider } from "../../providers/types.ts";
import { createPiRunnerActions } from "./runnerActions.ts";
import { insertAgentSession, insertIssue, openFixture } from "./runnerActionGateTestFixtures.ts";

function steerProvider(calls: unknown[]) {
  return { sendSessionMessage: async (input: unknown) => { calls.push(input); return { turn_id: "turn-2" }; } } as unknown as ExecutorProvider;
}

function linkSessionToIssue(fixture: Awaited<ReturnType<typeof openFixture>>, sessionKey: string, issueID: number) {
  fixture.db.sqlite.run("update agent_sessions set issue_id=? where session_key=?", [issueID, sessionKey]);
}

describe("session steer from the user's own chat", () => {
  test("unbound runner chat steers the named running session directly", async () => {
    const fixture = await openFixture();
    try {
      const issueID = insertIssue(fixture.db, { projectID: fixture.project.id, status: "in_progress", title: "Running" });
      insertAgentSession(fixture.db, { projectID: fixture.project.id, sessionKey: "codex:thread-1" });
      linkSessionToIssue(fixture, "codex:thread-1", issueID);
      const calls: unknown[] = [];
      const result = await createPiRunnerActions(fixture.db, {
        authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS),
        providers: { codex: steerProvider(calls) },
        source: "runner_chat"
      }).createSessionSteerProposal({ prompt: "顺带修 #1165 的 noindex", session_key: "codex:thread-1" }) as { action_id: string; decision: string };

      expect(result.decision).toBe("execute");
      expect(getPiAction(fixture.db, result.action_id)?.status).toBe("completed");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ mode: "steer", sessionId: "thread-1" });
    } finally {
      await fixture.close();
    }
  });

  test("non-chat sources still only get a pending high-risk proposal", async () => {
    const fixture = await openFixture();
    try {
      insertAgentSession(fixture.db, { projectID: fixture.project.id, sessionKey: "codex:thread-1" });
      const calls: unknown[] = [];
      const result = createPiRunnerActions(fixture.db, {
        authorization: { authorizedActions: [{ action_type: "session.steer" }], mode: "delegated", scope: { project_id: fixture.project.id } },
        providers: { codex: steerProvider(calls) },
        source: "pi_manager_cycle"
      }).createSessionSteerProposal({ prompt: "adjust", session_key: "codex:thread-1" }) as { decision: string; status: string };

      expect(result).toMatchObject({ decision: "ask", status: "pending" });
      expect(calls).toHaveLength(0);
    } finally {
      await fixture.close();
    }
  });
});
