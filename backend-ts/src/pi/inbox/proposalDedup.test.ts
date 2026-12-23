import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createAttentionInboxItem, createIntakeRun, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { deduplicateInboxProposals, deduplicateSameChatAttentionItems, topicSimilarity } from "./proposalDedup.ts";
import { followUpStatus, openItemParts } from "./triageContextParts.ts";
import { createMatter, linkEntity } from "../matters/matterStore.ts";

const tempDirs: string[] = [];
const openDbs: RunnerDatabase[] = [];

async function createTestDb(): Promise<RunnerDatabase> {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-proposal-dedup-"));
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
  input: { externalId: string; actor: string; senderKey: string; isSelf?: boolean; content: string; occurredAt: string; decisionId?: number }
): number {
  const result = db.sqlite.run(
    `insert into external_events(source, external_id, actor, content, dedupe_key, occurred_at, inbox_chat_id, sender_key, is_self, inbox_status, inbox_decision_id)
     values('dingtalk', ?, ?, ?, ?, ?, ?, ?, ?, 'covered', ?)`,
    [
      input.externalId, input.actor, input.content, `dingtalk:${input.externalId}`,
      input.occurredAt, chatId, input.senderKey, input.isSelf ? 1 : 0, input.decisionId ?? 0
    ]
  );
  return Number(result.lastInsertRowid);
}

function createIssueProposal(
  db: RunnerDatabase,
  input: { id: string; chatId: number; eventId: number; projectId: string; title: string; body: string; createdAt: Date }
) {
  return createActionProposal(db, {
    id: input.id,
    origin: "inbox",
    skill_run_id: `inbox_triage_run:${input.id}`,
    source_item_ids: [`inbox_chat:${input.chatId}`],
    summary: input.title,
    evidence_refs: [`external_event:${input.eventId}`],
    confidence: 0.9,
    status: "proposed",
    actions: [{
      id: "action-1-issue-create",
      type: "issue.create",
      payload: {
        source: "dingtalk",
        source_kind: "inbox",
        inbox_chat_id: input.chatId,
        project_id: input.projectId,
        title: input.title,
        body: input.body
      },
      risk: "low",
      requires_approval: true,
      confidence: 0.9,
      rationale: input.title,
      summary: input.title,
      evidence_refs: [`external_event:${input.eventId}`]
    }]
  }, input.createdAt);
}

function createReplyDraftProposal(
  db: RunnerDatabase,
  input: { id: string; chatId: number; eventId: number; purpose: string; createdAt: Date }
) {
  return createActionProposal(db, {
    id: input.id,
    origin: "inbox",
    skill_run_id: `inbox_triage_run:${input.id}`,
    source_item_ids: [`inbox_chat:${input.chatId}`],
    summary: input.purpose,
    evidence_refs: [`external_event:${input.eventId}`],
    confidence: 0.9,
    status: "proposed",
    actions: [{
      id: "action-1-message-reply-draft",
      type: "message.reply_draft",
      payload: {
        source: "dingtalk",
        source_kind: "inbox",
        inbox_chat_id: input.chatId,
        draft: "好的我来看下",
        purpose: input.purpose
      },
      risk: "low",
      requires_approval: true,
      confidence: 0.9,
      rationale: input.purpose,
      summary: input.purpose,
      evidence_refs: [`external_event:${input.eventId}`]
    }]
  }, input.createdAt);
}

