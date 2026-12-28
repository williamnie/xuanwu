import { expect, test } from "bun:test";
import { insertProject, insertIssue, useTestDatabase } from "../../testing/harness.ts";
import { at, say } from "../../testing/matterChat.ts";
import { claimNextIssue } from "../../db/repositories/issueQueue.ts";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { saveStandingInstruction } from "../../db/repositories/pi/standingInstructions.ts";
import { approveActionProposal, listActionProposals, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { buildIssueCompletionCard } from "../../domain/acceptance/completionCard.ts";
import { writeInboxAutonomySettings } from "../actions/inboxAutonomySettings.ts";
import { buildIssuePrompt } from "../../runner/projectLoop.ts";
import { createMatter, getMatter, linkEntity } from "../matters/matterStore.ts";
import { buildTriageJob } from "./inboxScheduler.ts";
import { runInboxTriage } from "./triageRunner.ts";

const open = useTestDatabase("awaited-issue-");

async function scenario(options: { standing?: boolean; waiting?: boolean; sender?: string; risk?: string; openRun?: boolean; disabled?: boolean; cap?: number; text?: string; logs?: boolean; split?: boolean } = {}) {
  const db = await open();
  insertProject(db, "demo", { provider: "codex" });
  const first = say(db, "first", 0, "alice", "帮我把 abc1234 部署到 Dev");
  const chat = () => getInboxChat(db, first.inboxChatId)!;
  const wakes: number[] = [];
  const additional: unknown[] = [];
  const triage = (event: number, sec: number, title: string, extra = {}) => runInboxTriage(db, buildTriageJob(db, chat(), at(sec)), new AbortController().signal, {
    onIssueResumed: issue => { wakes.push(issue.issueId); }, now: () => at(sec), rules: { compiled: "", hash: "" },
    model: async () => ({ output: { decisions: [{ event_refs: [`e${event}`], conclusion: "triage_issue", risk: "low", confidence: 0.95,
      reason: title, issue: { title, body: title, project_id: "demo", project_confidence: 1 }, ...extra }, ...additional], summary: title } })
  });
  await triage(first.eventId, 2, "部署到 Dev");
  const proposal = listActionProposals(db)[0]!;
  const id = insertIssue(db, { title: options.logs ? "排查播放器黑屏" : "部署到 Dev", description: options.logs ? "核对播放器日志" : "部署 abc1234 到 Dev", attempt_count: 1 });
  db.sqlite.run(`insert into issue_runs(id,issue_id,attempt,status,started_at,ended_at,exit_reason)
    values ('initial',?,1,'triage',?,?,'status_changed')`, [id, at(3).toISOString(), options.openRun ? "" : at(4).toISOString()]);
  approveActionProposal(db, proposal.id, "user:mobile");
  updateActionProposalActions(db, proposal.id, proposal.actions.map(action => ({ ...action, result: { id } })));
  const matter = createMatter(db, { title: "部署到 Dev", originKind: "inbox_proposal", projectId: "demo",
    status: options.waiting === false ? "in_progress" : "waiting_others", now: at(5) });
  db.sqlite.run("update matters set waiting_person_key='demo-im:alice' where id=?", [matter.id]);
  linkEntity(db, { matterId: matter.id, entityType: "external_event", entityId: first.eventId, role: "context" });
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: id, role: "execution" });
  if (options.standing) saveStandingInstruction(db, { person_key: "demo-im:alice", person_name: "alice", message_kind: "deliver",
    project_id: "demo", action_label: "部署到 Dev", mode: "auto", user_words: "以后直接做" }, "user:web", at(6));
  writeInboxAutonomySettings(db, { enabled: !options.disabled, daily_cap: options.cap ?? null });
  const next = say(db, "next", 7, options.sender ?? "alice", options.text ?? "推到 codex/new-page 了，提交 def5678，帮我部署到 Dev");
  if (options.split) {
    const other = say(db, "more", 8, "alice", "还有 codex/second，两个一起部署到 Dev");
    additional.push({ event_refs: [`e${other.eventId}`], conclusion: "triage_issue", risk: "low", confidence: 1,
      reason: "还有一个分支", matter: { ref: "m1" }, issue: { title: "部署到 Dev", body: "第二个分支一起上", project_id: "demo", project_confidence: 1 } });
  }
  const replay = buildTriageJob(db, chat(), at(8));
  const result = await triage(next.eventId, 8, "部署 def5678 到 Dev，替代 abc1234", { matter: { ref: "m1" }, risk: options.risk ?? "low",
    ...(options.logs ? { issue: { title: "排查播放器黑屏", body: "按补充的错误码复查播放器" } } : {}),
    withdraw: [{ ref: "o1", reason: "新版替代旧版" }] });
  expect(result.status).toBe("applied");
  return { db, id, matter, next, wakes, replay, triage };
}

