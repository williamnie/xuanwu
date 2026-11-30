import { expect, test, afterEach, describe } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeExecutorProvider, ClaudeSdkExecutorProvider } from "./provider.ts";
import { inspectClaudeCliAuth } from "./cliProvider.ts";
import type { Options as ClaudeSdkOptions } from "@anthropic-ai/claude-agent-sdk";
import { tempRoots, runtimeConfig, runInput, claudePolicy, scriptedProcessFactory, jsonl, rejectedError, hangingProcessFactory, stubbornProcessFactory, waitFor, openFixtureDatabase, insertProject, insertIssue } from "./providerTestFixtures.ts";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";
import { cancelIssueWithInterrupt } from "../../runner/interrupt.ts";
import { runIssueWithProvider } from "../../runner/providerRuntime.ts";
import { runProjectLoopOnce } from "../../runner/projectLoop.ts";

afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

describe("Claude Code provider", () => {
  test("SDK full unattended uses explicit bypass and ask modes install a host callback", async () => {
      for (const request of [
        { access: "unrestricted-host", approval: "unattended" },
        { access: "unrestricted-host", approval: "ask-every-side-effect" }
      ] as const) {
        let captured: ClaudeSdkOptions | undefined;
        const provider = new ClaudeSdkExecutorProvider(runtimeConfig({ mode: "sdk" }), {
          queryFactory: ({ options }) => {
            captured = options;
            return (async function* () {})();
          }
        });
        await provider.run({ ...runInput(), policy: claudePolicy(request) }).catch(() => undefined);
        if (request.approval === "unattended") {
          expect(captured).toMatchObject({ allowDangerouslySkipPermissions: true, permissionMode: "bypassPermissions" });
        } else {
          expect(captured?.permissionMode).toBe("default");
          expect(typeof captured?.canUseTool).toBe("function");
          expect(captured?.allowedTools).toEqual(["Read", "Grep", "Glob"]);
        }
      }
    });

  test("SDK local login keeps unattended native development inside the host tool gate", async () => {
      let captured: ClaudeSdkOptions | undefined;
      const provider = new ClaudeSdkExecutorProvider(runtimeConfig({ authMode: "local-cli", mode: "sdk" }), {
        authInspector: () => ({ auth_method: "oauth_token", checked: true, logged_in: true, provider: "firstParty" }),
        queryFactory: ({ options }) => {
          captured = options;
          return (async function* () {})();
        }
      });

      await provider.run({
        ...runInput(),
        policy: claudePolicy({ access: "provider-native-development", approval: "unattended" })
      }).catch(() => undefined);

      expect(provider.runtimeStatus()).toMatchObject({
        auth_mode: "local-cli",
        auth_source: "local_cli",
        mode: "sdk",
        ready: true
      });
      expect(captured).toMatchObject({
        allowedTools: ["Read", "Grep", "Glob"],
        permissionMode: "default",
        tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash"]
      });
      expect(captured?.allowDangerouslySkipPermissions).toBeUndefined();
      expect(typeof captured?.canUseTool).toBe("function");
    });

  test("keeps CLI fallback explicit and reports its real command readiness", () => {
      const injected = new ClaudeExecutorProvider(runtimeConfig({ mode: "cli-fallback" }), {
        processFactory: scriptedProcessFactory({}).factory
      });
      const missing = new ClaudeExecutorProvider(runtimeConfig({ command: "/definitely/missing/claude", mode: "cli-fallback" }));

      expect(injected.capabilities).toEqual(["issue_execution", "sessions", "resume_session", "interrupt"]);
      expect(injected.runtimeStatus()).toMatchObject({ mode: "cli-fallback", ready: true });
      expect(missing.runtimeStatus()).toMatchObject({ mode: "cli-fallback", ready: false });
    });

  test("only blocks local CLI execution when the auth probe explicitly reports logged out", () => {
      const inconclusive = new ClaudeExecutorProvider(runtimeConfig({ command: process.execPath, mode: "cli-fallback" }), {
        authInspector: () => ({ checked: false, logged_in: false })
      });
      const loggedOut = new ClaudeExecutorProvider(runtimeConfig({ command: process.execPath, mode: "cli-fallback" }), {
        authInspector: () => ({ checked: true, logged_in: false })
      });

      expect(inconclusive.runtimeStatus()).toMatchObject({
        auth_configured: false,
        auth_source: "local_cli",
        ready: true
      });
      expect(inconclusive.runtimeStatus().reason).toBeUndefined();
      expect(loggedOut.runtimeStatus()).toMatchObject({
        auth_configured: false,
        auth_source: "local_cli",
        ready: false,
        reason: "Claude CLI local login is unavailable; run `claude auth login` as the service user"
      });
    });

  test("treats a parsed logged-out response as authoritative even when the CLI exits non-zero", async () => {
      const root = await mkdtemp(join(tmpdir(), "xuanwu-claude-auth-probe-"));
      tempRoots.push(root);
      const loggedOutCommand = join(root, "claude-logged-out");
      const invalidCommand = join(root, "claude-invalid-status");
      await writeFile(
        loggedOutCommand,
        "#!/bin/sh\nprintf '%s\\n' '{\"loggedIn\":false,\"authMethod\":\"none\",\"apiProvider\":\"firstParty\"}'\nexit 1\n",
        { mode: 0o700 }
      );
      await writeFile(invalidCommand, "#!/bin/sh\nprintf '%s\\n' 'status unavailable'\nexit 1\n", { mode: 0o700 });

      expect(inspectClaudeCliAuth(runtimeConfig({ command: loggedOutCommand }))).toMatchObject({
        checked: true,
        logged_in: false,
        provider: "firstParty"
      });
      expect(inspectClaudeCliAuth(runtimeConfig({ command: invalidCommand }))).toEqual({
        checked: false,
        logged_in: false
      });
    });

  test("CLI fallback honors metadata-only and enforces history source budget", async () => {
      let messageReads = 0;
      const provider = new ClaudeExecutorProvider(runtimeConfig({ authMode: "local-cli", mode: "cli-fallback" }), {
        authInspector: () => ({ checked: true, logged_in: true }),
        processFactory: scriptedProcessFactory({ stdout: "" }).factory,
        sessionFunctions: {
          getSessionInfo: async () => ({ sessionId: "metadata", summary: "Large history", cwd: "/tmp/project", lastModified: 0, fileSize: 64 * 1024 * 1024 + 1 }),
          getSessionMessages: async () => { messageReads++; throw new Error("must not load history"); },
        },
      });
      expect(await provider.readSession("metadata", { includeTurns: false })).toMatchObject({
        id: "claude:metadata", name: "Large history", cwd: "/tmp/project", turns: [],
      });
      await expect(provider.readSession("metadata", { includeTurns: true })).rejects.toThrow("64 MiB source limit");
      expect(messageReads).toBe(0);
    });

  test("creates, discovers, reads, and resumes local Claude Code sessions", async () => {
      const cwd = await mkdtemp(join(tmpdir(), "xuanwu-bun-claude-session-cwd-"));
      tempRoots.push(cwd);
      const factory = scriptedProcessFactory({ stdout: jsonl([
        { type: "system", subtype: "init", session_id: "local-session" },
        { type: "result", session_id: "local-session", uuid: "local-turn", is_error: false }
      ]) });
      const sessionInfo = {
        sessionId: "local-session",
        summary: "Local history",
        firstPrompt: "first prompt",
        customTitle: "",
        lastModified: 2_000,
        gitBranch: "main",
        cwd
      };
      const provider = new ClaudeExecutorProvider(runtimeConfig({ authMode: "local-cli", mode: "cli-fallback" }), {
        authInspector: () => ({ checked: true, logged_in: true }),
        processFactory: factory.factory,
        sessionIdFactory: () => "local-session",
        sessionFunctions: {
          listSessions: async () => [sessionInfo],
          getSessionInfo: async () => sessionInfo,
          getSessionMessages: async () => [{
            type: "user",
            uuid: "user-1",
            parent_tool_use_id: null,
            session_id: "local-session",
            message: { role: "user", content: "hello" }
          }]
        }
      });

      expect(await provider.listSessions({ limit: 20 })).toMatchObject({
        data: [{ id: "claude:local-session", provider: "claude", provider_session_id: "local-session" }]
      });
      expect(await provider.readSession("local-session")).toMatchObject({
        id: "claude:local-session",
        cwd,
        turns: [{ items: [{ type: "userMessage", content: [{ type: "input_text", text: "hello" }] }] }]
      });
      expect(await provider.createSession({ cwd, prompt: "create" })).toMatchObject({
        provider: "claude",
        provider_session_id: "local-session"
      });
      expect(await provider.sendSessionMessage({ sessionId: "local-session", prompt: "continue" })).toMatchObject({
        provider_session_id: "local-session",
        turn_id: "local-turn"
      });
      expect(await provider.recover({
        ...runInput(),
        cwd,
        session: { provider: "claude", sessionId: "local-session", turnId: "local-turn" }
      })).toMatchObject({ session: { sessionId: "local-session", turnId: "local-turn" } });
      expect(factory.calls[0]?.command).not.toContain("--bare");
      expect(factory.calls[1]?.command).toContain("--resume");
      expect(factory.calls[1]?.command).toContain("local-session");
      expect(factory.calls[2]?.command).toContain("--resume");
    });
  test("reports explicit local CLI login and does not pass parent API credentials to Claude", async () => {
      const factory = scriptedProcessFactory({ stdout: jsonl([
        { type: "result", session_id: "local-session", uuid: "local-turn", is_error: false }
      ]) });
      const provider = new ClaudeExecutorProvider(runtimeConfig({
        authMode: "local-cli",
        env: { ANTHROPIC_API_KEY: "configured-api-key-must-not-win" },
        mode: "cli-fallback"
      }), {
        authInspector: () => ({ auth_method: "claude.ai", checked: true, logged_in: true, provider: "firstParty" }),
        processFactory: factory.factory,
        sessionIdFactory: () => "local-session"
      });
      expect(provider.runtimeStatus()).toMatchObject({
        auth_configured: true,
        auth_mode: "local-cli",
        auth_source: "local_cli",
        mode: "cli-fallback",
        ready: true
      });
      await provider.run(runInput());
      expect(factory.calls[0]?.env.ANTHROPIC_API_KEY).toBeUndefined();
    });

  test("spawns Claude stream-json CLI and persists provider runtime/events", async () => {
      const db = await openFixtureDatabase();
      const factory = scriptedProcessFactory({
        stdout: jsonl([
          { type: "system", subtype: "init", session_id: "sess-1" },
          { type: "assistant", message: { content: [{ type: "text", text: "hello from claude" }] } },
          { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "xuanwu issue update --id 183 --status done --json" } }] } },
          { type: "result", session_id: "sess-1", uuid: "turn-1", is_error: false, terminal_reason: "end_turn" }
        ])
      });
      const cwd = await mkdtemp(join(tmpdir(), "xuanwu-bun-claude-cwd-"));
      tempRoots.push(cwd);
      insertProject(db, "demo", cwd);
      const issueId = insertIssue(db, "demo");
      const issueRunId = createIssueRun(db, issueId).id;
      const provider = new ClaudeExecutorProvider(runtimeConfig({ model: "sonnet" }), {
        processFactory: factory.factory,
        sessionIdFactory: () => "sess-1"
      });

      const result = await runIssueWithProvider(provider, {
        database: db,
        issueId,
        issueRunId,
        projectId: "demo",
        cwd,
        prompt: "issue prompt",
        approvalPolicy: "never",
        sandbox: "workspace-write"
      });

      expect(factory.calls).toHaveLength(1);
      expect(factory.calls[0].cwd).toBe(cwd);
      expect(factory.calls[0].env.XUANWU_MANAGED_EXECUTION).toBe("1");
      expect(factory.calls[0].command).toEqual([
        "claude", "-p", "--verbose", "--output-format", "stream-json",
        "--permission-mode", "dontAsk", "--allowedTools", "Read,Grep,Glob,LS,Edit,MultiEdit,Write,Bash",
        "--session-id", "sess-1",
        "--model", "sonnet", "--max-turns", "50", `issue prompt\n\nXuanwu Run ID: issue-${issueId}-attempt-1`
      ]);
      expect(result).toEqual({ runId: `cli:claude:${issueId}`, session: { provider: "claude", sessionId: "sess-1", turnId: "turn-1" } });
      expect(getIssue(db, issueId)).toMatchObject({ status: "in_progress", codex_thread_id: "", codex_turn_id: "" });
      expect(listIssueRuns(db, issueId)).toMatchObject([{
        provider: "claude",
        provider_session_id: "sess-1",
        provider_turn_id: "turn-1",
        codex_thread_id: "",
        codex_turn_id: "",
        status: "succeeded",
        ended_at: expect.any(String),
        runtime_metadata_json: JSON.stringify({
          run_id: `cli:claude:${issueId}`,
          resolved_settings: {
            approval_policy: "never",
            model: "",
            reasoning_effort: "",
            sandbox: "workspace-write",
            service_tier: "",
            service_tier_source: "standard"
          }
        })
      }]);
      const payloads = listIssueEvents(db, issueId).map((event) => event.payload).join("\n");
      expect(payloads).toContain("hello from claude");
      expect(payloads).toContain("xuanwu issue update");
      expect(payloads).toContain("end_turn");
    });

  test("returns redacted error when Claude exits non-zero", async () => {
      const factory = scriptedProcessFactory({ exitCode: 7, stderr: "ANTHROPIC_API_KEY=fixture-secret\nboom\n" });
      const provider = new ClaudeExecutorProvider(runtimeConfig({ env: { ANTHROPIC_API_KEY: "fixture-secret" } }), { processFactory: factory.factory });

      const error = await rejectedError(provider.run(runInput()));

      expect(error.message).toContain("Claude Code run failed");
      expect(error.message).not.toContain("fixture-secret");
    });

  test("uses read-only allowed tools for read-only sandbox", async () => {
      const factory = scriptedProcessFactory({ stdout: jsonl([
        { type: "result", session_id: "sess-read", uuid: "turn-read", is_error: false }
      ]) });
      const provider = new ClaudeExecutorProvider(runtimeConfig(), {
        processFactory: factory.factory,
        sessionIdFactory: () => "sess-read"
      });

      await provider.run({ ...runInput(), sandbox: "read-only" });

      expect(factory.calls[0].command).toContain("Read,Grep,Glob,LS");
      expect(factory.calls[0].command.join(" ")).not.toContain("xuanwu issue update");
      expect(factory.calls[0].command.join(" ")).not.toContain("Bash(curl:*)");
    });

  test("times out and kills the Claude child process", async () => {
      const factory = hangingProcessFactory();
      const provider = new ClaudeExecutorProvider(runtimeConfig({ timeoutMs: 1 }), { processFactory: factory.factory });

      await expect(provider.run(runInput())).rejects.toThrow("timed out");

      expect(factory.killed).toBe(true);
    });

  test("escalates a host interrupt when the Claude child ignores SIGTERM", async () => {
      const factory = stubbornProcessFactory();
      const provider = new ClaudeExecutorProvider(runtimeConfig({ timeoutMs: 30_000 }), {
        processFactory: factory.factory,
        sessionIdFactory: () => "session-stubborn"
      });
      const running = provider.run(runInput());
      await waitFor(() => provider.runtimeStatus().active_sessions === 1);

      await provider.interrupt({
        reason: "issue_cancel",
        session: { provider: "claude", sessionId: "session-stubborn" }
      });

      await expect(running).rejects.toThrow("issue_cancel");
      expect(factory.signals).toEqual(["SIGTERM", "SIGKILL"]);
    });

  test("cancel interrupts the active Claude child process and closes the run", async () => {
      const db = await openFixtureDatabase();
      const factory = hangingProcessFactory();
      const provider = new ClaudeExecutorProvider(runtimeConfig({ timeoutMs: 30_000 }), {
        processFactory: factory.factory,
        sessionIdFactory: () => "session-cancel"
      });
      const cwd = await mkdtemp(join(tmpdir(), "xuanwu-bun-claude-cancel-cwd-"));
      tempRoots.push(cwd);
      insertProject(db, "demo", cwd);
      const issueId = insertIssue(db, "demo");
      const issueRunId = createIssueRun(db, issueId).id;
      const running = runIssueWithProvider(provider, {
        database: db,
        issueId,
        issueRunId,
        projectId: "demo",
        cwd,
        prompt: "issue prompt"
      });

      await waitFor(() => listIssueRuns(db, issueId)[0]?.provider_session_id === "session-cancel");
      const issue = await cancelIssueWithInterrupt(db, issueId, {
        interruptTimeoutMs: 50,
        providers: { claude: provider }
      });
      await expect(running).rejects.toThrow("issue_cancel");

      expect(factory.killed).toBe(true);
      expect(issue.status).toBe("cancelled");
      expect(getIssue(db, issueId)).toMatchObject({ status: "cancelled", codex_thread_id: "", codex_turn_id: "" });
      expect(listIssueRuns(db, issueId)).toMatchObject([{
        provider: "claude",
        provider_session_id: "session-cancel",
        provider_turn_id: "",
        codex_thread_id: "",
        codex_turn_id: "",
        status: "cancelled",
        exit_reason: "issue_cancel",
        error: ""
      }]);
      const eventTypes = listIssueEvents(db, issueId).map((event) => event.type);
      expect(eventTypes).toContain("issue.interrupt_requested");
      expect(eventTypes).toContain("issue.interrupted");
    });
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
});
