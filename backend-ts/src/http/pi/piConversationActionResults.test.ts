import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { getPiConversation, listPiActions } from "../../db/repositories/pi.ts";
import { MOBILE_CONVERSATION_ID } from "../../pi/brain/brainPromptSection.ts";
import { unreturnedActions } from "../../pi/actions/actionReturns.ts";
import { ACTION_RESULT_CUSTOM_TYPE, absorbActionResults, continueChatsWithActionResults } from "./piConversationActionResults.ts";
import { resolvePiActionDecision } from "./piActionDecision.ts";
import { createTestFixture } from "./piConversationMessagesApi.testFixture.ts";

// ADR-XW-0104：对话里要批准的动作，批准后自动回到同一段对话接着办。真的会话运行时 + 假模型。
const { piFixture } = createTestFixture();
const say = (text: string) => fauxAssistantMessage(text);

async function askForCommand(id: string) {
  const fixture = await piFixture();
  const target = join(dirname(fixture.database.path), "made-by-chat");
  const seen: string[] = [];
  const reply = (make: () => ReturnType<typeof say>) => (context: unknown) => { seen.push(JSON.stringify((context as { messages: unknown[] }).messages)); return make(); };
  await fixture.open(id);
  fixture.faux.setResponses([
    reply(() => fauxAssistantMessage([fauxToolCall("host_shell", { command: `mkdir ${target} && echo 建好`, reason: "建文件夹" })], { stopReason: "toolUse" })),
    reply(() => say("已提交，等你批准。"))
  ]);
  await fixture.ask(id, "帮我建个文件夹，再告诉我结果");
  const action = listPiActions(fixture.database, {}).find((item) => item.action_type === "host.shell_exec")!;
  expect(action).toMatchObject({ status: "pending", conversation_id: id });
  const context = { database: fixture.database } as Parameters<typeof continueChatsWithActionResults>[0];
  return { ...fixture, action, context, reply, seen, target };
}
const decide = (fixture: Awaited<ReturnType<typeof askForCommand>>, decision: "approve" | "reject") =>
  resolvePiActionDecision({ database: fixture.database }, { actionID: fixture.action.id, decision, actor: "user" });
const phone = (fixture: Awaited<ReturnType<typeof askForCommand>>) =>
  fixture.database.sqlite.query<{ id: string; role: string; text: string }, []>("select id, role, text from app_messages order by created_at, id").all();

test("an approved command continues the same phone chat by itself, once, and the reply reaches the phone", async () => {
  const fixture = await askForCommand(MOBILE_CONVERSATION_ID);
  await continueChatsWithActionResults(fixture.context);
  expect(fixture.seen).toHaveLength(2);
  await decide(fixture, "approve");
  expect(existsSync(fixture.target)).toBe(true);
  fixture.faux.setResponses([fixture.reply(() => say("文件夹建好了。"))]);
  await Promise.all([continueChatsWithActionResults(fixture.context), continueChatsWithActionResults(fixture.context)]);
  await continueChatsWithActionResults(fixture.context);
  expect(fixture.seen).toHaveLength(3);
  // 接着原来的对话，看得到执行结果；结果按不可信数据包着，也写明不是主人说的话。
  expect(fixture.seen[2]).toContain("帮我建个文件夹，再告诉我结果");
  expect(fixture.seen[2]).toContain("建好");
  expect(fixture.seen[2]).toContain("不是主人说的话");
  expect(fixture.seen[2]).toContain("UNTRUSTED_DATA");
  const replies = phone(fixture).filter((row) => row.text === "文件夹建好了。");
  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({ role: "xuanwu" });
  // 这句话本来就在会话里，下次说话前不能再当成「主动通知」补一遍。
  fixture.faux.setResponses([fixture.reply(() => say("不客气。"))]);
  await (await fixture.sendWhenIdle(MOBILE_CONVERSATION_ID, "谢谢")).text();
  expect(fixture.seen[3]!.split("文件夹建好了。").length - 1).toBe(1);
});

test("a rejected command does not start a turn; the next owner message carries it along", async () => {
  const fixture = await askForCommand("web-chat");
  await decide(fixture, "reject");
  await continueChatsWithActionResults(fixture.context);
  expect(fixture.seen).toHaveLength(2);
  expect(unreturnedActions(fixture.database)).toHaveLength(1);
  fixture.faux.setResponses([fixture.reply(() => say("好，那就不建了。"))]);
  await (await fixture.sendWhenIdle("web-chat", "换个办法吧")).text();
  expect(fixture.seen[2]).toContain("declined_by_owner");
  expect(fixture.seen[2]).toContain("换个办法吧");
  expect(unreturnedActions(fixture.database)).toEqual([]);
  expect(existsSync(fixture.target)).toBe(false);
});

