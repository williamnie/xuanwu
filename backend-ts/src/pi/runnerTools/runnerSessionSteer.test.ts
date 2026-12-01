import { describe, expect, test } from "bun:test";
import { EventBus } from "../../events/bus.ts";
import { createDeviceToken } from "../../http/app/deviceTokens.ts";
import { createPiRuntimeToolKit } from "../tools/piRuntimeTools.ts";
import { recordAgentSessionReport } from "../../app/externalAgentSessions.ts";
import { SessionContinuations } from "../../app/sessionContinuations.ts";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { runTool } from "./runnerActionToolsFixtureToolByName.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.ts";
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

const database = useTestDatabase("pi-chat-own-session-");

test("手机主对话能读取查到的桌面会话，并把同一轮的反馈只投递一次", async () => {
  const db = await database();
  const id = crypto.randomUUID();
  const key = `codex:${id}`;
  const at = new Date().toISOString();
  const hook = createDeviceToken(db, "local", "agent_report", `session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db, hook.device.id, { agent: "codex", session_id: id, cwd: "/tmp/demo", event: "stop", text: "等待反馈", at });
  db.sqlite.run("insert into own_session_summaries(session_key,agent,headline,summary,last_turn_at,updated_at) values(?,?,?,?,?,?)",
    [key, "codex", "套餐弹窗", "等待反馈", at, at]);
  const received: string[] = [];
  let held = false;
  const continuations = new SessionContinuations({ database: db, bus: new EventBus(), local: {
    inspect: async () => held
      ? { can_reply: false, held_by: "terminal", reason: "session open in terminal" }
      : { can_reply: true },
    send: async input => {
      received.push(input.text);
      return { message_id: input.message_id, status: "completed" };
    }
  } });
  insertProject(db, "movo-mobile");
  db.sqlite.run("update own_session_summaries set project_id=? where session_key=?", ["movo-mobile", key]);
  const context = {
    conversationID: "xuanwu-mobile", source: "runner_chat", continuations,
    sourceTurn: { id: crypto.randomUUID(), userPrompt: "对，在这个会话里继续" },
    authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS)
  };
  const tools = createPiRuntimeToolKit(db, undefined, context).customTools;
  const found = await runTool(tools, "know_lookup", { project: "movo-mobile", query: "套餐弹窗" });
  expect(found.details).toMatchObject({ own_sessions: [{ session_key: key }] });
  expect((await runTool(tools, "session_read_summary", { session_key: key })).details).toMatchObject({ session_key: key, summary: "等待反馈" });
  const lookup = await runTool(tools, "capability_search", { query: "继续用户自己开的 Codex 会话", limit: 1 });
  const [tool] = (lookup.details as { matches: { tool_id: string; schema_hash: string }[] }).matches;
  expect(tool!.tool_id).toBe("runner-builtin:session_steer_proposal");
  const args = { tool_id: tool!.tool_id, schema_hash: tool!.schema_hash, arguments: { session_key: key, prompt: "调整按钮间距" } };
  const first = await runTool(tools, "capability_invoke", args);
  expect(first.details).toMatchObject({ status: "sending", session_key: key });
  const again = await runTool(tools, "capability_invoke", args);
  expect(again.details).toMatchObject({ message_id: (first.details as { message_id: string }).message_id });
  expect(received).toEqual(["调整按钮间距"]);
  expect(continuations.messages(key)).toHaveLength(1);
  const forbidden = createPiRunnerActions(db, { ...context, authorization: { ...context.authorization, forbiddenActions: ["session.continue_own"] } });
  expect(await forbidden.createSessionSteerProposal({ session_key: key, prompt: "不能发送" })).toMatchObject({ status: "denied" });
  insertProject(db, "other");
  const other = getProject(db, "other")!;
  const outsideProject = createPiRunnerActions(db, { ...context, project: other, authorization: conversationAuthorization(false, other, PI_RUNNER_CHAT_ACTIONS) });
  expect(await outsideProject.createSessionSteerProposal(args.arguments)).toMatchObject({ status: "denied" });
  held = true;
  const nextTurn = createPiRuntimeToolKit(db, undefined, { ...context, sourceTurn: { ...context.sourceTurn, id: crypto.randomUUID() } }).customTools;
  await expect(runTool(nextTurn, "capability_invoke", args)).rejects.toThrow("session open in terminal");
  expect(continuations.messages(key).at(-1)).toMatchObject({ status: "failed", reason: "session open in terminal" });
  const background = createPiRunnerActions(db, { ...context, source: "pi_manager_cycle" });
  expect(() => background.createSessionSteerProposal(args.arguments)).toThrow();
  db.sqlite.run("update own_session_summaries set excluded=1 where session_key=?", [key]);
  expect(() => createPiRunnerActions(db, context).readSessionSummary({ session_key: key })).toThrow();
  expect(() => createPiRunnerActions(db, context).createSessionSteerProposal(args.arguments)).toThrow();
  expect(received).toHaveLength(1);
});
