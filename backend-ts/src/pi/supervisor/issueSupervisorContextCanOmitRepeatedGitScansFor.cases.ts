import { expect, test } from "bun:test";
import { buildIssueSupervisorRecoveryContext } from "./issueSupervisorContext.ts";

import { NOW, fixtureDb, insertProject, insertIssue, insertEvent } from "./issueSupervisorContextTestFixtures.ts";

export function registerCanOmitRepeatedGitScansFor() {
test("can omit repeated Git scans for the scheduler while retaining progress markers", async () => {
    const db = await fixtureDb();
    insertProject(db, "runner", "/path/that/must/not/be-scanned");
    insertIssue(db, {
      id: 418,
      projectID: "runner",
      title: "Scheduler scan",
      status: "in_progress",
      updatedAt: "2026-06-10T07:59:00Z"
    });
    insertEvent(db, {
      issueID: 418,
      type: "issue.log",
      payload: { command: "bun test focused.test.ts", type: "tool" },
      createdAt: "2026-06-10T07:59:30Z"
    });

    const context = buildIssueSupervisorRecoveryContext(db, 418, {
      includeWorkspaceGit: false,
      now: NOW
    });

    expect(context.workspace_snapshot).toMatchObject({
      git_diff_hash: "",
      git_status_summary: "omitted_for_scheduler_scan",
      last_commands: ["bun test focused.test.ts"]
    });
  });
}
