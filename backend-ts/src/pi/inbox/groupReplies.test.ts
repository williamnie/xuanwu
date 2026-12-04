import { expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listInboxPeople } from "../../db/repositories/inbox/inboxPeople.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { repliesToSomeoneElse } from "./selfReplyAddressee.ts";

// 全部为构造数据：收全部群消息后，用户在群里的回复要能作废草稿，但回别人的不算。
const open = useTestDatabase("group-replies-");
const NOW = new Date("2026-12-04T08:00:00.000Z");
let seq = 0;

function say(db: RunnerDatabase, sender: string, text: string, minute: number, mentions = false) {
  const result = ingestInboxEvent(db, {
    type: "event", id: `g${++seq}`, occurred_at: new Date(NOW.getTime() - (60 - minute) * 60_000).toISOString(),
    chat: { key: "group", type: "group", label: "前端群" }, thread_key: "",
    sender: { key: sender, name: sender === "me" ? "Me 本人" : `${sender} 同事${sender}` }, is_self: sender === "me", text,
    truncated: false, reply_target: { chat: "group" }, hints: { mentions_self: mentions }, url: null
  }, { source: "im", selfIds: ["me"], now: NOW });
  if (result.status !== "stored") throw new Error(result.status);
  return result;
}
function draftFor(db: RunnerDatabase, id: string, asked: ReturnType<typeof say>): void {
  createActionProposal(db, {
    id, origin: "inbox", skill_run_id: "inbox_triage_run:1", source_item_ids: [`inbox_chat:${asked.inboxChatId}`], summary: "回复",
    evidence_refs: [`external_event:${asked.eventId}`], status: "proposed", confidence: 0.9,
    actions: [{ id: "a1", type: "message.reply_draft", payload: { draft: "我确认下", inbox_chat_id: asked.inboxChatId }, risk: "low", requires_approval: true }]
  } as never, NOW);
}

test("an own reply in the group retires the draft; a reply aimed at someone else leaves it", async () => {
  const db = await open();
  const a = say(db, "Ann", "@Me 会影响更新日志吗", 1, true);
  const b = say(db, "Bob", "@Me 接口好了吗", 2, true);
  draftFor(db, "pa", a);
  draftFor(db, "pb", b);
  say(db, "me", "@同事Ann 不影响", 5);
  expect([getActionProposal(db, "pa")!.status, getActionProposal(db, "pb")!.status]).toEqual(["rejected", "proposed"]);
  say(db, "me", "好了", 6);
  expect(getActionProposal(db, "pb")!.status).toBe("rejected");
});

test("who a group reply is aimed at", () => {
  const to = (content: string) => repliesToSomeoneElse({ content, actor: "Me 本人" }, ["Ann 同事Ann"]);
  expect(to("不影响")).toBe(false);
  expect(to("不影响\n> 引用 Ann 同事Ann：@本人 会影响吗")).toBe(false);
  expect(to("可以\n> 引用 Bob 同事Bob：@同事Ann 你看下")).toBe(true);
  expect(to("补充一下\n> 引用 Me 本人：不影响")).toBe(false);
  expect(to("@同事Bob @同事Ann 都看下")).toBe(false);
});

test("people who only chat in a group are not added as contacts", async () => {
  const db = await open();
  say(db, "Cat", "中午吃什么", 1);
  expect(listInboxPeople(db, "im")).toHaveLength(0);
  say(db, "Ann", "@Me 在吗", 2, true);
  expect(listInboxPeople(db, "im").map((person) => person.person_key)).toEqual(["Ann"]);
});
