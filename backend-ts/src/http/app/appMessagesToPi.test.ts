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

test("生成期间已可读取提问和部分回复，最终文本覆盖同一条消息", async () => {
  const f = await setup();
  const router = createRouter();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  registerAppRoutes(router, { ...f.context, conversationPrompt: async (_, input, emit) => {
    emit?.({ type: "assistant_text_delta", delta: "正在查看" });
    await hold;
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture",
      session_file: "", status: "completed", text: "看好了", title: "玄武", turn_id: "turn" };
  } });
  const abort = new AbortController();
  const stream = await router.handle(new Request("http://localhost/api/app/events", { signal: abort.signal }));
  const reader = stream.body!.getReader();
  const frame = async () => new TextDecoder().decode((await reader.read()).value);
  try {
    await frame(); // 连接
    await frame(); // 初始状态
    const response = router.handle(new Request("http://localhost/api/app/messages", {
      method: "POST", body: JSON.stringify({ text: "你好" })
    }));
    let frames = "";
    while (!frames.includes("正在查看") || !frames.includes("你好")) frames += await frame();
    expect(frames).toContain("feed.upsert");
    release();
    expect((await response).status).toBe(200);
    while (!frames.includes("看好了")) frames += await frame();
    expect(f.db.sqlite.query("select role,text from app_messages order by id").all())
      .toEqual([{ role: "user", text: "你好" }, { role: "xuanwu", text: "看好了" }]);
  } finally {
    release();
    abort.abort();
    await reader.cancel();
  }
});
