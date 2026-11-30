import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";
import { cancelIssueWithInterrupt } from "../../runner/interrupt.ts";
import { runProjectLoopOnce } from "../../runner/projectLoop.ts";
import { ClaudeExecutorProvider } from "./provider.ts";

import { tempRoots, runtimeConfig, hangingProcessFactory, waitFor, openFixtureDatabase, insertProject, insertIssue } from "./providerTestFixtures.ts";

export function registerCancelledClaudeRunDoesNotFail() {
test("cancelled Claude run does not fail or pollute the next project loop claim", async () => {
    const db = await openFixtureDatabase();
    const factory = hangingProcessFactory();
    const provider = new ClaudeExecutorProvider(runtimeConfig({ timeoutMs: 30_000 }), {
      processFactory: factory.factory,
      sessionIdFactory: () => "session-next-cancel"
    });
    const cwd = await mkdtemp(join(tmpdir(), "xuanwu-bun-claude-next-cwd-"));
    tempRoots.push(cwd);
    insertProject(db, "demo", cwd);
    const issueId = insertIssue(db, "demo", "todo");
    const running = runProjectLoopOnce({ database: db, projectId: "demo", providers: { claude: provider } });

    await waitFor(() => listIssueRuns(db, issueId)[0]?.provider_session_id === "session-next-cancel");
    await cancelIssueWithInterrupt(db, issueId, {
      interruptTimeoutMs: 50,
      providers: { claude: provider }
    });
    await running;

    expect(getIssue(db, issueId)).toMatchObject({ status: "cancelled", error: "" });
    expect(listIssueRuns(db, issueId)[0]).toMatchObject({
      status: "cancelled",
      exit_reason: "issue_cancel",
      error: ""
    });
  });
}