describe("proposalDedup", () => {
  test("merges rapid same-topic follow-up issue proposals from the same sender in the same chat", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-lin", chat_type: "dm", label: "琳" });

    const e1 = insertEvent(db, chat.id, {
      externalId: "lin-1", actor: "琳", senderKey: "lin",
      content: "iOS 回放画面频闪", occurredAt: "2026-12-07T11:12:00Z"
    });
    createIssueProposal(db, {
      id: "prop-1", chatId: chat.id, eventId: e1, projectId: "movo-mobile",
      title: "排查 MOVO iOS 回放画面频闪", body: "琳反馈 iOS 回放画面频闪",
      createdAt: new Date("2026-12-07T11:12:05Z")
    });

    const e2 = insertEvent(db, chat.id, {
      externalId: "lin-2", actor: "琳", senderKey: "lin",
      content: "iOS 回放链接不显示图片，Web 端正常", occurredAt: "2026-12-07T11:15:00Z"
    });
    createIssueProposal(db, {
      id: "prop-2", chatId: chat.id, eventId: e2, projectId: "movo-mobile",
      title: "排查 iOS 回放链接不显示图片", body: "琳反馈 iOS 回放链接不显示图片",
      createdAt: new Date("2026-12-07T11:15:09Z")
    });

    const res = deduplicateInboxProposals(db, {
      chatId: chat.id,
      eventIds: [e2],
      matterId: null,
      newConclusion: "triage_issue",
      newProposalId: "prop-2",
      projectId: "movo-mobile",
      title: "排查 iOS 回放链接不显示图片",
      now: new Date("2026-12-07T11:15:09Z")
    });

    expect(res.mergedProposalIds).toEqual(["prop-1"]);
    expect(getActionProposal(db, "prop-1")?.status).toBe("rejected");
    const mergedBody = String(getActionProposal(db, "prop-2")?.actions[0]?.payload?.body ?? "");
    expect(mergedBody).toContain("合并同主题待确认事项");
    expect(mergedBody).toContain("排查 MOVO iOS 回放画面频闪");
  });

  test("a follow-up the model linked to the same matter merges even when the project guess differs", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-xu", chat_type: "direct", label: "许威洋" });
    const e1 = insertEvent(db, chat.id, {
      externalId: "xu-1", actor: "许威洋", senderKey: "xu",
      content: "pricing 页面样式改完了，提了 mr 到 app-dev，你抽个时间上到 prod", occurredAt: "2026-12-14T09:35:32Z"
    });
    createIssueProposal(db, {
      id: "prop-a", chatId: chat.id, eventId: e1, projectId: "movo-website",
      title: "检查定价页套餐样式 MR，确认后安排正式发布", body: "检查 MR 后正式发布", createdAt: new Date("2026-12-14T09:35:44Z")
    });
    const matter = createMatter(db, { title: "检查定价页套餐样式 MR", originKind: "inbox", status: "open" });
    linkEntity(db, { matterId: matter.id, entityType: "external_event", entityId: e1, role: "origin" });
    const e2 = insertEvent(db, chat.id, {
      externalId: "xu-2", actor: "许威洋", senderKey: "xu", content: "OK OK 那就明天上", occurredAt: "2026-12-14T09:37:16Z"
    });
    createIssueProposal(db, {
      id: "prop-b", chatId: chat.id, eventId: e2, projectId: "movo-web",
      title: "检查定价页套餐样式 MR 并安排明天正式发布", body: "明天上线", createdAt: new Date("2026-12-14T09:38:49Z")
    });
    const input = { chatId: chat.id, eventIds: [e2], newConclusion: "triage_issue" as const, newProposalId: "prop-b",
      projectId: "movo-web", title: "检查定价页套餐样式 MR 并安排明天正式发布", now: new Date("2026-12-14T09:38:49Z") };
    // 没指认事项、项目又不同：照旧不合并。
    expect(deduplicateInboxProposals(db, { ...input, matterId: null }).mergedProposalIds).toEqual([]);
    expect(deduplicateInboxProposals(db, { ...input, matterId: matter.id }).mergedProposalIds).toEqual(["prop-a"]);
    expect(getActionProposal(db, "prop-a")?.status).toBe("rejected");
  });

  test("supersedes pending reply_draft in same chat when upgraded to triage_issue", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-design", chat_type: "group", label: "设计群" });

    const e1 = insertEvent(db, chat.id, {
      externalId: "zh-1", actor: "张皓", senderKey: "zhanghao",
      content: "能不能在 dev 加一个代扣截图页", occurredAt: "2026-12-07T13:16:00Z"
    });
    createReplyDraftProposal(db, {
      id: "draft-1", chatId: chat.id, eventId: e1,
      purpose: "回复张皓能不能在 dev 加代扣截图页",
      createdAt: new Date("2026-12-07T13:17:00Z")
    });

    const e2 = insertEvent(db, chat.id, {
      externalId: "zh-2", actor: "张皓", senderKey: "zhanghao",
      content: "对的，先放 dev 就行", occurredAt: "2026-12-07T13:19:00Z"
    });
    createIssueProposal(db, {
      id: "issue-2", chatId: chat.id, eventId: e2, projectId: "movo-web",
      title: "在 dev 做支付宝代扣申请截图页", body: "做代扣截图页",
      createdAt: new Date("2026-12-07T13:20:00Z")
    });

    const res = deduplicateInboxProposals(db, {
      chatId: chat.id,
      eventIds: [e2],
      matterId: null,
      newConclusion: "triage_issue",
      newProposalId: "issue-2",
      projectId: "movo-web",
      title: "在 dev 做支付宝代扣申请截图页",
      now: new Date("2026-12-07T13:20:00Z")
    });

    expect(res.supersededProposalIds).toEqual(["draft-1"]);
    expect(getActionProposal(db, "draft-1")?.status).toBe("rejected");
  });

  test("deduplicates same sender repeating the same request across group and DM (issue + todo)", async () => {
    const db = await createTestDb();
    const group = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-group", chat_type: "group", label: "movo设计沟通群" });
    const dm = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-dm", chat_type: "dm", label: "张皓" });

    const eGroup = insertEvent(db, group.id, {
      externalId: "g-1", actor: "张皓", senderKey: "zhanghao",
      content: "支付宝代扣申请需要在 dev 加一个代扣截图页", occurredAt: "2026-12-07T13:10:00Z"
    });
    createIssueProposal(db, {
      id: "group-prop", chatId: group.id, eventId: eGroup, projectId: "movo-web",
      title: "在 dev 做支付宝代扣申请截图页", body: "群里提出的需求",
      createdAt: new Date("2026-12-07T13:12:00Z")
    });
    const bundle = createContextBundle(db, { source: "dingtalk", title: "test", event_refs: [eGroup] }, new Date("2026-12-07T13:12:00Z"));
    const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "test", status: "succeeded" }, new Date("2026-12-07T13:12:00Z"));
    const crossTodoId = createAttentionInboxItem(db, {
      kind: "todo", source: "dingtalk", bundle_id: bundle.id, intake_run_id: run.id,
      title: "支付宝代扣申请截图页评估", summary: "支付宝代扣申请截图页评估",
      primary_intent: "todo", suggested_actions: ["todo"],
      evidence_refs: [`external_event:${eGroup}`],
      schema_item: { inbox_chat_id: group.id }
    }, new Date("2026-12-07T13:12:00Z")).id;

    const eDm = insertEvent(db, dm.id, {
      externalId: "dm-1", actor: "张皓", senderKey: "zhanghao",
      content: "海哥，支付宝代扣申请截图页在 dev 帮我加一下", occurredAt: "2026-12-07T13:20:00Z"
    });
    createIssueProposal(db, {
      id: "dm-prop", chatId: dm.id, eventId: eDm, projectId: "movo-web",
      title: "在 dev 加支付宝代扣申请截图页", body: "私聊催办",
      createdAt: new Date("2026-12-07T13:21:00Z")
    });

    const res = deduplicateInboxProposals(db, {
      chatId: dm.id,
      eventIds: [eDm],
      matterId: null,
      newConclusion: "triage_issue",
      newProposalId: "dm-prop",
      projectId: "movo-web",
      title: "在 dev 加支付宝代扣申请截图页",
      now: new Date("2026-12-07T13:21:00Z")
    });

    expect(res.mergedProposalIds).toEqual(["group-prop"]);
    expect(getActionProposal(db, "group-prop")?.status).toBe("rejected");
    expect(res.supersededCrossChatTodoIds).toEqual([crossTodoId]);
    expect(getAttentionInboxItem(db, crossTodoId)?.status).toBe("ignored");
  });

  test("deduplicates same-chat attention items and supersedes older reminder/reply_draft proposals", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-zh", chat_type: "dm", label: "张皓" });
    const e1 = insertEvent(db, chat.id, {
      externalId: "zh-att-1", actor: "张皓", senderKey: "zhanghao",
      content: "支付宝代扣授权页截图发我一下", occurredAt: "2026-12-08T10:09:00Z"
    });
    const bundle = createContextBundle(db, { source: "dingtalk", title: "test", event_refs: [e1] }, new Date("2026-12-08T10:09:00Z"));
    const run = createIntakeRun(db, { bundle_id: bundle.id, skill_id: "test", status: "succeeded" }, new Date("2026-12-08T10:09:00Z"));
    const oldAttention = createAttentionInboxItem(db, {
      kind: "attention", source: "dingtalk", bundle_id: bundle.id, intake_run_id: run.id,
      title: "给张皓补发支付宝代扣授权页和协议页的截图", summary: "补发支付宝代扣授权页截图",
      primary_intent: "own_session_link", suggested_actions: ["open_session"],
      evidence_refs: [`external_event:${e1}`],
      schema_item: { inbox_chat_id: chat.id }
    }, new Date("2026-12-08T10:09:27Z")).id;

    createActionProposal(db, {
      id: "rem-1", origin: "inbox", skill_run_id: "inbox_triage_run:1",
      source_item_ids: [`inbox_chat:${chat.id}`],
      summary: "补发支付宝代扣授权页截图",
      evidence_refs: [`external_event:${e1}`],
      status: "proposed", confidence: 0.9,
      actions: [{ id: "a1", type: "reminder.create", payload: { inbox_chat_id: chat.id, title: "补发支付宝代扣授权页截图" }, risk: "low", requires_approval: true }]
    }, new Date("2026-12-08T10:10:00Z"));

    const newAttention = createAttentionInboxItem(db, {
      kind: "attention", source: "dingtalk", bundle_id: bundle.id, intake_run_id: run.id,
      title: "将支付宝代扣授权页截图金额改为每月 49 美元", summary: "修改支付宝代扣授权页截图金额",
      primary_intent: "own_session_link", suggested_actions: ["open_session"],
      evidence_refs: [`external_event:${e1}`],
      schema_item: { inbox_chat_id: chat.id }
    }, new Date("2026-12-08T10:13:47Z")).id;

    const dedup = deduplicateSameChatAttentionItems(db, {
      chatId: chat.id,
      newAttentionId: newAttention,
      title: "将支付宝代扣授权页截图金额改为每月 49 美元",
      now: new Date("2026-12-08T10:13:47Z")
    });

    expect(dedup.supersededAttentionIds).toEqual([oldAttention]);
    expect(getAttentionInboxItem(db, oldAttention)?.status).toBe("ignored");
    expect(getAttentionInboxItem(db, newAttention)?.status).toBe("new");
    expect(dedup.supersededProposalIds).toEqual(["rem-1"]);
    expect(getActionProposal(db, "rem-1")?.status).toBe("rejected");
  });

  test("openItemParts surfaces recent cross-chat open items from the same sender", async () => {
    const db = await createTestDb();
    const group = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-group", chat_type: "group", label: "movo设计沟通群" });
    const dm = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-dm", chat_type: "dm", label: "张皓" });

    const now = new Date("2026-12-07T13:25:00Z");
    const evtId = insertEvent(db, group.id, {
      externalId: "g-open-1", actor: "张皓", senderKey: "zhanghao",
      content: "在 dev 做支付宝代扣申请截图页", occurredAt: "2026-12-07T13:14:00Z"
    });
    const prop = createIssueProposal(db, {
      id: "group-open-1", chatId: group.id, eventId: evtId, projectId: "movo-web",
      title: "在 dev 做支付宝代扣申请截图页", body: "群里提的", createdAt: new Date("2026-12-07T13:15:00Z")
    });
    const dec = createInboxDecision(db, {
      triage_run_id: 1, inbox_chat_id: group.id, conclusion: "triage_issue",
      reason: "张皓确认先在 dev 做代扣截图页", purpose: "", event_ids: [evtId],
      project_id: "movo-web", proposal_id: prop.id, attention_item_id: 0, memory_ids: []
    }, new Date("2026-12-07T13:15:00Z"));
    db.sqlite.run("update external_events set inbox_decision_id=? where id=?", [dec.id, evtId]);

    const parts = openItemParts(db, [], { chatId: dm.id, senderKeys: ["zhanghao"], now });
    expect(parts.lines.length).toBe(1);
    expect(parts.lines[0]).toContain("[来自其他会话：movo设计沟通群]");
    expect(parts.lines[0]).toContain("张皓确认先在 dev 做代扣截图页");

    // 无关发送方看不到
    const otherParts = openItemParts(db, [], { chatId: dm.id, senderKeys: ["someone-else"], now });
    expect(otherParts.lines).toEqual([]);
  });

  test("topicSimilarity separates unrelated topics", () => {
    expect(topicSimilarity("排查 MOVO iOS 回放画面频闪", "排查 iOS 回放链接不显示图片")).toBeGreaterThanOrEqual(0.22);
    expect(topicSimilarity("在 dev 做支付宝代扣申请截图页", "在 dev 加支付宝代扣申请截图页")).toBeGreaterThanOrEqual(0.7);
    expect(topicSimilarity("排查 MOVO iOS 回放画面频闪", "将官网三项改动发到正式环境")).toBeLessThan(0.15);
  });

  test("openItemParts excludes approved proposals whose created issue is cancelled or done", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-zyb", chat_type: "direct", label: "赵艺博" });
    db.sqlite.run(
      "insert into projects (id, name, cwd, provider, sort_order, created_at, updated_at) values ('movo-web', 'movo-web', '/tmp/w', 'codex', 1, ?, ?)",
      ["2026-12-23T00:00:00Z", "2026-12-23T00:00:00Z"]
    );
    db.sqlite.run(
      "insert into issues (id, project_id, title, status, created_at, updated_at) values (1311, 'movo-web', '联调 One Shot 第六至十一批 Dev', 'cancelled', ?, ?)",
      ["2026-12-23T03:53:36Z", "2026-12-23T03:54:06Z"]
    );
    const e1 = insertEvent(db, chat.id, {
      externalId: "zyb-1", actor: "赵艺博", senderKey: "zyb",
      content: "可以试试了", occurredAt: "2026-12-23T03:52:00Z"
    });
    createActionProposal(db, {
      id: "inbox-triage-1852-1",
      origin: "inbox",
      skill_run_id: "inbox_triage_run:1852",
      source_item_ids: [`inbox_chat:${chat.id}`],
      summary: "联调 One Shot 第六至十一批 Dev",
      evidence_refs: [`external_event:${e1}`],
      confidence: 0.8,
      status: "approved",
      actions: [{
        id: "action-1-issue-create",
        type: "issue.create",
        execution_status: "completed",
        result: { id: 1311 },
        payload: { inbox_chat_id: chat.id, project_id: "movo-web", title: "联调 One Shot 第六至十一批 Dev" },
        risk: "low",
        requires_approval: true
      }]
    }, new Date("2026-12-23T03:53:36Z"));
    const dec = createInboxDecision(db, {
      triage_run_id: 1852, inbox_chat_id: chat.id, conclusion: "triage_issue",
      reason: "赵艺博说 One Shot 第六至十一批已部署 Dev，可以开始联调", purpose: "",
      event_ids: [e1], project_id: "movo-web", proposal_id: "inbox-triage-1852-1", attention_item_id: 0, memory_ids: []
    }, new Date("2026-12-23T03:53:36Z"));

    const parts = openItemParts(db, [dec], { chatId: chat.id, senderKeys: ["zyb"], now: new Date("2026-12-23T04:15:02Z") });
    expect(parts.lines).toEqual([]);
    expect(parts.refs).toEqual([]);
    expect(followUpStatus(db, dec)).toBe("已建工单 #1311（已取消）");
  });

  test("suppresses duplicate triage_issue when same-chat similar issue was just cancelled by user", async () => {
    const db = await createTestDb();
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-zyb-2", chat_type: "direct", label: "赵艺博" });
    db.sqlite.run(
      "insert into projects (id, name, cwd, provider, sort_order, created_at, updated_at) values ('movo-web', 'movo-web', '/tmp/w', 'codex', 1, ?, ?)",
      ["2026-12-23T00:00:00Z", "2026-12-23T00:00:00Z"]
    );
    db.sqlite.run(
      "insert into issues (id, project_id, title, status, created_at, updated_at) values (1311, 'movo-web', '联调 One Shot 第六至十一批 Dev', 'cancelled', ?, ?)",
      ["2026-12-23T03:53:36Z", "2026-12-23T03:54:06Z"]
    );
    const e1 = insertEvent(db, chat.id, {
      externalId: "zyb-old", actor: "赵艺博", senderKey: "zyb",
      content: "可以试试了", occurredAt: "2026-12-23T03:52:00Z"
    });
    createActionProposal(db, {
      id: "inbox-triage-1852-1",
      origin: "inbox",
      skill_run_id: "inbox_triage_run:1852",
      source_item_ids: [`inbox_chat:${chat.id}`],
      summary: "联调 One Shot 第六至十一批 Dev",
      evidence_refs: [`external_event:${e1}`],
      confidence: 0.8,
      status: "approved",
      actions: [{
        id: "action-1-issue-create",
        type: "issue.create",
        execution_status: "completed",
        result: { id: 1311 },
        payload: { inbox_chat_id: chat.id, project_id: "movo-web", title: "联调 One Shot 第六至十一批 Dev" },
        risk: "low",
        requires_approval: true
      }]
    }, new Date("2026-12-23T03:53:36Z"));

    const e2 = insertEvent(db, chat.id, {
      externalId: "zyb-new", actor: "赵艺博", senderKey: "zyb",
      content: "没了，等你反馈我再调整", occurredAt: "2026-12-23T04:12:14Z"
    });
    createIssueProposal(db, {
      id: "inbox-triage-1860-1", chatId: chat.id, eventId: e2, projectId: "",
      title: "联调 One Shot 第六至十一批", body: "赵艺博确认暂无其他接口",
      createdAt: new Date("2026-12-23T04:15:08Z")
    });

    const res = deduplicateInboxProposals(db, {
      chatId: chat.id,
      eventIds: [e2],
      matterId: null,
      newConclusion: "triage_issue",
      newProposalId: "inbox-triage-1860-1",
      projectId: "",
      title: "联调 One Shot 第六至十一批",
      now: new Date("2026-12-23T04:15:08Z")
    });

    expect(res.suppressedNewProposal).toBe(true);
    expect(getActionProposal(db, "inbox-triage-1860-1")?.status).toBe("rejected");
    expect(getActionProposal(db, "inbox-triage-1860-1")?.decision_reason).toBe("suppressed_recently_dismissed");
  });
});