for (const standing of [true, false]) test(`等待的材料到齐后原单再次执行，保留 Run 和原文，强设定=${standing}`, async () => {
  const { db, id, matter, next, wakes, replay } = await scenario({ standing });
  expect(wakes).toEqual([id]);
  const repeated = await runInboxTriage(db, replay, new AbortController().signal, {
    model: async () => ({ output: { decisions: [{ event_refs: [`e${next.eventId}`], conclusion: "triage_issue", risk: "low",
      confidence: 1, reason: "补充", matter: { ref: "m1" }, issue: { title: "部署", body: "新版", project_id: "demo", project_confidence: 1 } }], summary: "补充" } }),
    now: () => at(9), rules: { compiled: "", hash: "" }
  });
  expect(repeated.status).toBe("failed");
  expect(getIssue(db, id)).toMatchObject({ status: "todo", description: "部署 abc1234 到 Dev" });
  expect(getMatter(db, matter.id)?.status).toBe("in_progress");
  expect(listActionProposals(db)).toHaveLength(1);
  expect(db.sqlite.query("select id from attention_inbox_items where primary_intent='precedent_ask'").all()).toEqual([]);
  expect(db.sqlite.query("select id from pi_action_events where event_type='inbox.withdrawn'").all()).toEqual([]);
  const events = listIssueEvents(db, id, { types: ["issue.inbox_followup.v1"] });
  expect(events).toHaveLength(1);
  expect(JSON.parse(events[0]!.payload)).toMatchObject({ event_ids: [next.eventId], matter_id: matter.id });
  const claimed = claimNextIssue(db, "demo")!;
  expect(claimed).toMatchObject({ id, attempt_count: 2 });
  expect(listIssueRuns(db, id).map(run => run.attempt)).toEqual([1, 2]);
  const prompt = buildIssuePrompt(getProject(db, "demo")!, claimed, db);
  expect(prompt).toContain("def5678");
  expect(prompt).toContain("替代 abc1234");
  expect(prompt).toContain("codex/new-page");
  db.sqlite.run("update issue_runs set ended_at=?, status='completed' where issue_id=? and attempt=2", [new Date().toISOString(), id]);
  expect((await buildIssueCompletionCard(db, id)).issue.goal).toContain("替代 abc1234");
});

test("普通暂停、其他人回复、高风险或还有未结束的 Run 均不自动重启", async () => {
  for (const options of [{ waiting: false }, { sender: "bob" }, { risk: "high" }, { openRun: true },
    { standing: true, cap: 0 }, { standing: true, disabled: true }, { text: "先别部署，还要改" }]) {
    const { db, id } = await scenario(options);
    expect(getIssue(db, id)?.status).toBe("triage");
    expect(listActionProposals(db)).toHaveLength(1);
  }
});

test("非部署任务等到错误码，沿用唯一原单的项目", async () => {
  const { db, id, wakes } = await scenario({ logs: true, text: "补一下，播放器的错误码是 PLAYER-4102" });
  expect(wakes).toEqual([id]);
  const claimed = claimNextIssue(db, "demo")!;
  expect(claimed.id).toBe(id);
  expect(buildIssuePrompt(getProject(db, "demo")!, claimed, db)).toContain("PLAYER-4102");
});

test("恢复排队后、领取前收到的第二批更正，进入下一次执行和验收，不改原描述", async () => {
  const { db, id, wakes, triage } = await scenario({ logs: true, text: "补一下，播放器的错误码是 PLAYER-4102" });
  const correction = say(db, "correction", 10, "alice", "写错了，改查 PLAYER-6228");
  expect((await triage(correction.eventId, 12, "排查播放器黑屏", { matter: { ref: "m1" } })).status).toBe("applied");
  expect(wakes).toEqual([id]);
  const claimed = claimNextIssue(db, "demo")!;
  expect(claimed).toMatchObject({ id, attempt_count: 2, description: "核对播放器日志" });
  const prompt = buildIssuePrompt(getProject(db, "demo")!, claimed, db);
  expect(prompt).toMatch(/PLAYER-4102[\s\S]*PLAYER-6228/);
  expect(buildIssuePrompt(getProject(db, "demo")!, { ...claimed, attempt_count: 1 }, db)).not.toContain("PLAYER-6228");
  db.sqlite.run("update issue_runs set ended_at=?, status='completed' where issue_id=? and attempt=2", [new Date().toISOString(), id]);
  expect((await buildIssueCompletionCard(db, id)).issue.goal).toContain("PLAYER-6228");
});

test("排队后收到高风险补充仍要确认，不夹进已获准的任务", async () => {
  const { db, triage } = await scenario({ logs: true, text: "播放器的错误码是 PLAYER-4102" });
  const later = say(db, "risky", 10, "alice", "另外要删除 PLAYER-9999 的记录");
  expect((await triage(later.eventId, 12, "删除播放器记录", { matter: { ref: "m1" }, risk: "high" })).status).toBe("applied");
  const prompt = buildIssuePrompt(getProject(db, "demo")!, claimNextIssue(db, "demo")!, db);
  expect(prompt).not.toContain("PLAYER-9999");
  expect(listActionProposals(db).some(item => item.status === "proposed" && item.evidence_refs.includes(`external_event:${later.eventId}`))).toBe(true);
});

test("同一批材料拆成两条分拣结论时只恢复一次，两条原话都传给执行者", async () => {
  const { db, id, wakes } = await scenario({ standing: true, split: true });
  expect(wakes).toEqual([id]);
  expect(db.sqlite.query("select id from attention_inbox_items where primary_intent='precedent_ask'").all()).toEqual([]);
  const prompt = buildIssuePrompt(getProject(db, "demo")!, claimNextIssue(db, "demo")!, db);
  expect(prompt).toContain("def5678");
  expect(prompt).toContain("codex/second");
});
