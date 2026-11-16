import { expect, test } from "bun:test";
import { createRouter } from "../router.ts";
import { registerPiMemoryPageRoutes } from "./piMemoryPageApi.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createTestFixture } from "./piConversationMessagesApi.testFixture.ts";
import { preparePiConversationTurn } from "./piConversationApi.preparePiConversationTurn.ts";
import { activePiRuns } from "./piConversationView.ts";
const openDatabase = useTestDatabase();
const { piFixture } = createTestFixture();

test("memory digest endpoint supplies a generated card", async () => {
  const database = await openDatabase();
  const router = createRouter();
  registerPiMemoryPageRoutes(router, { database });
  const response = await router.handle(new Request("http://localhost/api/pi/memory/digest-card"));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ generated_by: "rule", revision: 1 });
});

test("normal conversation entry carries the digest in its runtime prompt", async () => {
  const { database, open } = await piFixture();
  await open("digest-chat");
  const turn = await preparePiConversationTurn({ database }, "digest-chat", { prompt: "你好" });
  try {
    expect(turn.runtime.session.systemPrompt).toContain("玄武的小抄（每回合都带）");
    expect(turn.runtime.session.systemPrompt).toContain("你定的规矩");
  } finally {
    turn.runtime.dispose();
    activePiRuns.delete(turn.conversation.id);
  }
});
