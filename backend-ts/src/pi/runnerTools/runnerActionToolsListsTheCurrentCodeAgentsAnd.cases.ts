import { expect, test } from "bun:test";
import { createPiRunnerActions } from "./runnerActions.ts";

import { insertAgentProfile, openFixture } from "./runnerActionToolsFixtureHUMAN_REVIEW.ts";

export function registerListsTheCurrentCodeAgentsAnd() {
test("lists the current Code Agents and durable Agent Profiles through one read-only tool", async () => {
    const fixture = await openFixture();
    insertAgentProfile(fixture.db, {
      id: "codex-general",
      name: "Codex General",
      skillIntents: "[\"xuanwu\"]"
    });
    const actions = createPiRunnerActions(fixture.db, {
      codeAgentCatalog: [{
        capabilities: { issueExecution: true },
        enabled: true,
        id: "codex",
        label: "Codex",
        legacy_capabilities: [],
        native_actions: [],
        session_actions: ["create", "resume"],
        settings: { settings: [] },
        state: "ready",
        submittable: true,
        supportLevel: "tested"
      }],
      project: fixture.project
    });

    const response = actions.listAgentCatalog({}) as {
      agent_profiles?: Array<Record<string, unknown>>;
      available_code_agent_ids?: string[];
      code_agents?: Array<Record<string, unknown>>;
      status: string;
    };

    expect(response).toMatchObject({
      agent_profiles: expect.arrayContaining([expect.objectContaining({
          id: "codex-general",
          provider: "codex",
          provider_available: true,
          skill_intents: ["xuanwu"]
        })]),
      available_code_agent_ids: ["codex"],
      code_agents: [expect.objectContaining({ id: "codex", state: "ready", submittable: true })],
      status: "completed"
    });
  });
}
