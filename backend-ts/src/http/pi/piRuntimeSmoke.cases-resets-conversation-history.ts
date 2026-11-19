import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { EventBus } from "../../events/bus.ts";
import { getPiConversation, listPiActionEvents } from "../../db/repositories/pi.ts";
import { createDefaultRouter } from "../server.ts";
import { apiClient, insertProject } from "../../testing/harness.ts";
import { configureFauxAgent } from "../../testing/fauxPi.ts";
import { finalPiConversationSseData } from "./piConversationSse.testSupport.ts";
import { activePiRuns } from "./piConversationView.ts";
import type { TestFixture } from "./piRuntimeSmoke.testFixture.ts";

export function registerResetsConversationHistoryCases(testScope: TestFixture) {
  const { openFixtureDatabase, SMOKE_PROVIDER, EXECUTABLE } = testScope;
  test("reset archives the old session file and the next turn starts from empty history", async () => {
    const database = await openFixtureDatabase();
    insertProject(database, "demo", EXECUTABLE);
    configureFauxAgent(database, SMOKE_PROVIDER);
    const api = apiClient(createDefaultRouter({ bus: new EventBus(), database }));
    expect((await api.post("/api/pi/conversations", { id: "conv-reset", project_id: "demo" })).status).toBe(201);
    const ask = async (prompt: string) => finalPiConversationSseData(await api.raw("/api/pi/conversations/conv-reset/messages", {
      body: JSON.stringify({ prompt }), headers: { "content-type": "application/json" }, method: "POST"
    }));
    await ask("first question");
    await ask("second question");
    const before = getPiConversation(database, "conv-reset");
    const transcriptBefore = (await api.get<{ transcript: unknown[] }>("/api/pi/conversations/conv-reset")).body;
    expect(transcriptBefore.transcript).toHaveLength(4);

    const reset = await api.post("/api/pi/conversations/conv-reset/reset", {});
    expect(reset.status).toBe(200);
    const body = reset.body as { reset: boolean; archived_file: string };
    expect(body.reset).toBe(true);
    expect(existsSync(body.archived_file)).toBe(true);
    expect(existsSync(before?.session_file ?? "")).toBe(false);

    await ask("after reset");
    const after = (await api.get<{
      id: string; project_id: string; transcript: Array<{ role: string; text: string }>;
    }>("/api/pi/conversations/conv-reset")).body;
    expect(after).toMatchObject({ id: "conv-reset", project_id: "demo" });
    expect(after.transcript.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(after.transcript[0]?.text).toBe("after reset");
    expect(listPiActionEvents(database, { conversationId: "conv-reset" })
      .some((event) => event.event_type === "conversation_session_reset")).toBe(true);
  });

  test("reset refuses a conversation with a turn in flight and 404s unknown ids", async () => {
    const database = await openFixtureDatabase();
    insertProject(database, "demo", EXECUTABLE);
    configureFauxAgent(database, SMOKE_PROVIDER);
    const api = apiClient(createDefaultRouter({ bus: new EventBus(), database }));
    expect((await api.post("/api/pi/conversations", { id: "conv-busy", project_id: "demo" })).status).toBe(201);
    activePiRuns.set("conv-busy", {} as never);
    try {
      expect((await api.post("/api/pi/conversations/conv-busy/reset", {})).status).toBe(409);
    } finally {
      activePiRuns.delete("conv-busy");
    }
    expect((await api.post("/api/pi/conversations/missing/reset", {})).status).toBe(404);
  });
}
