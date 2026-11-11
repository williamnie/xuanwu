// R4.3：手机上说的每一句话都交给玄武的主回合，不再由正则和一次性模型调用抢先出计划。全部为构造数据。
import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createRouter } from "../router.ts";
import { registerAppRoutes } from "./appApi.ts";

const setup = autonomyFixture("xuanwu-app-messages-pi-");

test("含 codex 和动词的派活消息也先到玄武，不直接出计划", async () => {
  const f = await setup();
  const router = createRouter();
  const prompts: string[] = [];
  registerAppRoutes(router, { ...f.context, conversationPrompt: async (_, input) => {
    prompts.push(input.prompt);
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture", session_file: "", status: "completed", text: "好，我先看看是哪个项目。", title: "玄武", turn_id: "turn" };
  } });
  for (const text of ["让 codex 把登录页白屏修一下", "帮我看看明天有没有空"]) {
    const response = await router.handle(new Request("http://localhost/api/app/messages", { method: "POST", body: JSON.stringify({ text }) }));
    expect(response.status).toBe(200);
  }
  expect(prompts).toEqual(["让 codex 把登录页白屏修一下", "帮我看看明天有没有空"]);
  expect(f.db.sqlite.query("select * from app_plans").all()).toEqual([]);
});
