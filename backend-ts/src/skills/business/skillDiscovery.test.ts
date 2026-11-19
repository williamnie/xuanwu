// ADR-XW-0101 第 3 节：每 2 天总结候选技能。全部为构造数据，模型为假模型。
import { describe, expect, test } from "bun:test";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { autonomyFixture, SOURCE, type AutonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import type { TriageModel, TriageModelRequest } from "../../pi/inbox/triageRunner.ts";
import { listSkillCandidates } from "./skillCandidates.ts";
import { collectDiscoveryInput } from "./skillDiscoveryData.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { readSkillDiscoverySettings, runSkillDiscovery, skillDiscoveryDue } from "./skillDiscovery.ts";

const setup = autonomyFixture("xuanwu-skill-discovery-");
const GROUP = `person:${SOURCE}:u-alice`;
const SKILL_MD = "---\nname: weekly-report-reminder\ndescription: Alice 请我提醒交周报时建提醒并简短确认\n---\n建提醒，回复「好的，到点提醒」。\n";

function handled(f: AutonomyFixture, event: "a1" | "a2", at = new Date()) {
  createInboxDecision(f.db, { triage_run_id: 0, inbox_chat_id: f.chats["chat-a"]!, conclusion: "ignore", reason: "self_handled", event_ids: [f.ids[event]!] }, at);
}

function fakeModel(group = GROUP): TriageModel & { calls: TriageModelRequest[] } {
  const calls: TriageModelRequest[] = [];
  const model = (async (request: TriageModelRequest) => {
    calls.push(request);
    return { output: { candidates: [{ group, skill_id: "weekly-report-reminder", skill_md: SKILL_MD, actions_json: "", reason: "Alice 两次请我提醒交周报，我都自己处理了" }], revisions: [] } };
  }) as TriageModel & { calls: TriageModelRequest[] };
  model.calls = calls;
  return model;
}

describe("skill discovery", () => {
  test("needs two handled requests from the same person before asking the model", async () => {
    const f = await setup();
    handled(f, "a1");
    const model = fakeModel();
    expect(await runSkillDiscovery(f.db, model)).toMatchObject({ status: "nothing", groups: 0 });
    expect(model.calls).toHaveLength(0);
    handled(f, "a2");
    expect(collectDiscoveryInput(f.db).groups).toMatchObject([{ key: GROUP, sender_label: "u-alice-name", items: [{ handled: "用户自己处理了" }, {}] }]);
    const result = await runSkillDiscovery(f.db, model);
    expect(result).toMatchObject({ status: "proposed", groups: 1 });
    expect(model.calls[0]!.userPrompt).toContain("明早九点提醒我交周报");
    expect(listSkillCandidates(f.db)).toMatchObject([{ skill_id: "weekly-report-reminder", origin: "discovery", pattern_key: GROUP, status: "draft" }]);
  });

  test("a pending or deleted pattern is not proposed again until new evidence arrives; unknown groups are refused", async () => {
    const f = await setup();
    handled(f, "a1");
    handled(f, "a2");
    await runSkillDiscovery(f.db, fakeModel());
    expect((await runSkillDiscovery(f.db, fakeModel())).rejected[0]).toContain("等新依据");
    const [candidate] = listSkillCandidates(f.db);
    rejectActionProposal(f.db, candidate!.proposal_id, "owner", "不需要");
    expect((await runSkillDiscovery(f.db, fakeModel())).candidate_ids).toHaveLength(0);
    const later = new Date(Date.now() + 60_000);
    handled(f, "a1", later);
    handled(f, "a2", later);
    expect((await runSkillDiscovery(f.db, fakeModel(), new Date(later.getTime() + 1000))).candidate_ids).toHaveLength(1);
    expect((await runSkillDiscovery(f.db, fakeModel("chat:999"), new Date(later.getTime() + 2000))).rejected[0]).toContain("未知分组");
  });

  test("runs every two days by default and records the last run", async () => {
    const f = await setup();
    const now = new Date("2026-11-18T08:00:00.000Z");
    expect(skillDiscoveryDue(f.db, now)).toBe(true);
    await runSkillDiscovery(f.db, fakeModel(), now);
    expect(readSkillDiscoverySettings(f.db)).toMatchObject({ enabled: true, interval_days: 2, last_run_at: now.toISOString() });
    expect(skillDiscoveryDue(f.db, new Date(now.getTime() + 47 * 3600_000))).toBe(false);
    expect(skillDiscoveryDue(f.db, new Date(now.getTime() + 48 * 3600_000))).toBe(true);
    const response = await f.call("/api/pi/skill-candidates/settings", { method: "PUT", json: { enabled: false } });
    expect(response.body).toMatchObject({ enabled: false });
    expect(skillDiscoveryDue(f.db, new Date(now.getTime() + 96 * 3600_000))).toBe(false);
  });

  test("manual discovery returns at once and runs in the background", async () => {
    const f = await setup();
    const response = await f.call("/api/pi/skill-candidates/discover", { method: "POST", json: {} });
    expect([202, 409]).toContain(response.status);
    expect((await f.call("/api/pi/skill-candidates/discover", { method: "POST", json: {}, headers: { "x-xuanwu-managed-execution": "1" } })).status).toBe(403);
  });

  test("lists the issues handed to coding agents in the window, so skills can learn to dispatch them", async () => {
    const f = await setup();
    const issue = createIssue(f.db, { project_id: "demo-project", title: "部署 codex/landing 到 Dev", description: "合并已确认的提交到 app-dev 并部署", status: "triage" });
    const cancelled = createIssue(f.db, { project_id: "demo-project", title: "作废的任务", status: "cancelled" });
    const input = collectDiscoveryInput(f.db);
    expect(input.issues.map((item) => item.issue_id)).toContain(issue.id);
    expect(input.issues.map((item) => item.issue_id)).not.toContain(cancelled.id);
    expect(input.issues.find((item) => item.issue_id === issue.id)).toMatchObject({ project_id: "demo-project", title: "部署 codex/landing 到 Dev" });
  });
});
