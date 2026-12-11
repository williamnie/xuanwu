import { expect, test } from "bun:test";
import { createPiAction } from "../../db/repositories/pi/actions.ts";
import { getActionProposal, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { insertSourcePlugin, updateSourcePlugin } from "../../db/repositories/sourcePlugins.ts";
import { listSourcePluginSendsByStatus } from "../../db/repositories/sourcePluginOutbox.ts";
import { resolveProposalDecision } from "../../http/work/attentionDecisionService.ts";
import { autonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { approveAsUser, issueProposal } from "../../http/pi/inboxIssueProposal.testFixture.ts";
import { providerEventSink } from "../../runner/providerRuntimeEvents.ts";
import { dispatchSourcePluginOutbox } from "../../integrations/sourcePlugins/pluginOutbox.ts";
import { enqueueIssueStartReaction } from "./issueStartReaction.ts";

const setup = autonomyFixture("issue-start-reaction-", "dingtalk");
async function fixture(chat = "chat-a") {
  const f = await setup();
  insertSourcePlugin(f.db, { id: "dingtalk", plugin_id: "dingtalk", origin: "catalog", settings: {}, version: "0.5.8" });
  updateSourcePlugin(f.db, "dingtalk", { enabled: true });
  const proposal = issueProposal(f, "demo-project", chat);
  await approveAsUser(f, proposal.id);
  const issueId = Number(getActionProposal(f.db, proposal.id)!.actions[0]!.result!.id);
  const queued = () => listSourcePluginSendsByStatus(f.db, "queued");
  return { ...f, issueId, queued, proposal };
}

test("分拣开单后，只有实际启动才贴表情；重启和同一消息派生的第二个 issue 去重", async () => {
  const f = await fixture();
  expect(enqueueIssueStartReaction(f.db, f.issueId)).toBeUndefined();
  f.db.sqlite.run("update issues set status='in_progress' where id=?", [f.issueId]);
  const input = { database: f.db, issueId: f.issueId, projectId: "demo-project", cwd: "/tmp", prompt: "test" };
  const sink = providerEventSink(input, "", 1);
  sink.push({ provider: "codex", type: "text", text: "准备" });
  expect(f.queued()).toHaveLength(0);
  sink.push({ provider: "codex", type: "turn_started" });
  sink.push({ provider: "codex", type: "turn_started" });
  await sink.flush();
  expect(f.queued()).toHaveLength(1);
  expect(enqueueIssueStartReaction(f.db, f.issueId)?.created).toBe(false);
  const other = issueProposal(f);
  await approveAsUser(f, other.id);
  const otherId = Number(getActionProposal(f.db, other.id)!.actions[0]!.result!.id);
  f.db.sqlite.run("update issues set status='in_progress' where id=?", [otherId]);
  expect(enqueueIssueStartReaction(f.db, otherId)?.created).toBe(false);
  let sent = 0;
  const result = await dispatchSourcePluginOutbox({ db: f.db, send: async (source, request) => {
    expect(source).toBe("dingtalk");
    expect(request).toMatchObject({ reaction: "OK", text: "", reply_target: { conversationId: "chat-a", messageId: "a2" } });
    sent++;
    return { kind: "sent", providerMessageRef: "" };
  } });
  expect([result.sent, sent]).toEqual([1, 1]);
});

test("群聊只回应原请求，跳过本人、缺消息 ID、已排除会话和伪造的来源", async () => {
  const f = await fixture("group-x");
  f.db.sqlite.run("update issues set status='in_progress' where id=?", [f.issueId]);
  const run = () => enqueueIssueStartReaction(f.db, f.issueId);
  f.db.sqlite.run("update external_events set is_self=1 where id=?", [f.ids.g1!]);
  expect(run()).toBeUndefined();
  f.db.sqlite.run("update external_events set is_self=0, raw_json=json_set(raw_json,'$.hints.event_id_only',json('true')) where id=?", [f.ids.g1!]);
  expect(run()).toBeUndefined();
  f.db.sqlite.run("update external_events set raw_json=json_remove(raw_json,'$.hints.event_id_only') where id=?", [f.ids.g1!]);
  f.db.sqlite.run("update inbox_chats set tier_override='excluded' where id=?", [f.chats["group-x"]!]);
  expect(run()).toBeUndefined();
  f.db.sqlite.run("update inbox_chats set tier_override='' where id=?", [f.chats["group-x"]!]);
  expect(JSON.parse(run()!.record.payload_json).payload.reply_target).toEqual({ conversationId: "group-x", messageId: "g1" });
  f.db.sqlite.run("update issues set source_excerpt='proposal:missing' where id=?", [f.issueId]);
  expect(run()).toBeUndefined();
});

test("按分拣技能派活也核对执行回执；多个发言人时跳过", async () => {
  const f = await fixture();
  const action = createPiAction(f.db, { id: "skill-action", action_type: "skill.run", status: "completed", payload_json: JSON.stringify({ proposal_id: f.proposal.id }) });
  const skill = { ...f.proposal.actions[0]!, type: "skill.run", payload: { skill_key: "demo/deploy" },
    evidence_refs: [`external_event:${f.ids.a1}`, `external_event:${f.ids.a2}`],
    execution_status: "completed", pi_action_id: action.id, result: { issues: [{ issue_id: f.issueId }] } };
  updateActionProposalActions(f.db, f.proposal.id, [skill]);
  f.db.sqlite.run("update issues set status='in_progress', source_excerpt=? where id=?", [`skill_run:${action.id}`, f.issueId]);
  f.db.sqlite.run("update external_events set sender_key='other' where id=?", [f.ids.a2!]);
  expect(enqueueIssueStartReaction(f.db, f.issueId)).toBeUndefined();
  f.db.sqlite.run("update external_events set is_self=1 where id=?", [f.ids.a2!]);
  const row = enqueueIssueStartReaction(f.db, f.issueId)!.record;
  expect(JSON.parse(row.payload_json).payload.reply_target).toEqual({ conversationId: "chat-a", messageId: "a1" });
});

test("网页选项目并创建（改了再建）后补挂来源，开工同样贴钉钉 OK 表情", async () => {
  const f = await setup();
  insertSourcePlugin(f.db, { id: "dingtalk", plugin_id: "dingtalk", origin: "catalog", settings: {}, version: "0.5.8" });
  updateSourcePlugin(f.db, "dingtalk", { enabled: true });
  const proposal = issueProposal(f, "", "chat-a");
  const now = new Date().toISOString();
  const manualId = Number(f.db.sqlite.run(
    "insert into issues(project_id,title,description,status,created_at,updated_at) values(?,?,?,?,?,?)",
    ["demo-project", "手动选项目创建的任务", "desc", "todo", now, now]
  ).lastInsertRowid);
  await resolveProposalDecision(f.context, proposal.id, "reject", {
    actor: "user", reason_code: "edited", project_id: "demo-project", work_id: `xw:work:issues:${manualId}`
  });
  f.db.sqlite.run("update issues set status='in_progress' where id=?", [manualId]);
  const queued = enqueueIssueStartReaction(f.db, manualId);
  expect(queued?.created).toBe(true);
  expect(JSON.parse(queued!.record.payload_json).payload.reply_target).toEqual({ conversationId: "chat-a", messageId: "a2" });
});
