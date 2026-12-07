import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createAttentionInboxItem, createIntakeRun, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { supersedeTodosOnTriageUpgrade } from "./todoSupersede.ts";

const tempDirs: string[] = [];
const openDbs: RunnerDatabase[] = [];

async function createTestDb(): Promise<RunnerDatabase> {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-todo-supersede-"));
  tempDirs.push(dir);
  const db = await openDatabase({ path: join(dir, "runner.db"), stateDir: dir });
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length) openDbs.pop()!.close();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function insertEvent(
  db: RunnerDatabase,
  chatId: number,
  input: { externalId: string; actor: string; senderKey: string; isSelf: boolean; content: string; occurredAt: string }
): number {
  const result = db.sqlite.run(
    `insert into external_events(source, external_id, actor, content, dedupe_key, occurred_at, inbox_chat_id, sender_key, is_self, inbox_status)
     values('dingtalk', ?, ?, ?, ?, ?, ?, ?, ?, 'covered')`,
    [input.externalId, input.actor, input.content, `dingtalk:${input.externalId}`, input.occurredAt, chatId, input.senderKey, input.isSelf ? 1 : 0]
  );
  return Number(result.lastInsertRowid);
}

function createOpenTodo(db: RunnerDatabase, chatId: number, eventId: number, title: string, createdAt: Date): number {
  const bundle = createContextBundle(db, { source: "dingtalk", title: "test", event_refs: [eventId] }, createdAt);
  const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "test", status: "succeeded" }, createdAt);
  return createAttentionInboxItem(db, {
    kind: "todo",
    source: "dingtalk",
    bundle_id: bundle.id,
    intake_run_id: run.id,
    title,
    summary: title,
    primary_intent: "todo",
    suggested_actions: ["todo"],
    evidence_refs: [`external_event:${eventId}`],
    schema_item: { inbox_chat_id: chatId }
  }, createdAt).id;
}

describe("supersedeTodosOnTriageUpgrade", () => {
  test("closes earlier todo when user replies and requester confirms upgrading to triage_issue (quote chain)", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-design", chat_type: "group", label: "movo设计沟通群" });

    const t1 = new Date("2026-12-07T13:16:24Z");
    const e1 = insertEvent(db, chat.id, {
      externalId: "e1",
      actor: "Aimee 张皓",
      senderKey: "zhanghao",
      isSelf: false,
      content: "@聂志海 @许威洋 支付宝申请代扣 需要增加一个代扣界面和协议截图，明早对下 咱们看看能不能在dev环境帮我加一个",
      occurredAt: t1.toISOString()
    });
    const todoId = createOpenTodo(db, chat.id, e1, "明早确认代扣页面和协议截图要求", new Date("2026-12-07T13:18:02Z"));

    insertEvent(db, chat.id, {
      externalId: "e2",
      actor: "Nie ZhiHai 聂志海",
      senderKey: "self",
      isSelf: true,
      content: "@张皓 codex搓一个，我直接给你放到dev就行了吧\n> 引用 Aimee 张皓：@聂志海 @许威洋 支付宝申请代扣 需要增加一个代扣界面和协议截图",
      occurredAt: "2026-12-07T13:18:24Z"
    });
    const e3 = insertEvent(db, chat.id, {
      externalId: "e3",
      actor: "Aimee 张皓",
      senderKey: "zhanghao",
      isSelf: false,
      content: "@聂志海 对的 代扣协议我写好了\n> 引用 Nie ZhiHai 聂志海：@张皓 codex搓一个，我直接给你放到dev就行了吧",
      occurredAt: "2026-12-07T13:19:48Z"
    });

    const superseded = supersedeTodosOnTriageUpgrade(db, {
      chatId: chat.id,
      eventIds: [e3],
      matterId: null,
      newConclusion: "triage_issue",
      proposalId: "prop-1",
      now: new Date("2026-12-07T13:21:28Z")
    });

    expect(superseded).toEqual([todoId]);
    expect(getAttentionInboxItem(db, todoId)?.status).toBe("ignored");
  });

  test("does not close unrelated todo from another sender without quote link", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-design", chat_type: "group", label: "movo设计沟通群" });

    const e1 = insertEvent(db, chat.id, {
      externalId: "e10",
      actor: "王琳",
      senderKey: "lin",
      isSelf: false,
      content: "下午记得更新下测试包版本号",
      occurredAt: "2026-12-07T10:00:00Z"
    });
    const unrelatedTodoId = createOpenTodo(db, chat.id, e1, "更新测试包版本号", new Date("2026-12-07T10:02:00Z"));

    const e2 = insertEvent(db, chat.id, {
      externalId: "e11",
      actor: "Aimee 张皓",
      senderKey: "zhanghao",
      isSelf: false,
      content: "帮我把官网首页图换一下",
      occurredAt: "2026-12-07T10:05:00Z"
    });

    const superseded = supersedeTodosOnTriageUpgrade(db, {
      chatId: chat.id,
      eventIds: [e2],
      matterId: null,
      newConclusion: "triage_issue",
      now: new Date("2026-12-07T10:06:00Z")
    });

    expect(superseded).toEqual([]);
    expect(getAttentionInboxItem(db, unrelatedTodoId)?.status).toBe("new");
  });
});