test("when the model fails after the approval, the owner still hears that the action has a result", async () => {
  const fixture = await askForCommand(MOBILE_CONVERSATION_ID);
  await decide(fixture, "approve");
  for (let n = 0; n < 2; n++) await continueChatsWithActionResults(fixture.context, {
    prompt: async () => { throw new Error("provider down"); }, waitForIdle: async () => true
  });
  const notices = phone(fixture).filter((row) => row.id.includes("action_result:"));
  expect(notices).toHaveLength(1);
  expect(notices[0]!.text).toContain("建文件夹");
  fixture.faux.setResponses([fixture.reply(() => say("恢复后核实已建好。"))]);
  await continueChatsWithActionResults(fixture.context);
  expect(phone(fixture).filter(row => row.text === "恢复后核实已建好。")).toHaveLength(1);
});

test("when the model takes the job on but says nothing, the owner still sees the tool's own words", async () => {
  const fixture = await piFixture();
  await fixture.open("silent-model");
  fixture.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("matter_take_on", { title: "比较两家支付", instruction: "查费用和税务" })], { stopReason: "toolUse" }), say(""), say("")
  ]);
  const text = String((await fixture.ask("silent-model", "你在后台帮我比较两家支付，查好告诉我")).text);
  expect(text).toContain("我在后台做");
  expect((await fixture.transcriptWith("silent-model", text)).transcript.at(-1)).toMatchObject({ role: "assistant", text });
  expect((await (await fixture.sendWhenIdle("silent-model", "嗯")).text())).not.toContain("我在后台做，做好了告诉你");
});

test("四天前拒绝的动作仍可被补入，写入失败可以再试，写入后中断不重复投递", async () => {
  const fixture = await askForCommand("late-chat");
  await decide(fixture, "reject");
  const db = fixture.database;
  db.sqlite.run("update pi_actions set updated_at=? where id=?", [new Date(Date.now() - 4 * 86400000).toISOString(), fixture.action.id]);
  expect(unreturnedActions(db).map(one => one.id)).toEqual([fixture.action.id]);
  await expect(absorbActionResults(db, "late-chat", { sendCustomMessage: async () => { throw new Error("写入失败"); } })).rejects.toThrow("写入失败");
  expect(unreturnedActions(db).map(one => one.id)).toEqual([fixture.action.id]);
  fixture.faux.setResponses([fixture.reply(() => say("知道了")), fixture.reply(() => say("已核实"))]);
  await (await fixture.sendWhenIdle("late-chat", "换个办法")).text();
  expect(unreturnedActions(db)).toEqual([]);
  db.sqlite.run("delete from pi_action_returns where action_id=?", [fixture.action.id]);
  await (await fixture.sendWhenIdle("late-chat", "确认一下")).text();
  const file = getPiConversation(db, "late-chat")!.session_file;
  const results = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line))
    .filter(entry => entry.type === "custom_message" && entry.customType === ACTION_RESULT_CUSTOM_TYPE);
  expect(results).toHaveLength(1);
  expect(results[0].details.action_ids).toEqual([fixture.action.id]);
  expect(unreturnedActions(db)).toEqual([]);
});

test("等空闲超时或未能打开会话时不认领结果，恢复后只续办一次", async () => {
  const fixture = await askForCommand("retry-chat");
  await decide(fixture, "approve");
  let tried = 0;
  const prompt = async () => { tried++; throw new Error("open failed"); };
  await continueChatsWithActionResults(fixture.context, { waitForIdle: async () => false, prompt });
  expect(tried).toBe(0);
  await continueChatsWithActionResults(fixture.context, { waitForIdle: async () => true, prompt });
  expect(tried).toBe(1);
  expect(unreturnedActions(fixture.database)).toHaveLength(1);
  fixture.faux.setResponses([fixture.reply(() => say("建好了"))]);
  await continueChatsWithActionResults(fixture.context);
  expect(fixture.seen).toHaveLength(3);
  expect(unreturnedActions(fixture.database)).toEqual([]);
  fixture.database.sqlite.run("delete from pi_action_returns where action_id=?", [fixture.action.id]);
  await continueChatsWithActionResults(fixture.context);
  expect(fixture.seen).toHaveLength(3);
  expect(unreturnedActions(fixture.database)).toEqual([]);
});
