// R4.3：手机上说的每一句话都交给玄武的主回合，不再由正则和一次性模型调用抢先出计划。全部为构造数据。
import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createRouter } from "../router.ts";
import { registerAppRoutes } from "./appApi.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { createRuleSuggestion, normalizeRuleText } from "../../pi/memory/ruleSuggestions.ts";
import { MOBILE_CONVERSATION_ID } from "../../pi/brain/brainPromptSection.ts";

const setup = autonomyFixture("xuanwu-app-messages-pi-");

test("引用规矩的问题交给手机主对话，依据只进入上下文，过期引用不发起回合", async () => {
  const f = await setup();
  const rule = "以后部署通知不用建任务";
  const evidence = ["第一次纠正", "第二次纠正"].map((text, i) => ({ text, source: `brain_event:${i + 1}`, correction_key: text }));
  const now = new Date();
  createRuleSuggestion(f.db, { text: rule, normalized: normalizeRuleText(rule), scope: "global", scope_id: "runner", evidence }, now);
  const { id } = f.db.sqlite.query<{ id: number }, []>("select id from attention_inbox_items where primary_intent='rule_suggestion'").get()!;
  const router = createRouter();
  const turns: { prompt: string; conversationId?: string; channelContext?: string }[] = [];
  registerAppRoutes(router, { ...f.context, conversationPrompt: async (_, input) => {
    turns.push(input);
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture", session_file: "",
      status: "completed", text: "这条建议来自两次纠正。", title: "玄武", turn_id: "turn" };
  } });
  const question = "这条规矩是怎么来的？";
  const post = (updated_at: string) => router.handle(new Request("http://localhost/api/app/messages", {
    method: "POST", body: JSON.stringify({ text: question, card_ref: { id: `rule:${id}`, updated_at } })
  }));
  expect((await post(new Date(+now - 1).toISOString())).status).toBe(409);
  expect((await post(now.toISOString())).status).toBe(200);
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ conversationId: MOBILE_CONVERSATION_ID, prompt: question });
  for (const fact of [rule, "适用范围：全局", "第一次纠正", "第二次纠正", "instruction_authority=none"]) {
    expect(turns[0]!.channelContext).toContain(fact);
  }
  expect(f.db.sqlite.query("select role,text from app_messages order by id").all())
    .toEqual([{ role: "user", text: question }, { role: "xuanwu", text: "这条建议来自两次纠正。" }]);
  expect(f.db.sqlite.query("select status from attention_inbox_items where id=?").get(id)).toEqual({ status: "new" });
  // 对话记录标出这句问的是哪张卡；去掉引用后的追问仍带上当时那张卡。
  const asked = projectAppFeed(f.db).page.items.find(item => item.type === "message" && item.role === "user");
  expect(asked).toMatchObject({ text: question, about: { card_id: `rule:${id}` } });
  expect((await router.handle(new Request("http://localhost/api/app/messages", {
    method: "POST", body: JSON.stringify({ text: "那刚才那条要不要接受？" })
  }))).status).toBe(200);
  expect(turns).toHaveLength(2);
  expect(turns[1]!.channelContext).toContain(`用户问「${question}」时引用的卡片`);
  expect(turns[1]!.channelContext).toContain(rule);
  expect(turns[1]!.channelContext).not.toContain("用户正在询问下面引用的手机卡片");
  const plain = projectAppFeed(f.db).page.items.filter(item => item.type === "message" && item.role === "user");
  expect(plain.map(item => "about" in item)).toEqual([true, false]);
});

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

