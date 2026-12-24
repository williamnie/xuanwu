/** 主人在手机对话里叫停：真实的 Pi 回合，模型的输出由脚本给定。看的是「先停下、再回话」这个先后（ADR-XW-0104 §8）。 */
import { afterEach, describe, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall, type Context } from "@earendil-works/pi-ai/compat";
import { readFileSync } from "node:fs";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiConversation } from "../../db/repositories/pi.ts";
import { EventBus, type AppEvent } from "../../events/bus.ts";
import { MOBILE_CONVERSATION_ID } from "../../pi/brain/brainPromptSection.ts";
import { getMatter, ownerStopped } from "../../pi/matters/matterStore.ts";
import { activeMatterTurns } from "../../pi/matters/matterTurns.ts";
import { runMatterSessions } from "../../pi/matters/matterSession.ts";
import { useFauxPi } from "../../testing/fauxPi.ts";
import { apiClient } from "../../testing/harness.ts";
import { asked, useMatterChat } from "../../testing/matterChat.ts";
import { createDefaultRouter } from "../server.ts";
import { steerOwnerMessage } from "./piConversationOwnerStop.ts";
import { activePiRuns } from "./piConversationView.ts";

const open = useMatterChat("owner-stop-chat-");
const fauxPi = useFauxPi("owner-stop-faux");
afterEach(() => { activePiRuns.clear(); });

const SAID = "你不用再查这个了";
const STOP = JSON.stringify({ quote: "不用再查这个了", scope: "whole", work: "w1" });
const said = (context: Context) => JSON.stringify(context.messages);
const replies = (db: RunnerDatabase) => db.sqlite.query<{ text: string }, []>("select text from app_messages where role = 'xuanwu' order by rowid").all().map((row) => row.text);

/** 后台回合正跑着的时候，主人说了一句话。 */
async function whileWorking(db: RunnerDatabase, during: (id: number) => Promise<void>) {
  const id = asked(db);
  await runMatterSessions(db, { decide: async (_db, _prompt, current) => {
    await during(id);
    if (!current.signal!.aborted) throw new Error("still working");
  } });
  return id;
}
const send = (db: RunnerDatabase, path: string, body: object, bus?: EventBus) => apiClient(createDefaultRouter({ database: db, ...(bus ? { bus } : {}) }))
  .raw(path, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify(body) });
