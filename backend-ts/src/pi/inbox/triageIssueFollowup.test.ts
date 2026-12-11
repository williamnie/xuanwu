import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createMatter, linkEntity } from "../matters/matterStore.ts";
import { appendInboxIssueFollowup, findChatActiveIssueMatter } from "./triageIssueFollowup.ts";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { createActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { createInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";

const open = useTestDatabase("triage-issue-followup-");
const message = { event_id: 19, to_triage: true, text: "再检查登录页", ref: "e19", occurred_at: "", local_time: "",
  sender_key: "alice", sender_name: "Alice", is_self: false };

test("follow-ups go to one linked Issue, are idempotent, and do not rewrite an active run", async () => {
  const db = await open();
  db.sqlite.run(`insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at)
    values('demo','demo','/var/tmp/demo','codex',0,'','')`);
  for (const status of ["todo", "in_progress"]) {
    db.sqlite.run("insert into issues(project_id,title,description,status,created_at,updated_at) values('demo','Issue','原文',?,'2026-12-09T00:00:00Z','2026-12-09T00:00:00Z')", [status]);
    const issueId = db.sqlite.query<{ id: number }, []>("select max(id) id from issues").get()!.id;
    const matter = createMatter(db, { title: "登录问题", originKind: "issue", status: "open" });
    linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution" });
    expect(appendInboxIssueFollowup(db, matter.id, "other-project", [19], [message])).toBeNull();
    expect(appendInboxIssueFollowup(db, matter.id, "demo", [19], [message])).toBe(issueId);
    expect(appendInboxIssueFollowup(db, matter.id, "demo", [19], [message])).toBe(issueId);
    const issue = db.sqlite.query<{ description: string }, [number]>("select description from issues where id = ?").get(issueId)!;
    if (status === "todo") expect(issue.description).toContain("> external_event:19");
    else expect(issue.description).toBe("原文");
    expect(db.sqlite.query("select id from issue_events where issue_id = ? and type = 'issue.inbox_followup.v1'").all(issueId)).toHaveLength(1);
  }
});

test("a follow-up during execution asks the owner before steering the running session", async () => {
  const db = await open();
  db.sqlite.run(`insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at)
    values('demo','demo','/var/tmp/demo','codex',0,'','')`);
  db.sqlite.run("insert into issues(project_id,title,description,status,created_at,updated_at) values('demo','Issue','原文','in_progress','2026-12-09T00:00:00Z','2026-12-09T00:00:00Z')");
  const issueId = db.sqlite.query<{ id: number }, []>("select max(id) id from issues").get()!.id;
  const matter = createMatter(db, { title: "登录问题", originKind: "issue", status: "open" });
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution" });
  // 没有活着的执行会话时只记事件，不出卡。
  expect(appendInboxIssueFollowup(db, matter.id, "demo", [19], [message])).toBe(issueId);
  expect(listActionProposals(db, { status: "proposed" })).toHaveLength(0);

  upsertAgentSession(db, { provider: "codex", provider_session_id: "thread-1", issue_id: issueId, project_id: "demo", status: "running" });
  const later = { ...message, event_id: 20, ref: "e20", text: "按钮颜色也改成蓝色" };
  appendInboxIssueFollowup(db, matter.id, "demo", [20], [later]);
  appendInboxIssueFollowup(db, matter.id, "demo", [20], [later]);
  const proposals = listActionProposals(db, { status: "proposed" });
  expect(proposals).toHaveLength(1);
  const action = proposals[0]!.actions[0]!;
  expect(action.type).toBe("session.steer");
  expect(action.requires_approval).toBe(true);
  expect(action.payload).toMatchObject({ provider: "codex", provider_session_id: "thread-1", issue_id: issueId, project_id: "demo" });
  expect(String(action.payload.prompt)).toContain("按钮颜色也改成蓝色");
  expect(String(action.payload.prompt)).toContain("Alice");
  // 只锁目标会话，不锁进度字段。
  expect(Object.keys((action.payload.expected_state as { session: object }).session).sort())
    .toEqual(["project_id", "provider", "provider_session_id", "session_key"]);
  expect(db.sqlite.query<{ description: string }, [number]>("select description from issues where id = ?").get(issueId)!.description).toBe("原文");
});

test("findChatActiveIssueMatter matches recent same-topic active issue in the same chat when matter ref is omitted", async () => {
  const db = await open();
  const now = new Date("2026-12-11T03:25:00Z");
  db.sqlite.run(`insert into projects(id,name,cwd,provider,sort_order,created_at,updated_at)
    values('movo-mobile','movo-mobile','/var/tmp/movo','codex',0,'','')`);
  const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-lin", chat_type: "direct", label: "琳" }, now);
  const run = createInboxTriageRun(db, {
    inbox_chat_id: chat.id, first_event_id: 1, last_event_id: 1, trigger: "quiet_window", prompt_version: "test"
  }, now);
  const proposal = createActionProposal(db, {
    id: "p-watermark-1", skill_run_id: `inbox-triage:${run.id}`, origin: "inbox", source_item_ids: [`inbox_chat:${chat.id}`], status: "approved",
    summary: "排查 iOS 充值后旧视频水印未移除", actions: [{ type: "issue.create", payload: { title: "排查 iOS 充值后旧视频水印未移除" } }]
  }, now);
  db.sqlite.run(
    "insert into issues(project_id,title,description,status,created_at,updated_at) values('movo-mobile','排查 iOS 充值后旧视频水印未移除','原文','triage',?,?)",
    [now.toISOString(), now.toISOString()]
  );
  const issueId = db.sqlite.query<{ id: number }, []>("select max(id) id from issues").get()!.id;
  const matter = createMatter(db, { title: "排查 iOS 充值后旧视频水印未移除", originKind: "inbox_proposal", status: "open", now });
  linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "origin", now });
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issueId, role: "execution", now });
  createInboxDecision(db, {
    triage_run_id: run.id, inbox_chat_id: chat.id, conclusion: "triage_issue",
    reason: "排查视频水印问题", event_ids: [1], proposal_id: proposal.id
  }, now);

  expect(findChatActiveIssueMatter(db, {
    chatId: chat.id, projectId: "movo-mobile", title: "排查 MOVO App 会员变化后的视频水印异常", now
  })).toBe(matter.id);
  expect(findChatActiveIssueMatter(db, {
    chatId: chat.id, projectId: "movo-mobile", title: "圣诞活动安卓素材是否展示", now
  })).toBeNull();
  expect(findChatActiveIssueMatter(db, {
    chatId: chat.id, projectId: "other-project", title: "排查 MOVO App 会员变化后的视频水印异常", now
  })).toBeNull();
});