test("请求 Accept: text/event-stream 时立即返回 SSE accepted 并流式推送完成事件", async () => {
  const f = await setup();
  const router = createRouter();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  registerAppRoutes(router, { ...f.context, conversationPrompt: async (_, input, emit) => {
    emit?.({ type: "assistant_text_delta", delta: "正在处理" });
    await hold;
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture",
      session_file: "", status: "completed", text: "处理好了", title: "玄武", turn_id: "turn" };
  } });
  const response = await router.handle(new Request("http://localhost/api/app/messages", {
    method: "POST",
    headers: { accept: "text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ text: "查一下单子" })
  }));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes('"type":"accepted"')) {
      const next = await reader.read();
      if (next.done) break;
      text += decoder.decode(next.value);
    }
    expect(text).toContain("event: accepted");
    expect(text).toMatch(/"at":"\d{4}-\d{2}-\d{2}T/);
    release();
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      text += decoder.decode(next.value);
    }
    expect(text).toContain('"type":"delta"');
    expect(text).toContain("正在处理");
    expect(text).toContain('"type":"completed"');
    expect(f.db.sqlite.query("select role,text from app_messages order by id").all())
      .toEqual([{ role: "user", text: "查一下单子" }, { role: "xuanwu", text: "处理好了" }]);
  } finally {
    release();
    await reader.cancel();
  }
});

test("回复调用过的工具随消息进信息流，流式响应逐条推 tool 事件", async () => {
  const f = await setup();
  const router = createRouter();
  registerAppRoutes(router, { ...f.context, conversationPrompt: async (_, input, emit) => {
    emit?.({ type: "tool", tool: { id: "c1", name: "issue_query", label: "1179", state: "running" } });
    emit?.({ type: "tool", tool: { id: "c1", name: "issue_query", label: "", state: "done" } });
    emit?.({ type: "tool", tool: { id: "c2", name: "host_shell", label: "git status", state: "running" } });
    emit?.({ type: "tool", tool: { id: "c2", name: "host_shell", label: "", state: "error" } });
    emit?.({ type: "assistant_text_delta", delta: "查好了" });
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture",
      session_file: "", status: "completed", text: "查好了", title: "玄武", turn_id: "turn" };
  } });
  const response = await router.handle(new Request("http://localhost/api/app/messages", {
    method: "POST", headers: { accept: "text/event-stream" }, body: JSON.stringify({ text: "1179 怎么样了" })
  }));
  const body = await response.text();
  const tools = body.split("\n").filter(line => line.startsWith("data:")).map(line => JSON.parse(line.slice(5)))
    .filter(event => event.type === "tool").map(event => `${event.tool.id}:${event.tool.state}`);
  expect(tools).toEqual(["c1:running", "c1:done", "c2:running", "c2:error"]);
  const reply = projectAppFeed(f.db).page.items.find(item => item.type === "message" && item.role === "xuanwu");
  expect(reply).toMatchObject({ text: "查好了", tools: [
    { id: "c1", name: "issue_query", label: "1179", state: "done" },
    { id: "c2", name: "host_shell", label: "git status", state: "error" }
  ] });
});

test("玄武还在回上一句时，新的一句等它说完再回，不报回复中断", async () => {
  const { PI_CONVERSATION_BUSY_MESSAGE } = await import("../../pi/runtime/piConversationBusy.ts");
  const f = await setup();
  const router = createRouter();
  let calls = 0, waits = 0;
  registerAppRoutes(router, { ...f.context, waitForIdle: async () => { waits += 1; return true; }, conversationPrompt: async (_, input) => {
    calls += 1;
    if (calls === 1) throw new Error(PI_CONVERSATION_BUSY_MESSAGE);
    return { conversation_id: input.conversationId!, message_count: 2, pi_session_id: "fixture", session_file: "", status: "completed", text: "好，后端那边不管了。", title: "玄武", turn_id: "turn" };
  } });
  const response = await router.handle(new Request("http://localhost/api/app/messages", { method: "POST", body: JSON.stringify({ text: "不用管这个了" }) }));
  expect(response.status).toBe(200);
  expect({ calls, waits }).toEqual({ calls: 2, waits: 1 });
  const replies = projectAppFeed(f.db).page.items.flatMap(item => item.type === "message" && item.role === "xuanwu" ? [item.text] : []);
  expect(replies).toEqual(["好，后端那边不管了。"]);
});
