/** 事项会话的构造聊天：Alice 等同事发消息、主人自己回、回合停在半路再接着做。全部是构造数据，模型的决定由测试给定。 */
import { expect } from "bun:test";
import { setAppPushActive } from "../app/appPushRecipients.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { getActionProposal } from "../db/repositories/pi/actionProposals.ts";
import { ingestInboxEvent } from "../pi/inbox/inboxIngest.ts";
import type { SourceEventLine } from "../pi/inbox/sourceEvent.ts";
import { entrustMatter } from "../pi/matters/entrustedMatter.ts";
import { runMatterSessions, type MatterDecide } from "../pi/matters/matterSession.ts";
import { createMatterTools } from "../pi/matters/matterTools.ts";
import { addMatterIntent, createMatter, linkEntity, readMatterView } from "../pi/matters/matterStore.ts";
import { attachTriageMessages } from "../pi/matters/matterTriage.ts";
import { useTestDatabase } from "./harness.ts";

export const START = Date.now() - 3_600_000;
export const at = (sec: number) => new Date(START + sec * 1000);
export type ChatType = "direct" | "group";

/** 有一台能收推送的手机，推给主人的话都会落成通知记录。 */
export function useMatterChat(prefix: string): () => Promise<RunnerDatabase> {
  const openDatabase = useTestDatabase(prefix);
  return async () => {
    const db = await openDatabase();
    setAppPushActive(db, true);
    db.sqlite.run("insert into app_devices(id,name,token_hash,scope,push_token,created_at) values('phone','phone','hash','app','fake',?)", [at(0).toISOString()]);
    return db;
  };
}
export function say(db: RunnerDatabase, id: string, sec: number, sender: string, text: string, type: ChatType = "direct", chat = "chat-a") {
  const line: SourceEventLine = {
    type: "event", id, occurred_at: at(sec).toISOString(), chat: { key: chat, type, label: chat }, thread_key: "",
    sender: { key: sender, name: `${sender}-name` }, is_self: sender === "u-self", text, truncated: false, reply_target: { chat }, hints: {}, url: null
  };
  const stored = ingestInboxEvent(db, line, { source: "demo-im", selfIds: ["u-self"], now: at(sec) });
  if (stored.status !== "stored") throw new Error(stored.status);
  return stored;
}
export const ownerReplies = (db: RunnerDatabase, sec = 60, text = "在后台的发布页，我刚帮你开了", type: ChatType = "direct") => say(db, `self-${sec}`, sec, "u-self", text, type);
export const NO_QUESTION = async () => ({ kind: "none", question: "" });
/** check 是汇报发出前的那次小判断（matterDeliveryCheck.ts），可以在它跑着的时候发生别的事。 */
export const call = async (db: RunnerDatabase, name: string, input: Record<string, unknown>, source = "pi_main", check: () => Promise<unknown> = NO_QUESTION, now?: () => Date): Promise<Record<string, any>> =>
  (await createMatterTools(db, { source, now, checkModel: async () => ({ model: "fake", inputTokens: 0, outputTokens: 0, output: await check() }) as never })
    .find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never)).details as Record<string, any>;
export const drafts = (db: RunnerDatabase) => db.sqlite.query<{ id: string }, []>("select id from pi_action_proposals order by rowid").all()
  .map((row) => getActionProposal(db, row.id)!).map((row) => ({ status: row.status, evidence: row.evidence_refs }));
export const actionable = (db: RunnerDatabase) => drafts(db).filter((row) => row.status === "proposed");
export const notices = (db: RunnerDatabase) => db.sqlite.query<{ summary: string }, []>("select summary from pi_notification_intents order by id").all().map((row) => row.summary);

/** 跑一个回合。回合里抛的错（包括断言）会被会话运行时接住变成 failed，所以在这里查。 */
export async function turn(db: RunnerDatabase, decide: MatterDecide) {
  const result = await runMatterSessions(db, { decide });
  expect(result).toMatchObject({ status: "ran", reason: "", fallback: 0 });
  return result;
}

/** 没有要办的：不开回合，自然也不会再问主人。 */
export async function noTurn(db: RunnerDatabase) {
  expect(await runMatterSessions(db, { decide: async () => { throw new Error("must not wake"); } })).toMatchObject({ status: "skipped", reason: "idle" });
}

/** Alice 问了一句，分拣交给事项会话。 */
export function asked(db: RunnerDatabase, type: ChatType = "direct") {
  const event = say(db, "m1", 0, "alice", "安卓的灰度开关在哪里配？", type);
  return entrustMatter(db, { title: "灰度开关", source: "demo-im", chatId: event.inboxChatId, projectId: "", eventIds: [event.eventId], now: at(1) });
}
/** 会话起草了回复，等主人发；她又补了一句，会话要再看一遍。 */
export async function drafted(db: RunnerDatabase, type: ChatType = "direct") {
  const id = asked(db, type);
  await turn(db, async () => { await call(db, "draft_reply", { matter_id: id, text: "在后台的发布页。" }); });
  follow(db, id, "m2", 10, "急用", type);
  expect(actionable(db)).toHaveLength(1);
  return id;
}
export function follow(db: RunnerDatabase, id: number, key: string, sec: number, text: string, type: ChatType = "direct", now = at(sec)) {
  const event = say(db, key, sec, "alice", text, type);
  attachTriageMessages(db, { matterId: id, conclusion: "reply_draft", eventIds: [event.eventId], segment: [{ event_id: event.eventId, sender_name: "alice", text }], now });
  return event.eventId;
}
export const TASK = "明天实现会员列表筛选器，做好告诉你";
export const DELIVERED = "会员列表筛选器做好了，你看下";
/** Alice 答应做筛选器，我们在等她；她先问了一句能不能多选。 */
export function promised(db: RunnerDatabase) {
  const first = say(db, "t1", 0, "alice", TASK);
  const { id } = createMatter(db, { title: TASK, originKind: "commitment", status: "waiting_others", now: at(1) });
  db.sqlite.run("update matters set waiting_person_key = 'demo-im:alice', waiting_topic = ? where id = ?", [TASK, id]);
  linkEntity(db, { matterId: id, entityType: "external_event", entityId: first.eventId, role: "context", now: at(1) });
  addMatterIntent(db, { matterId: id, kind: "original", requester: "demo-im:alice", rawQuote: TASK, sourceText: TASK, sourceRef: `external_event:${first.eventId}`, now: at(1) });
  follow(db, id, "t2", 10, "筛选器可以做成多选吗？");
  expect(readMatterView(db, id)!.status).toBe("in_progress");
  return id;
}
/** 回合停在模型做决定之前，等 during 发生完，再执行它按旧情况做的决定。 */
export async function pausedTurn(db: RunnerDatabase, during: () => void, decide: () => Promise<unknown>) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const prompts: string[] = [];
  const run = turn(db, async (_db, prompt) => {
    prompts.push(prompt);
    started.resolve();
    await resume.promise;
    await decide();
  });
  await started.promise;
  during();
  resume.resolve();
  return { result: await run, prompts };
}
