import { expect, test, describe } from "bun:test";
import { getAgentSession } from "../db/repositories/agentSessions.ts";
import { getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import { listIssueEvents, recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { isProjectLoopActive, startProjectLoop, setProjectLoopMaxParallelProjects } from "./projectLoopManager.ts";
import { TURN_STARTED, DONE, FAKE, ScriptedProvider, openFixtureDatabase, addProject, addIssue, runOnce, promptFor, settle, insertOpenRun, STARTED, PROVIDER_FAILURE, INITIALIZE_TIMEOUT, listEventTypes, latestEventPayload } from "./projectLoopTestFixtures.ts";
import { FIXTURE_TIME, insertRow } from "../testing/harness.ts";

describe("Bun project loop claim execution", () => {
  test("claims a single todo issue by runner order and starts provider run", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    addProject(db, "demo", provider.id);
    const laterHigh = addIssue(db, "demo", "later high", { priority: 5, created_at: "2026-01-03T00:00:00Z" });
    const firstHigh = addIssue(db, "demo", "first high", { priority: 5, created_at: "2026-01-02T00:00:00Z" });
    const low = addIssue(db, "demo", "low", { priority: 1 });

    const result = await runOnce(db, provider);

    expect(result.claimed).toBe(true);
    if (!result.claimed) throw new Error("expected claim");
    expect(result.issue.id).toBe(firstHigh);
    expect(provider.inputs).toHaveLength(1);
    expect(provider.inputs[0]).toMatchObject({ issueId: firstHigh, projectId: "demo" });
    expect(provider.inputs[0]?.prompt).toContain("first high");
    expect(getIssue(db, firstHigh)).toMatchObject({ status: "in_progress", attempt_count: 1 });
    expect(getIssue(db, laterHigh)).toMatchObject({ status: "todo" });
    expect(getIssue(db, low)).toMatchObject({ status: "todo" });
    expect(listIssueRuns(db, firstHigh)).toMatchObject([{
      attempt: 1,
      status: "in_progress",
      provider: "fake-execution-only",
      provider_session_id: `fake-session-${firstHigh}`,
      provider_turn_id: `fake-turn-${firstHigh}`,
      runtime_metadata_json: `{"run_id":"fake-run-${firstHigh}","resolved_settings":{"approval_policy":"never","model":"","reasoning_effort":"","sandbox":"workspace-write","service_tier":"","service_tier_source":"standard"}}`,
      ended_at: ""
    }]);
    expect(getAgentSession(db, `fake-execution-only:fake-session-${firstHigh}`)).toMatchObject({
      provider: "fake-execution-only",
      provider_session_id: `fake-session-${firstHigh}`,
      issue_id: firstHigh,
      status: "running"
    });
  });

  test("sends the canonical issue prompt with the authoritative execution contract", async () => {
    const prompt = await promptFor({ description: "Add the focused runner prompt guidance.", title: "prompt contract" });

    for (const fragment of [
      "# prompt contract\n\nAdd the focused runner prompt guidance.",
      "## Xuanwu execution context (authoritative)",
      "already claimed Issue #1",
      "Do not create, deduplicate, enqueue, retry, cancel, delete, or change the status of this Issue",
      "states plainly whether the goal is done, failed (and why), or blocked on the owner",
      "Do not ask merely because the Issue is conversational or requires no repository changes"
    ]) expect(prompt).toContain(fragment);
    expect(prompt).not.toContain("RUNNER_OUTCOME");
  });

  test("injects the latest governed Supervisor retry resolution into the new attempt prompt", async () => {
    const prompt = await promptFor({
      description: "Implement the batch upload handler without unrelated changes.",
      title: "batch upload"
    }, (db, issueID) => recordIssueEvent(db, issueID, "issue.supervisor_retry", {
      decision_id: "decision-batch-contract",
      reason: "The user explicitly authorized a backward-compatible public API contract extension for batch upload."
    }));

    expect(prompt).toContain("## Governed retry context");
    expect(prompt).toContain("Decision: decision-batch-contract");
    expect(prompt).toContain("explicitly authorized a backward-compatible public API contract extension");
    expect(prompt.indexOf("## Governed retry context")).toBeGreaterThan(prompt.indexOf("Implement the batch upload handler"));
  });

  test("preserves issue-authored contract headings without adding runner contracts", async () => {
    const prompt = await promptFor({
      description: [
        "## Target outcome",
        "Keep the existing target text.",
        "## Required evidence",
        "Use the issue-specific verification.",
        "## Constraints / non-goals",
        "Stay inside this issue.",
        "## Stop policy / escalation",
        "Report blockers."
      ].join("\n"),
      title: "custom contract"
    });

    expect(prompt).toContain("## Target outcome");
    expect(prompt).not.toContain("## Goal Contract");
    expect(prompt).not.toContain("Deliver the requested end state");
    expect(prompt).not.toContain("## Runner lifecycle contract");
    expect(prompt).toContain("## Xuanwu execution context (authoritative)");
    expect(prompt).toContain("## Stop policy / escalation\nReport blockers.");
  });

  test("treats pre-dispatch triage wording as non-conflicting while preserving substantive gates", async () => {
    const prompt = await promptFor({
      description: ["## 前置门禁", "- 本 Issue 保持 triage，不要自动入队。", "- 必须等待用户提供真实账号认证方式。"].join("\n"),
      title: "Qoder final acceptance"
    });

    expect(prompt).toContain("本 Issue 保持 triage，不要自动入队");
    expect(prompt).toContain("already claimed Issue #1");
    expect(prompt).toContain("is not a reason to undo this active Run");
    expect(prompt).toContain("credentials, budget, external authorization, or user-supplied choices");
    expect(prompt).toContain("with the exact question and your recommendation");
  });

  test("idles safely when there are no todo issues", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    addProject(db, "demo", provider.id);
    addIssue(db, "demo", "triage", { status: "triage" });

    expect(await runOnce(db, provider)).toEqual({ claimed: false });
    expect(provider.inputs).toEqual([]);
  });

  test("does not claim another todo for the same project while an executor run is still open", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    addProject(db, "demo", provider.id);
    const running = addIssue(db, "demo", "running", { status: "in_progress" });
    const waiting = addIssue(db, "demo", "waiting");
    insertOpenRun(db, running);

    expect(await runOnce(db, provider)).toEqual({ claimed: false });
    expect(provider.inputs).toEqual([]);
    expect(getIssue(db, waiting)).toMatchObject({ status: "todo", attempt_count: 0 });
    expect(listIssueRuns(db, waiting)).toEqual([]);
  });

  test("claims a different project while an unrelated project run is open", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    addProject(db, "demo", provider.id);
    addProject(db, "other", provider.id);
    const running = addIssue(db, "demo", "running", { status: "in_progress" });
    const waiting = addIssue(db, "other", "waiting");
    insertOpenRun(db, running);

    expect(await runOnce(db, provider, "other")).toMatchObject({ claimed: true });
    expect(provider.inputs.map((input) => input.issueId)).toEqual([waiting]);
    expect(getIssue(db, waiting)).toMatchObject({ status: "in_progress", attempt_count: 1 });
  });

  test("auto-run loop starts one session and leaves remaining todos queued", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    addProject(db, "serial-demo", provider.id, { auto_run: 1 });
    const first = addIssue(db, "serial-demo", "first");
    const second = addIssue(db, "serial-demo", "second");

    startProjectLoop({ database: db, providers: { [provider.id]: provider } }, "serial-demo");
    await settle(() => provider.inputs.length === 1);
    await settle(() => !isProjectLoopActive("serial-demo"));

    expect(provider.inputs.map((input) => input.issueId)).toEqual([first]);
    expect(getIssue(db, first)).toMatchObject({ status: "in_progress", attempt_count: 1 });
    expect(getIssue(db, second)).toMatchObject({ status: "todo", attempt_count: 0 });
    expect(listIssueRuns(db, second)).toEqual([]);
  });

  test("an asynchronous terminal event keeps the project locked until PI decides", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider(FAKE, { events: [TURN_STARTED] });
    addProject(db, "deferred-demo", provider.id, { auto_run: 1 });
    const first = addIssue(db, "deferred-demo", "first");
    const second = addIssue(db, "deferred-demo", "second");

    startProjectLoop({ database: db, providers: { [provider.id]: provider } }, "deferred-demo");
    await settle(() => provider.inputs.length === 1);
    await settle(() => !isProjectLoopActive("deferred-demo"));

    provider.emit(first, DONE);
    await settle(() => listIssueRuns(db, first).at(-1)?.ended_at !== "");
    await Bun.sleep(20);

    expect(provider.inputs.map((input) => input.issueId)).toEqual([first]);
    expect(getIssue(db, first)).toMatchObject({ status: "in_progress" });
    expect(getIssue(db, second)).toMatchObject({ status: "todo" });
    expect(listIssueEvents(db, first, { types: ["issue.pi_acceptance_requested.v1"] })).toHaveLength(1);
  });
  test("auto-run can start different projects up to the global concurrency limit", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    setProjectLoopMaxParallelProjects(2);
    addProject(db, "project-a", provider.id, { auto_run: 1 });
    addProject(db, "project-b", provider.id, { auto_run: 1 });
    const first = addIssue(db, "project-a", "first");
    const second = addIssue(db, "project-b", "second");

    startProjectLoop({ database: db, providers: { [provider.id]: provider } }, "project-a");
    startProjectLoop({ database: db, providers: { [provider.id]: provider } }, "project-b");
    await settle(() => provider.inputs.length === 2);
    await settle(() => !isProjectLoopActive("project-a") && !isProjectLoopActive("project-b"));

    expect(provider.inputs.map((input) => input.issueId).sort((a, b) => a - b)).toEqual([first, second]);
    expect(getIssue(db, first)).toMatchObject({ status: "in_progress", attempt_count: 1 });
    expect(getIssue(db, second)).toMatchObject({ status: "in_progress", attempt_count: 1 });
  });

  test("isolates loop queues for separate databases that reuse a project id", async () => {
    const [firstDB, secondDB] = [await openFixtureDatabase(), await openFixtureDatabase()];
    const [firstProvider, secondProvider] = [new ScriptedProvider(), new ScriptedProvider()];
    addProject(firstDB, "demo", firstProvider.id, { auto_run: 1 });
    addProject(secondDB, "demo", secondProvider.id, { auto_run: 1 });
    addIssue(firstDB, "demo", "first database");
    addIssue(secondDB, "demo", "second database");

    startProjectLoop({ database: firstDB, providers: { [firstProvider.id]: firstProvider } }, "demo");
    startProjectLoop({ database: secondDB, providers: { [secondProvider.id]: secondProvider } }, "demo");
    await settle(() => firstProvider.inputs.length === 1 && secondProvider.inputs.length === 1);
    await settle(() => !isProjectLoopActive("demo", firstDB) && !isProjectLoopActive("demo", secondDB));

    expect(firstProvider.inputs[0]).toMatchObject({ projectId: "demo", prompt: expect.stringContaining("first database") });
    expect(secondProvider.inputs[0]).toMatchObject({ projectId: "demo", prompt: expect.stringContaining("second database") });
  });

  test("explicit project hold blocks auto-run and forced execution without creating a Run", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    addProject(db, "held", provider.id, { auto_run: 1 });
    const issueID = addIssue(db, "held", "held issue");
    insertRow(db, "project_holds", {
      project_id: "held", reason: "user_pause", message: "explicit fixture hold", hold_since: FIXTURE_TIME, updated_at: FIXTURE_TIME
    });

    startProjectLoop({ database: db, providers: { [provider.id]: provider } }, "held", { forceOnce: true });
    await settle(() => !isProjectLoopActive("held"));

    expect(provider.inputs).toEqual([]);
    expect(getIssue(db, issueID)).toMatchObject({ status: "todo", attempt_count: 0 });
    expect(listIssueRuns(db, issueID)).toEqual([]);
    expect(latestEventPayload(db, issueID, "issue.runner_scope_decision")).toMatchObject({
      authority: "project_holds", decision: "stop", reason: "project_hold", scope: "project:held"
    });
  });

  test("provider runtime blocker stays provider-scoped while another provider keeps running", async () => {
    const db = await openFixtureDatabase();
    const healthy = new ScriptedProvider();
    addProject(db, "missing-codex", "codex", { auto_run: 1 });
    addProject(db, "healthy", healthy.id, { auto_run: 1 });
    const blocked = addIssue(db, "missing-codex", "provider blocked");
    const runnable = addIssue(db, "healthy", "provider ready");
    const runtime = { database: db, providers: { [healthy.id]: healthy } };

    startProjectLoop(runtime, "missing-codex");
    startProjectLoop(runtime, "healthy");
    await settle(() => healthy.inputs.length === 1);
    await settle(() => !isProjectLoopActive("missing-codex") && !isProjectLoopActive("healthy"));

    expect(healthy.inputs.map((input) => input.issueId)).toEqual([runnable]);
    expect(getIssue(db, blocked)).toMatchObject({ status: "todo", attempt_count: 0 });
    expect(listIssueRuns(db, blocked)).toEqual([]);
    expect(latestEventPayload(db, blocked, "issue.runner_scope_decision")).toMatchObject({
      authority: "runner.providers", decision: "stop", provider: "codex", reason: "provider_runtime", scope: "provider:codex"
    });
  });

  test("a provider terminal failure holds only its project while another project can run", async () => {
    const db = await openFixtureDatabase();
    const outage = new ScriptedProvider("claude", { fail: INITIALIZE_TIMEOUT });
    const healthy = new ScriptedProvider();
    addProject(db, "outage", outage.id, { auto_run: 1 });
    addProject(db, "other-provider", healthy.id, { auto_run: 1 });
    const deferred = addIssue(db, "outage", "deferred");
    const runnable = addIssue(db, "other-provider", "other provider");
    const runtime = { database: db, providers: { [outage.id]: outage, [healthy.id]: healthy } };

    startProjectLoop(runtime, "outage");
    await settle(() => listEventTypes(db, deferred).includes("issue.pi_acceptance_requested.v1"));
    startProjectLoop(runtime, "other-provider");
    await settle(() => healthy.inputs.length === 1);

    expect(healthy.inputs.map((input) => input.issueId)).toEqual([runnable]);
    expect(getIssue(db, deferred)).toMatchObject({ status: "in_progress" });
  });

  for (const [name, script] of [
    ["provider startup failure stays in the same Issue for PI and blocks its sibling", { fail: PROVIDER_FAILURE }],
    ["executor failed waits for PI before the project can run a sibling", {
      events: [STARTED, { error: "executor reported a scoped failure", status: "failed", type: "error" }]
    }]
  ] as const) {
    test(name, async () => {
      const db = await openFixtureDatabase();
      const provider = new ScriptedProvider(FAKE, script);
      addProject(db, "demo", provider.id, { auto_run: 1 });
      const first = addIssue(db, "demo", "first");
      const second = addIssue(db, "demo", "second");

      await runOnce(db, provider);

      expect(provider.inputs.map((input) => input.issueId)).toEqual([first]);
      expect(getIssue(db, first)).toMatchObject({ status: "in_progress", attempt_count: 1 });
      expect(getIssue(db, second)).toMatchObject({ status: "todo", attempt_count: 0 });
      expect(listIssueRuns(db, second)).toHaveLength(0);
    });
  }

  test("auto-run records provider startup failure as terminal Run facts for PI", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider("claude", { fail: INITIALIZE_TIMEOUT });
    addProject(db, "infra-demo", provider.id, { auto_run: 1 });
    const first = addIssue(db, "infra-demo", "first");
    const second = addIssue(db, "infra-demo", "second");

    await runOnce(db, provider, "infra-demo");

    expect(provider.inputs.map((input) => input.issueId)).toEqual([first]);
    expect(getIssue(db, first)).toMatchObject({ status: "in_progress", auto_retry_reason: "", auto_retry_next_at: "", error: "" });
    expect(listIssueRuns(db, first).at(-1)).toMatchObject({
      provider: "claude",
      status: "failed",
      ended_at: expect.stringMatching(/Z$/),
      exit_reason: "provider_reported_failed",
      error: INITIALIZE_TIMEOUT
    });
    expect(getIssue(db, second)).toMatchObject({ status: "todo", attempt_count: 0 });
    expect(listIssueRuns(db, second)).toEqual([]);
    expect(listEventTypes(db, first)).not.toContain("issue.provider_deferred");
  });

  test("keeps auth and quota failures terminal even when wrapped in transport wording", async () => {
    for (const fail of ["transport error: 401 unauthorized", "network error: insufficient quota"]) {
      const db = await openFixtureDatabase();
      const provider = new ScriptedProvider(FAKE, { fail });
      addProject(db, "demo", provider.id);
      const issueId = addIssue(db, "demo", "terminal provider failure");

      await runOnce(db, provider);

      expect(getIssue(db, issueId)).toMatchObject({ status: "in_progress", error: "" });
      expect(listIssueRuns(db, issueId).at(-1)).toMatchObject({ status: "failed", exit_reason: "provider_reported_failed" });
      expect(listEventTypes(db, issueId)).not.toContain("issue.provider_deferred");
    }
  });

  test("forced loop starts one executor session even when project auto-run is off", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider();
    addProject(db, "manual-demo", provider.id);
    const issueId = addIssue(db, "manual-demo", "from IM");

    await runOnce(db, provider, "manual-demo");

    expect(provider.inputs.map((input) => input.issueId)).toEqual([issueId]);
    expect(getIssue(db, issueId)).toMatchObject({ status: "in_progress", attempt_count: 1 });
  });

  test("reconciles a completed provider session and closes the Run", async () => {
    const db = await openFixtureDatabase();
    const provider = new ScriptedProvider(FAKE, { events: [STARTED, DONE] });
    addProject(db, "demo", provider.id);
    const issueId = addIssue(db, "demo", "needs explicit status");

    await runOnce(db, provider);

    expect(getIssue(db, issueId)).toMatchObject({ status: "in_progress" });
    expect(listIssueRuns(db, issueId)).toMatchObject([{ status: "succeeded", ended_at: expect.stringMatching(/Z$/) }]);
    expect(listIssueEvents(db, issueId, { types: ["issue.pi_acceptance_requested.v1"] })).toHaveLength(1);
  });
});
