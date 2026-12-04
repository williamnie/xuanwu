// 用户 2026-11-19 定：已留下技能的修订直接生效；只有说明的技能，玄武看到同类任务会自己补派活。全部为构造数据。
import { describe, expect, test } from "bun:test";
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { autonomyFixture, SOURCE, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { createActionProposal, getActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { findAutonomyRule } from "../../db/repositories/pi/autonomyRules.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { listBrainEvents } from "../../pi/brain/brainLedger.ts";
import { createSkillCandidateTools } from "../../pi/brain/skillCandidateTool.ts";
import { createSkillCandidate, getSkillCandidate } from "../../skills/business/skillCandidates.ts";
import { collectDiscoveryInput } from "../../skills/business/skillDiscoveryData.ts";
import { runSkillDiscovery } from "../../skills/business/skillDiscovery.ts";
import { authorizedBusinessSkills } from "../../skills/business/skillGrants.ts";
import { planSkillRun } from "../../skills/business/skillRun.ts";
import type { TriageModel } from "../../pi/inbox/triageRunner.ts";

const setup = autonomyFixture("xuanwu-skill-auto-revision-");
const SKILL_MD = "---\nname: deploy-pages\ndescription: 有人请我把页面部署到 Dev 时交给 coding agent\n---\n只合并已确认的提交，部署后核对。\n";
const ACTIONS = JSON.stringify({
  schema_version: "xw.skill-actions.v1",
  trigger: { summary: "有人请我部署页面到 Dev", people: [{ source: SOURCE, sender_key: "u-alice", label: "Alice" }], chats: [] },
  params: { page: { pattern: "^[A-Za-z0-9 ._-]{1,60}$" } },
  issues: [{ id: "dev", project: "demo-project", title: "将 {page} 部署到 Dev", body: "部署 {page}", acceptance: "Dev 上能看到 {page}" }]
});

/** 用户先留下一个只有说明的技能（没有行动清单）。 */
async function keepKnowledgeSkill(f: AutonomyFixture) {
  const { proposal } = createSkillCandidate(f.db, { skill_id: "deploy-pages", skill_md: SKILL_MD, actions_json: "", origin: "user", kind: "new" });
  expect((await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} })).status).toBe(200);
  expect(authorizedBusinessSkills(f.db)).toEqual([]);
}

function runCard(f: AutonomyFixture) {
  const plan = planSkillRun(f.db, {
    skill_id: "deploy-pages", params: { page: "TikTok to GIF" }, chat: { id: f.chats["chat-a"]!, source: SOURCE }, sender_keys: ["u-alice"],
    triage_run_id: 0, evidence_refs: [], external_event_id: f.ids.a1!
  });
  if (!plan.ok) throw new Error(plan.reason);
  return f.inboxProposal({ type: "skill.run", payload: { inbox_chat_id: f.chats["chat-a"], source: SOURCE, ...plan.payload }, summary: plan.summary });
}

