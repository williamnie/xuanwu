// R3.2 / R3.4 / R3.5：主回合带现状摘要、全局提示词和 5 个只读工具。全部为构造数据。
import { expect, test } from "bun:test";
import { preparePiConversationTurn } from "../../http/pi/piConversationApi.ts";
import { activePiRuns } from "../../http/pi/piConversationView.ts";
import { createTestFixture } from "../../http/pi/piConversationMessagesApi.testFixture.ts";
import { WORLD_DIGEST_PREFERENCE_KEY } from "./brainSettings.ts";
import { PI_BRAIN_READ_TOOL_NAMES, PI_BRAIN_WRITE_TOOL_NAMES } from "./brainToolNames.ts";
import { MOBILE_CONVERSATION_ID } from "./brainPromptSection.ts";

const { piFixture } = createTestFixture();

async function turn(body: Record<string, unknown>, setup?: (db: Awaited<ReturnType<typeof piFixture>>["database"]) => void, conversationID = "feishu-chat-brain") {
  const { database, open } = await piFixture();
  setup?.(database);
  await open(conversationID);
  const prepared = await preparePiConversationTurn({ database }, conversationID, body);
  try {
    return { prompt: prepared.runtime.session.systemPrompt, tools: prepared.runtime.session.getActiveToolNames() };
  } finally {
    prepared.runtime.dispose();
    activePiRuns.delete(prepared.conversation.id);
  }
}

test("普通对话：系统提示词里有现状摘要和全局说明，5 个只读工具可直接用", async () => {
  const { prompt, tools } = await turn({ prompt: "现在有什么要我处理的？" });
  expect(prompt).toContain("[玄武现状摘要");
  expect(prompt).toContain("你是用户的个人助理，掌握全局。");
  expect(tools).toEqual(expect.arrayContaining([...PI_BRAIN_READ_TOOL_NAMES]));
});

test("开关为 off 时不带摘要", async () => {
  const { prompt } = await turn({ prompt: "你好" }, (db) => db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, 'off', '2026-11-10T00:00:00Z')", [WORLD_DIGEST_PREFERENCE_KEY]));
  expect(prompt).not.toContain("[玄武现状摘要");
});

test("评审意图的会话不带摘要", async () => {
  const { prompt } = await turn({ prompt: "帮我 review 一下", intent: "review" });
  expect(prompt).not.toContain("[玄武现状摘要");
});

test("M2.6：派活、改卡片的规则在手机、网页、IM 对话里一致；两个工具都能用", async () => {
  const mobile = await turn({ prompt: "让 codex 修一下登录页" }, undefined, MOBILE_CONVERSATION_ID);
  expect(mobile.prompt).toContain("用 dispatch_start 直接建任务并开工");
  expect(mobile.prompt).toContain("你不能替用户给别人发消息");
  expect(mobile.tools).toEqual(expect.arrayContaining([...PI_BRAIN_WRITE_TOOL_NAMES]));
  const im = await turn({ prompt: "让 codex 修一下登录页" });
  expect(im.prompt).toContain("用 dispatch_start 直接建任务并开工");
  expect(im.prompt).toContain("不属于任何项目的个人事务");
  expect(im.tools).toEqual(expect.arrayContaining([...PI_BRAIN_WRITE_TOOL_NAMES]));
});
