import { expect, test } from "bun:test";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { listIssueRuns } from "../db/repositories/issues.ts";
import { buildIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { parseIssueEventProviderError } from "../pi/supervisor/providerErrorParser.ts";
import { applyPiAcceptanceDecision } from "./piAcceptanceApplication.ts";
import { acceptanceProviderWait, deferLimitedAcceptance } from "./piAcceptanceProviderWait.ts";
import { completedIssue, decision, fixture, ContinuingProvider } from "./piAcceptanceApplicationTestFixtures.ts";

const message = "You've hit your 5-hour limit · resets 11:50pm (America/Los_Angeles)";
test("Claude 429 envelope and zoned reset time survive stored event parsing", () => {
  expect(parseIssueEventProviderError({ type: "error", raw_payload: JSON.stringify({
    api_error_status: 429, api_error: "usage_limit_reached", result: message
  }) }, { now: new Date("2026-11-01T04:17:00Z") })).toMatchObject({
    category: "rate_limit", status_code: 429, retry_after_at: "2026-11-01T06:50:00.000Z"
  });
});
test("unknown zone does not mistake five-hour window for retry duration", () => {
  const result = parseIssueEventProviderError({ type: "error", error: message.replace("America/Los_Angeles", "invalid") });
  expect(result.category).toBe("rate_limit");
  expect(result.retry_after_at).toBeUndefined();
});
for (const action of ["continue_same_session", "retry"] as const) {
  test(`${action} cannot create a Run before reset and may proceed after reset`, async () => {
    const db = await fixture();
    const issue = completedIssue(db, "Limited", "session", "turn", "claude");
    const run = listIssueRuns(db, issue.id).at(-1)!;
    recordIssueEvent(db, issue.id, "issue.pi_acceptance_requested.v1", {
      issue_run_id: run.id, provider_outcome: "failed", provider_reason: message
    });
    const card = await buildIssueCompletionCard(db, issue.id);
    expect(card.provider_outcome).toEqual({ outcome: "failed", reason: message });
    const provider = new ContinuingProvider("claude");
    const runtime = { database: db, providers: { claude: provider } };
    // 绝对时间用于应用层测试，避免机器时间影响。
    db.sqlite.run("update issue_events set created_at='2099-11-01T04:17:00Z' where issue_id=? and type='issue.pi_acceptance_requested.v1'", [issue.id]);
    const updated = await applyPiAcceptanceDecision(runtime, card, decision(action, "额度恢复后继续"));
    expect(updated.status).toBe("in_progress");
    expect(provider.inputs).toHaveLength(0);
    expect(listIssueRuns(db, issue.id)).toHaveLength(1);
    const retryAt = acceptanceProviderWait(db, issue.id)!;
    expect(retryAt).toBeTruthy();
    expect(deferLimitedAcceptance(runtime, card, decision(action, "继续"), new Date(Date.parse(retryAt) + 1))).toBeNull();
  });
}
test("limit without reset pauses instead of spending another Run", async () => {
  const db = await fixture();
  const issue = completedIssue(db, "Unknown reset", "session", "turn", "claude");
  recordIssueEvent(db, issue.id, "issue.pi_acceptance_requested.v1", {
    issue_run_id: listIssueRuns(db, issue.id).at(-1)!.id, provider_outcome: "failed",
    provider_reason: "You've hit your 5-hour limit"
  });
  const card = await buildIssueCompletionCard(db, issue.id);
  const updated = await applyPiAcceptanceDecision({ database: db }, card, decision("continue_same_session", "继续"));
  expect(updated.status).toBe("needs_user");
  expect(listIssueRuns(db, issue.id)).toHaveLength(1);
});

test("coordinator waits without PI calls, wakes after reset, and respects terminal ownership", async () => {
  const { fixture: coordinatorFixture, completedIssue: coordinatorIssue, acceptance } = await import("./piAcceptanceCoordinatorTestFixtures.ts");
  const { runPiAcceptanceCoordinatorOnce, requestPiAcceptanceCycle } = await import("./piAcceptanceCoordinator.ts");
  const db = await coordinatorFixture();
  const issue = coordinatorIssue(db, "Waiting");
  recordIssueEvent(db, issue.id, "issue.pi_acceptance_provider_wait.v1", {
    run_id: listIssueRuns(db, issue.id).at(-1)!.id, retry_at: "2099-11-01T06:50:00Z"
  });
  let calls = 0;
  const input = { database: db, decideIssueAcceptance: async () => { calls++; return acceptance("needs_user", "decision"); } };
  expect((await runPiAcceptanceCoordinatorOnce({ ...input, now: new Date("2099-11-01T06:49:00Z") })).started).toBe(0);
  requestPiAcceptanceCycle({ ...input, issueID: issue.id, now: new Date("2099-11-01T06:49:00Z") });
  expect(calls).toBe(0);
  expect((await runPiAcceptanceCoordinatorOnce({ ...input, now: new Date("2099-11-01T06:51:00Z") })).started).toBe(1);
  expect(calls).toBe(1);
  await runPiAcceptanceCoordinatorOnce({ ...input, now: new Date("2099-11-01T06:52:00Z") });
  expect(calls).toBe(1);
  expect(listIssueRuns(db, issue.id)).toHaveLength(1);
});

test("successful terminal prose mentioning a limit cannot block continuation", async () => {
  const db = await fixture();
  const issue = completedIssue(db, "Success", "session", "turn");
  recordIssueEvent(db, issue.id, "issue.pi_acceptance_requested.v1", {
    issue_run_id: listIssueRuns(db, issue.id).at(-1)!.id, provider_outcome: "completed", provider_reason: message
  });
  const card = await buildIssueCompletionCard(db, issue.id);
  expect(deferLimitedAcceptance({ database: db }, card, decision("continue_same_session", "继续"))).toBeNull();
});
