import { expect, test } from "bun:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/compat";
import { recordAgentSessionReport } from "../../app/externalAgentSessions.ts";
import { SESSION_CONTINUATION_VERSION } from "../../app/sessionContinuationTypes.ts";
import { NodeHub } from "../../nodes/hub.ts";
import { createDeviceToken } from "../app/deviceTokens.ts";
import { createDefaultRouter } from "../server.ts";
import { createTestFixture } from "./piConversationMessagesApi.testFixture.ts";

const { openFixtureDatabase, fauxPi, post, capabilityInvoke } = createTestFixture();

test("手机和网页的 Pi 对话都经同一续聊服务把反馈送回上报会话的节点", async () => {
  const database = await openFixtureDatabase();
  const faux = fauxPi(database);
  const nodeHub = new NodeHub();
  const router = createDefaultRouter({ database, nodeHub });
  const device = createDeviceToken(database, "test node", "agent_report", `session-hook:node_test:${crypto.randomUUID()}`);
  const at = new Date().toISOString();
  const id = crypto.randomUUID();
  const key = `codex:${id}`;
  recordAgentSessionReport(database, device.device.id, { agent: "codex", session_id: id, cwd: "/repo", at, event: "stop" });
  database.sqlite.run("insert into own_session_summaries(session_key,agent,headline,last_turn_at,updated_at) values(?,?,?,?,?)",
    [key, "codex", "待处理的反馈", at, at]);
  const received: string[] = [];
  nodeHub.attach("node_test", { close() {}, write(frame) {
    const { method, id: requestId, params } = JSON.parse(frame.slice(6));
    let result;
    if (method === "sessions.inspect") {
      result = { version: SESSION_CONTINUATION_VERSION, capability: { can_reply: true } };
    } else {
      expect(method).toBe("sessions.send");
      expect(params.input.session_id).toBe(id);
      received.push(params.input.text);
      result = { version: SESSION_CONTINUATION_VERSION, update: { message_id: params.input.message_id, status: "completed" } };
    }
    nodeHub.receive("node_test", [{ type: "res", id: requestId, ok: true, result }]);
    return true;
  } });
  for (const [path, text, bodyKey] of [
    ["/api/app/messages", "手机反馈", "text"],
    ["/api/pi/conversations/xuanwu-mobile/messages", "网页反馈", "prompt"]
  ] as const) {
    faux.setResponses([capabilityInvoke("session_steer_proposal", { session_key: key, prompt: text }), fauxAssistantMessage("收到回执")]);
    const response = await post(router, path, { [bodyKey]: text });
    expect(response.ok).toBe(true);
    await response.text();
    expect(received.at(-1)).toBe(text);
  }
  expect(received).toEqual(["手机反馈", "网页反馈"]);
  expect(database.sqlite.query("select status from external_agent_messages where session_key=?").all(key))
    .toEqual([{ status: "completed" }, { status: "completed" }]);
});
