import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createRouter } from "../router.ts";
import { createRequestHandler } from "../server.ts";
import { registerAgentSessionRoutes } from "./agentSessionApi.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { SessionContinuations } from "../../app/sessionContinuations.ts";
import { recordAgentSessionReport } from "../../app/externalAgentSessions.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { EventBus } from "../../events/bus.ts";

const database = useTestDatabase("session-message-api-");
test("only paired app scope can submit, extra cwd/arguments rejected; detail returns capability and idempotent status", async () => {
  const db = await database(), router = createRouter(), bus = new EventBus();
  const hook = createDeviceToken(db, "hook", "agent_report", `session-hook:local:${crypto.randomUUID()}`);
  const phone = createDeviceToken(db, "phone");
  const id = crypto.randomUUID(), key = `codex:${id}`;
  recordAgentSessionReport(db, hook.device.id, { agent: "codex", session_id: id, cwd: "/tmp", event: "stop", at: new Date().toISOString(), text: "old" });
  let deliveries = 0;
  const service = new SessionContinuations({ database: db, bus, local: {
    inspect: async () => ({ can_reply: true, delivery: "resume" }),
    send: async (input, emit) => {
      deliveries++;
      emit({ message_id: input.message_id, status: "running" });
      emit({ message_id: input.message_id, status: "completed", text: "safe reply" });
      return { message_id: input.message_id, status: "completed" };
    }
  } });
  registerAgentSessionRoutes(router, db, bus, undefined, service);
  const handle = createRequestHandler(router, "admin", { database: db });
  const request = (token: string, body?: unknown) => handle(new Request(`http://test/api/app/agent-sessions/${encodeURIComponent(key)}${body ? "/messages" : ""}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined
  }));
  const body = { text: "only a reply", client_message_id: "phone-message-1" };
  expect((await request(hook.token, body)).status).toBe(403);
  expect((await request("admin", body)).status).toBe(403);
  expect((await request(phone.token, { ...body, cwd: "/etc" })).status).toBe(400);
  const response = await request(phone.token, body);
  expect(response.status).toBe(200);
  const message = await response.json() as { message_id: string };
  expect(checkAppContract("app.session_message.v1", message)).toEqual([]);
  const duplicate = await (await request(phone.token, body)).json() as { message_id: string };
  expect(duplicate.message_id).toBe(message.message_id);
  expect(deliveries).toBe(1);
  const detail = await (await request(phone.token)).json() as { messages: unknown[]; turns: unknown[] };
  expect(checkAppContract("app.agent_session.v1", detail)).toEqual([]);
  expect(detail.turns).toHaveLength(2);
  expect(detail.messages).toHaveLength(1);
});
