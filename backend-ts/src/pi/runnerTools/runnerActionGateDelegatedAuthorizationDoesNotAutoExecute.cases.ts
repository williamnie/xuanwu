import { expect, test } from "bun:test";
import { getPiAction, listPiActionEvents } from "../../db/repositories/pi.ts";
import { createPiRunnerActions } from "./runnerActions.ts";

import { openFixture, insertAgentSession } from "./runnerActionGateTestFixtures.ts";

export function registerDelegatedAuthorizationDoesNotAutoExecute() {
test("delegated authorization does not auto-execute covered high-risk proposals", async () => {
    const fixture = await openFixture();
    try {
      insertAgentSession(fixture.db, { projectID: fixture.project.id, sessionKey: "codex:thread-1" });
      const result = createPiRunnerActions(fixture.db, {
        authorization: {
          authorizedActions: [{ action_type: "session.steer", project_id: fixture.project.id }],
          mode: "delegated",
          scope: { project_id: fixture.project.id }
        },
        project: fixture.project
      }).createSessionSteerProposal({
        prompt: "change running executor",
        session_key: "codex:thread-1"
      }) as { action_id: string; decision: string; status: string };
      const stored = getPiAction(fixture.db, result.action_id);

      expect(result).toMatchObject({ decision: "ask", status: "pending" });
      expect(stored).toMatchObject({
        action_type: "session.steer",
        gate_decision: "ask",
        risk_level: "high",
        status: "pending"
      });
      expect(listPiActionEvents(fixture.db, { actionId: result.action_id }).map((event) => event.event_type)).toEqual([
        "candidate",
        "gate_decision",
        "pending_approval"
      ]);
    } finally {
      await fixture.close();
    }
  });
}