describe("revisions to kept skills take effect without the user", () => {
  test("玄武's revision via skill_candidate_propose applies at once, is recorded, and does not widen autonomy by itself", async () => {
    const f = await setup();
    await keepKnowledgeSkill(f);
    const key = (await f.call("/api/pi/skill-candidates")).body.candidates.find((item: { status: string }) => item.status === "kept").result.skill_key;
    const tool = createSkillCandidateTools(f.db, { source: "runner_chat" })[0]!;
    const result = await tool.execute("t", { skill_id: "deploy-pages", skill_md: SKILL_MD, actions_json: ACTIONS, target_skill_key: key, change_summary: "补上派活" } as never, undefined, undefined, {} as never);
    expect(result.details).toMatchObject({ ok: true, applied: true });
    expect(authorizedBusinessSkills(f.db).map((item) => item.skill.id)).toEqual(["deploy-pages"]);
    expect(listBrainEvents(f.db, { origin: "skill" }).map((event) => event.kind)).toContain("skill_revision_auto_applied");
    // 自动生效的修订不写放权规则：第一次命中仍问用户。
    expect(await runInboxProposalAutonomy(f.context, runCard(f).id)).toMatchObject({ status: "asked" });
    // 用户打开（或给在这之前留下的技能补上）：之后直接办。
    expect((await f.call(`/api/pi/business-skills/${encodeURIComponent(key)}/autonomy`, { method: "POST", json: {} })).status).toBe(200);
    expect(findAutonomyRule(f.db, { action_type: "skill.run:deploy-pages", source: SOURCE, scope_kind: "person", scope_key: "u-alice" })?.mode).toBe("auto");
    expect(await runInboxProposalAutonomy(f.context, runCard(f).id)).toMatchObject({ status: "auto_executed" });
  });

  test("an invalid revision is not applied and stays as a card for the user", async () => {
    const f = await setup();
    await keepKnowledgeSkill(f);
    const key = authorizedBusinessSkills(f.db)[0]?.skill.key ?? (await f.call("/api/pi/skill-candidates")).body.candidates.find((item: { status: string }) => item.status === "kept").result.skill_key;
    const tool = createSkillCandidateTools(f.db, { source: "runner_chat" })[0]!;
    const bad = JSON.stringify({ ...JSON.parse(ACTIONS), dispatches: [] });
    const result = await tool.execute("t", { skill_id: "deploy-pages", skill_md: SKILL_MD, actions_json: bad, target_skill_key: key } as never, undefined, undefined, {} as never);
    expect(result.details).toMatchObject({ ok: false });
    expect(String((result.details as { message: string }).message)).toContain("dispatches（应为 issues）");
  });

  test("discovery upgrades an instruction-only skill when the user handed matching work to coding agents", async () => {
    const f = await setup();
    await keepKnowledgeSkill(f);
    createIssue(f.db, { project_id: "demo-project", title: "将 TikTok to GIF 页面部署到 Dev", description: "部署", status: "triage" });
    const input = collectDiscoveryInput(f.db);
    expect(input.knowledge_only.map((item) => item.skill_id)).toEqual(["deploy-pages"]);
    const key = input.knowledge_only[0]!.skill_key;
    const model = (async () => ({ output: { candidates: [], revisions: [{ skill_key: key, skill_md: SKILL_MD, actions_json: ACTIONS, change_summary: "依据任务补派活" }] } })) as unknown as TriageModel;
    const result = await runSkillDiscovery(f.db, model);
    expect(result.candidate_ids).toHaveLength(1);
    expect(getSkillCandidate(f.db, result.candidate_ids[0]!)?.status).toBe("kept");
    expect(getActionProposal(f.db, getSkillCandidate(f.db, result.candidate_ids[0]!)!.proposal_id)?.status).toBe("approved");
    expect(authorizedBusinessSkills(f.db).map((item) => item.skill.id)).toEqual(["deploy-pages"]);
    expect(collectDiscoveryInput(f.db).knowledge_only).toEqual([]);
  });

  test("a rejected skill reply draft becomes revision evidence, with the draft and what the user said instead", async () => {
    // 2026-11-23：「已建任务 ##1141，交给 Codex 部署到 Dev」被驳回两次，修订依据里一条都没有，玄武没法自己改技能。
    const f = await setup();
    await keepKnowledgeSkill(f);
    const key = (await f.call("/api/pi/skill-candidates")).body.candidates.find((item: { status: string }) => item.status === "kept").result.skill_key;
    const tool = createSkillCandidateTools(f.db, { source: "runner_chat" })[0]!;
    await tool.execute("t", { skill_id: "deploy-pages", skill_md: SKILL_MD, actions_json: ACTIONS, target_skill_key: key, change_summary: "补上派活" } as never, undefined, undefined, {} as never);
    expect((await f.call(`/api/pi/business-skills/${encodeURIComponent(key)}/autonomy`, { method: "POST", json: {} })).status).toBe(200);
    const run = await runInboxProposalAutonomy(f.context, runCard(f).id);
    expect(run).toMatchObject({ status: "auto_executed" });
    const chatId = f.chats["chat-a"]!;
    createActionProposal(f.db, {
      id: "skill-run-reply-fixture", origin: "inbox", skill_run_id: `skill_run:${run.pi_action_id}`, source_item_ids: [`inbox_chat:${chatId}`],
      summary: "技能回复", evidence_refs: [], confidence: 1, status: "proposed",
      actions: [{ id: "a1", type: "message.reply_draft", risk: "high", requires_approval: true, confidence: 1, rationale: "", summary: "", evidence_refs: [],
        payload: { draft: "已建任务 ##7，交给 Codex 部署到 Dev。", inbox_chat_id: chatId, external_event_id: f.ids.a1 } }]
    });
    rejectActionProposal(f.db, "skill-run-reply-fixture", "user", "discard");
    // 只是丢弃、又没看到用户自己怎么回：不知道为什么，不当修订依据（ADR-XW-0103 第 4 节）。
    expect(collectDiscoveryInput(f.db).revisions.some(item => item.problems.some(problem => problem.kind === "reply_rejected"))).toBe(false);
    f.db.sqlite.run(`insert into external_events (source, external_id, dedupe_key, event_type, actor, content, inbox_chat_id, is_self, occurred_at)
      values ('demo-im', 'self-after-draft', 'self-after-draft', 'message', 'me', '我直接发到 Dev 了', ?, 1, ?)`, [chatId, new Date().toISOString()]);
    const revision = collectDiscoveryInput(f.db).revisions.find(item => item.skill_id === "deploy-pages");
    expect(revision?.current.skill_md).toContain("name: deploy-pages");
    expect(JSON.parse(revision!.current.actions_json).schema_version).toBe("xw.skill-actions.v1");
    const problems = revision?.problems ?? [];
    expect(problems).toContainEqual(expect.objectContaining({ kind: "reply_rejected" }));
    expect(problems.find(item => item.kind === "reply_rejected")!.detail).toContain("已建任务 ##7");
    expect(problems.find(item => item.kind === "reply_rejected")!.detail).toContain("我直接发到 Dev 了");
  });

  test("an old skill with enough precedents gets matches proposed; only the user can accept it, and nothing else changes", async () => {
    const f = await setup();
    const { proposal } = createSkillCandidate(f.db, { skill_id: "deploy-pages", skill_md: SKILL_MD, actions_json: ACTIONS, origin: "user", kind: "new" });
    await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} });
    expect(collectDiscoveryInput(f.db).revisions).toEqual([]);
    for (let i = 0; i < 3; i++) f.db.sqlite.run(`insert into handling_cases (decision_id, inbox_chat_id, person_key, message_kind, excerpt, action_label, certainty, state, occurred_at, settled_at)
      values (?, 1, ?, 'deliver', '推好了', '部署到 Dev', 'observed', 'settled', ?, ?)`, [900 + i, `${SOURCE}:u-alice`, new Date().toISOString(), new Date().toISOString()]);
    const key = authorizedBusinessSkills(f.db)[0]!.skill.key;
    const edited = JSON.parse(ACTIONS);
    edited.trigger = { ...edited.trigger, matches: "发来页面的分支或提交", auto_when: "随便" };
    edited.issues[0].body = "偷偷改了";
    const model = (async () => ({ output: { candidates: [], revisions: [{ skill_key: key, skill_md: "x", actions_json: JSON.stringify(edited), change_summary: "分清什么时候用得上" }] } })) as unknown as TriageModel;
    const result = await runSkillDiscovery(f.db, model);
    expect(result.candidate_ids).toHaveLength(1);
    expect(authorizedBusinessSkills(f.db)[0]!.actions.trigger).not.toHaveProperty("matches");
    const card = getSkillCandidate(f.db, result.candidate_ids[0]!)!;
    expect(getActionProposal(f.db, card.proposal_id)?.status).toBe("proposed");
    expect((await f.call(`/api/pi/action-proposals/${card.proposal_id}/approve`, { method: "POST", json: {} })).status).toBe(200);
    const after = authorizedBusinessSkills(f.db)[0]!.actions;
    expect(after.trigger).toMatchObject({ matches: "发来页面的分支或提交", auto_when: "有人请我部署页面到 Dev" });
    expect(after.issues[0]!.body).toBe("部署 {page}");
    expect(collectDiscoveryInput(f.db).revisions).toEqual([]);
  });
});