const post = (db: RunnerDatabase, text: string) => apiClient(createDefaultRouter({ database: db })).raw("/api/app/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });

test("the work is stopped before a single word of the reply, and the brain is told so", async () => {
  const db = await open();
  const faux = fauxPi(db);
  let stoppedBeforeReply = false, told = "";
  const id = await whileWorking(db, async (matter) => {
    faux.setResponses([
      fauxAssistantMessage(STOP),
      (context: Context) => {
        stoppedBeforeReply = ownerStopped(db, matter) && activeMatterTurns(db).get(matter)!.signal.aborted;
        told = said(context);
        return fauxAssistantMessage("好，灰度开关这件停了。");
      }
    ]);
    expect((await post(db, SAID)).status).toBe(200);
  });
  expect(stoppedBeforeReply).toBe(true);
  expect(told).toContain("已经停掉了");
  expect(getMatter(db, id)!.status).toBe("dropped");
  expect(replies(db)).toEqual(["好，灰度开关这件停了。"]);
  expect(faux.state.callCount).toBe(2);
});

test("\"what are you doing\" stops nothing; the brain sees the running work and gets no extra note", async () => {
  const db = await open();
  const faux = fauxPi(db);
  const id = asked(db);
  let system = "", told = "";
  await runMatterSessions(db, { decide: async () => {
    faux.setResponses([
      fauxAssistantMessage(JSON.stringify({ quote: "", scope: "", work: "" })),
      (context: Context) => { system = JSON.stringify(context); told = said(context); return fauxAssistantMessage("在查灰度开关。"); }
    ]);
    expect((await post(db, "你在干什么呢")).status).toBe(200);
    expect(activeMatterTurns(db).get(id)!.signal.aborted).toBe(false);
  } });
  expect(system).toContain(`matter:${id} 正在办`);
  expect(told).not.toContain("[系统核对");
  expect(ownerStopped(db, id)).toBe(false);
});

test("nothing going on: no extra model call", async () => {
  const db = await open();
  const faux = fauxPi(db);
  faux.setResponses([fauxAssistantMessage("现在没在查东西。")]);
  expect((await post(db, SAID)).status).toBe(200);
  expect(faux.state.callCount).toBe(1);
  expect(replies(db)).toEqual(["现在没在查东西。"]);
});

test("said while a chat turn is already running: stopped too; if it missed that turn, the next one is told without asking again", async () => {
  const db = await open();
  const faux = fauxPi(db);
  const steered: string[] = [];
  const running = (outcome: "queued" | "handled") => activePiRuns.set(MOBILE_CONVERSATION_ID, {
    acceptingSteer: true, steers: new Set(), startedAt: "", text: "", turnID: "t", updatedAt: "",
    session: { state: { messages: [] }, steer: async (text: string) => { steered.push(text); return outcome; } }
  } as never);
  const id = await whileWorking(db, async () => {
    running("handled");
    faux.setResponses([fauxAssistantMessage(STOP)]);
    expect(await steerOwnerMessage({ database: db }, MOBILE_CONVERSATION_ID, `[Follow-up]\n${SAID}`, SAID)).toBe("not_running");
  });
  expect(ownerStopped(db, id)).toBe(true);
  expect(steered[0]).toContain("已经停掉了");
  expect(steered[0]).toEndWith(SAID);
  activePiRuns.clear();
  let told = "";
  // 别的话先到：不会把那条说明领走。
  faux.setResponses([(context: Context) => { told = said(context); return fauxAssistantMessage("晴。"); }]);
  expect((await post(db, "今天天气怎么样")).status).toBe(200);
  expect(told).not.toContain("[系统核对");
  faux.setResponses([(context: Context) => { told = said(context); return fauxAssistantMessage("停了。"); }]);
  expect((await post(db, SAID)).status).toBe(200);
  expect(told).toContain("已经停掉了");
  expect(replies(db)).toEqual(["晴。", "停了。"]);
});

const CLAIM = "已经彻底停掉了这件事";
const WEB = `/api/pi/conversations/${MOBILE_CONVERSATION_ID}/messages`;
const NOT_JSON = "好的";
const NO_STOP = JSON.stringify({ quote: "", scope: "", work: "" });

/** 主人能看到这句话的每一个地方：这次请求的流、总线（SSE）、手机信息流、网页转录、会话文件。 */
async function everythingShown(db: RunnerDatabase, route: "app" | "web", text: string) {
  const bus = new EventBus(), events: AppEvent[] = [];
  bus.observe((event) => { events.push(event); });
  if (route === "web") expect((await send(db, "/api/pi/conversations", { id: MOBILE_CONVERSATION_ID }, bus)).status).toBe(201);
  const response = route === "app" ? await send(db, "/api/app/messages", { text }, bus) : await send(db, WEB, { prompt: text }, bus);
  const stream = await response.text();
  const detail = await (await apiClient(createDefaultRouter({ database: db })).raw(`/api/pi/conversations/${MOBILE_CONVERSATION_ID}`)).json() as { transcript: Array<{ role: string; text: string }> };
  return { stream, bus: JSON.stringify(events), feed: replies(db).join("\n"), transcript: detail.transcript.filter((item) => item.role === "assistant").map((item) => item.text).join("\n"),
    file: readFileSync(getPiConversation(db, MOBILE_CONVERSATION_ID)!.session_file, "utf8") };
}

describe.each(["app", "web"] as const)("the check gave no usable answer (%s)", (route) => {
  test("a confident \"stopped\" is never shown anywhere; the owner is told nothing was stopped", async () => {
    const db = await open();
    const faux = fauxPi(db);
    const id = asked(db);
    faux.setResponses([fauxAssistantMessage(CLAIM), fauxAssistantMessage(CLAIM)]);
    const shown = await everythingShown(db, route, SAID);
    for (const [where, text] of Object.entries(shown)) {
      expect([where, text.includes("彻底停掉")]).toEqual([where, false]);
      expect([where, text.includes("什么都没有停")]).toEqual([where, where !== "bus"]);
    }
    expect(ownerStopped(db, id)).toBe(false);
  });

  test("an ordinary message still gets its own answer, once the second try can tell", async () => {
    const db = await open();
    const faux = fauxPi(db);
    asked(db);
    faux.setResponses([fauxAssistantMessage(NOT_JSON), fauxAssistantMessage("明天晴，18 度。"), fauxAssistantMessage(NO_STOP)]);
    const shown = await everythingShown(db, route, "明天天气怎么样");
    for (const where of ["stream", "feed", "transcript", "file"] as const) expect([where, shown[where].split("明天晴，18 度。").length > 1]).toEqual([where, true]);
    expect(shown.transcript).toBe("明天晴，18 度。");
    expect(shown.feed).toBe("明天晴，18 度。");
  });

  test("a stop recognised only on the second try is carried out, and the owner hears exactly that", async () => {
    const db = await open();
    const faux = fauxPi(db);
    const id = asked(db);
    faux.setResponses([fauxAssistantMessage(NOT_JSON), fauxAssistantMessage(CLAIM), fauxAssistantMessage(STOP)]);
    const shown = await everythingShown(db, route, SAID);
    expect(ownerStopped(db, id)).toBe(true);
    expect(shown.transcript).toBe(`停了：${getMatter(db, id)!.title}。后台不再办这件事。`);
  });
});

test("not clear which one: the brain may still stop it itself, and then its own reply is shown", async () => {
  const db = await open();
  const faux = fauxPi(db);
  const id = asked(db);
  const unsure = fauxAssistantMessage(JSON.stringify({ quote: "不用再查这个了", scope: "whole", work: "unsure" }));
  faux.setResponses([unsure, fauxAssistantMessage(CLAIM)]);
  const shown = await everythingShown(db, "app", SAID);
  expect(shown.stream + shown.file + shown.bus + shown.feed).not.toContain("彻底停掉");
  expect(shown.feed).toContain("要停哪件");
  faux.setResponses([unsure, fauxAssistantMessage([{ type: "text", text: "先停一下。" }, fauxToolCall("matter_stop", { matter_id: id, quote: "不用再查这个了" })], { stopReason: "toolUse" }), fauxAssistantMessage("灰度开关停了。")]);
  expect((await post(db, SAID)).status).toBe(200);
  expect(ownerStopped(db, id)).toBe(true);
  expect(replies(db).at(-1)).toContain("灰度开关停了。");
  // 扣过又放出来的回复，下一轮大脑自己也还记得。
  let context = "";
  faux.setResponses([(next: Context) => { context = said(next); return fauxAssistantMessage("嗯。"); }]);
  await post(db, "好");
  expect(context).toContain("灰度开关停了。");
  expect(context).not.toContain("彻底停掉");
});
