// ADR-XW-0101 端到端：候选技能留下 → 分拣按技能出卡 → L1 批准执行出回复草稿 → 连续 3 次提示放开 → L2 自动 → 失败回到 L1。
// 全部为构造数据；命令只用 echo / false。
import { describe, expect, test } from "bun:test";
import { getActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { findAutonomyRule } from "../../db/repositories/pi/autonomyRules.ts";
import { listAttentionInboxItems } from "../../db/repositories/intakeRuns.ts";
import { applyProposalRevision } from "../../app/reviseProposal.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { listBrainEvents } from "../../pi/brain/brainLedger.ts";
import { INBOX_AUTONOMY_SUGGESTION_INTENT } from "../../pi/actions/inboxAutonomyRecords.ts";
import { buildTriageContext } from "../../pi/inbox/triageContext.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxChatMessages } from "../../db/repositories/inbox/inboxEvents.ts";
import { createSkillCandidate, getSkillCandidate, listSkillCandidates } from "../../skills/business/skillCandidates.ts";
import { planSkillRun } from "../../skills/business/skillRun.ts";
import { authorizedBusinessSkills } from "../../skills/business/skillGrants.ts";
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { settleCandidateRevision } from "../../skills/business/skillCandidateRevision.ts";
import { createRouter } from "../router.ts";
import { registerPiSkillCandidateRoutes } from "./piSkillCandidatesApi.ts";
import { buildTriageJob } from "../../pi/inbox/inboxScheduler.ts";
import { runInboxTriage, type TriageModel } from "../../pi/inbox/triageRunner.ts";
import { listInboxDecisions } from "../../db/repositories/inbox/inboxDecisions.ts";
import { autonomyFixture, SOURCE, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";

const setup = autonomyFixture("xuanwu-skill-business-");
const SKILL_MD = "---\nname: deploy-order\ndescription: 有人请我上线 order-service 时按固定步骤发布并回复版本号\n---\n先确认环境，再发布，最后告诉对方版本号。\n";
const actions = (command: string[]) => JSON.stringify({
  schema_version: "xw.skill-actions.v1",
  trigger: { summary: "有人请我上线服务", people: [{ source: SOURCE, sender_key: "u-alice", label: "Alice" }], chats: [] },
  params: { service: { enum: ["order-service"] }, env: { pattern: "^(staging|prod)$" } },
  commands: [{ id: "deploy", argv: command, cwd: "~" }],
  replies: [{ id: "done", to: "requester", template: "{service} 已上线到 {env}，版本 {output.version}" }],
  limits: { on_duty_only: false }
});
const OK = ["echo", "{\"version\":\"9.9\"}"];

async function adopt(f: AutonomyFixture, actionsJson = actions(OK), kind: "new" | "revision" = "new") {
  const target = kind === "revision" ? authorizedBusinessSkills(f.db)[0]!.skill.key : undefined;
  const { candidate, proposal } = createSkillCandidate(f.db, { skill_id: "deploy-order", skill_md: SKILL_MD, actions_json: actionsJson, origin: kind === "revision" ? "revision" : "user", kind, target_skill_key: target });
  const response = await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} });
  expect(response.status).toBe(200);
  expect(getSkillCandidate(f.db, candidate.id)?.status).toBe("kept");
  return candidate;
}

function skillRunProposal(f: AutonomyFixture, params: Record<string, string> = { service: "order-service", env: "prod" }) {
  const plan = planSkillRun(f.db, {
    skill_id: "deploy-order", params, chat: { id: f.chats["chat-a"]!, source: SOURCE }, sender_keys: ["u-alice"],
    triage_run_id: 0, evidence_refs: [`external_event:${f.ids.a1}`], external_event_id: f.ids.a1!
  });
  if (!plan.ok) throw new Error(plan.reason);
  return f.inboxProposal({ type: "skill.run", payload: { inbox_chat_id: f.chats["chat-a"], source: SOURCE, ...plan.payload }, summary: plan.summary });
}

/** 只注册候选技能路由，并注入改写用的假模型。 */
function setSkillRevisionModel(f: AutonomyFixture, model: TriageModel) {
  const router = createRouter();
  registerPiSkillCandidateRoutes(router, { database: f.db, skillRevisionModel: model });
  f.call = async (path, init = {}) => {
    const response = await router.handle(new Request(`http://127.0.0.1:3008${path}`, {
      ...init, body: init.json === undefined ? init.body : JSON.stringify(init.json),
      headers: { "content-type": "application/json", "x-runner-actor": "owner", ...(init.headers ?? {}) }
    }));
    const text = await response.text();
    return { status: response.status, body: text === "" ? null : JSON.parse(text) };
  };
}

function replyDrafts(f: AutonomyFixture) {
  return listActionProposals(f.db, { status: "proposed" }).filter((item) => item.id.startsWith("skill-run-reply-"));
}

describe("ADR-XW-0101 business skills", () => {
  test("adopting a candidate installs an instance skill and grants exactly that revision", async () => {
    const f = await setup();
    await adopt(f);
    const [skill] = authorizedBusinessSkills(f.db);
    expect(skill).toMatchObject({ skill: { id: "deploy-order", scope: "instance", enabled: true } });
    const listed = await f.call("/api/pi/business-skills");
    expect(listed.body.skills[0]).toMatchObject({ id: "deploy-order", trigger: { summary: "有人请我上线服务" } });
    expect(listSkillCandidates(f.db)[0]).toMatchObject({ status: "kept", origin: "user" });
  });

  test("the host rejects other senders, other chats and unsafe parameters", async () => {
    const f = await setup();
    await adopt(f);
    const base = { skill_id: "deploy-order", triage_run_id: 0, evidence_refs: [], external_event_id: 0 };
    expect(planSkillRun(f.db, { ...base, params: { service: "order-service", env: "prod" }, chat: { id: f.chats["group-x"]!, source: SOURCE }, sender_keys: ["u-bob"] }))
      .toMatchObject({ ok: false, reason: "skill_trigger_mismatch:deploy-order" });
    expect(planSkillRun(f.db, { ...base, params: { service: "order-service", env: "prod;reboot" }, chat: { id: f.chats["chat-a"]!, source: SOURCE }, sender_keys: ["u-alice"] }))
      .toMatchObject({ ok: false });
    expect(planSkillRun(f.db, { ...base, skill_id: "unknown", params: {}, chat: { id: f.chats["chat-a"]!, source: SOURCE }, sender_keys: ["u-alice"] }))
      .toMatchObject({ ok: false, reason: "skill_not_authorized:unknown" });
    // 分拣上下文只给在触发范围内的会话列出这个技能。
    const empty = buildTriageContext(f.db, { chat: getInboxChat(f.db, f.chats["chat-a"]!)!, events: [], pendingEventIds: [] });
    expect(empty.text).not.toContain("可用技能");
    const events = listInboxChatMessages(f.db, f.chats["chat-a"]!);
    const withAlice = buildTriageContext(f.db, { chat: getInboxChat(f.db, f.chats["chat-a"]!)!, events, pendingEventIds: events.map((event) => event.id) });
    expect(withAlice.text).toContain("- deploy-order：有人请我上线服务。参数：service=order-service；env=^(staging|prod)$");
    const groupEvents = listInboxChatMessages(f.db, f.chats["group-x"]!);
    const group = buildTriageContext(f.db, { chat: getInboxChat(f.db, f.chats["group-x"]!)!, events: groupEvents, pendingEventIds: groupEvents.map((event) => event.id) });
    expect(group.text).not.toContain("可用技能");
  });

  test("L1 (after the user turns the rule back to ask) asks, runs on approval, leaves the reply as a draft; three approvals suggest L2", async () => {
    const f = await setup();
    await adopt(f);
    // 用户 2026-11-19 定：留下即自动（L2）。用户在设置里改回「问」后，L1 与「连续 3 次提示放开」照旧。
    const personRule = findAutonomyRule(f.db, { action_type: "skill.run:deploy-order", source: SOURCE, scope_kind: "person", scope_key: "u-alice" })!;
    expect(personRule.mode).toBe("auto");
    expect((await f.call(`/api/pi/autonomy/rules/${personRule.id}`, { method: "PATCH", json: { mode: "ask" } })).status).toBe(200);
    for (let round = 1; round <= 3; round++) {
      const proposal = skillRunProposal(f);
      expect(await runInboxProposalAutonomy(f.context, proposal.id)).toMatchObject({ status: "asked" });
      const approved = await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} });
      expect(approved.status).toBe(200);
      expect(getActionProposal(f.db, proposal.id)?.actions[0]).toMatchObject({ execution_status: "completed" });
    }
    const drafts = replyDrafts(f);
    expect(drafts).toHaveLength(3);
    expect(drafts[0]!.actions[0]).toMatchObject({ type: "message.reply_draft", payload: { draft: "order-service 已上线到 prod，版本 9.9" } });
    const suggestion = listAttentionInboxItems(f.db, {}).find((item) => item.primary_intent === INBOX_AUTONOMY_SUGGESTION_INTENT);
    expect(suggestion?.schema_item).toMatchObject({ action_type: "skill.run:deploy-order", streak: 3 });
    const card = projectAppFeed(f.db).page.items.find((item) => item.type === "card" && item.card.label === "要你定 · 按上次的做法");
    expect(card).toBeUndefined();
  });

  test("a kept skill is L2 from the start; a failing run reverts the rule to ask and is recorded", async () => {
    const f = await setup();
    await adopt(f);
    expect(await runInboxProposalAutonomy(f.context, skillRunProposal(f).id)).toMatchObject({ status: "auto_executed" });
    expect(replyDrafts(f)).toHaveLength(1);

    await adopt(f, actions(["false"]), "revision");
    const proposal = skillRunProposal(f);
    const failed = await runInboxProposalAutonomy(f.context, proposal.id);
    expect(failed.decision?.result).toBe("auto");
    const replay = await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} });
    expect(replay.body).toMatchObject({ status: "proposed", executions: [{ execution_status: "failed", pi_action_id: failed.pi_action_id }] });
    expect(findAutonomyRule(f.db, { action_type: "skill.run:deploy-order", source: SOURCE, scope_kind: "person", scope_key: "u-alice" })?.mode).toBe("ask");
    expect(listBrainEvents(f.db, { origin: "skill" }).map((event) => event.kind)).toEqual(expect.arrayContaining(["skill_run_failed", "skill_rule_reverted"]));
    expect(await runInboxProposalAutonomy(f.context, skillRunProposal(f).id)).toMatchObject({ status: "asked" });
  });

  test("a card planned before a revision cannot run the old commands", async () => {
    const f = await setup();
    await adopt(f);
    const stale = skillRunProposal(f);
    await adopt(f, actions(["echo", "{\"version\":\"10\"}"]), "revision");
    const response = await f.call(`/api/pi/action-proposals/${stale.id}/approve`, { method: "POST", json: {} });
    expect(JSON.stringify(response.body)).toContain("新版本");
    expect(replyDrafts(f)).toHaveLength(0);
  });

  test("discussing a candidate keeps it valid; invalid edits are refused; feed shows keep / change / delete", async () => {
    const f = await setup();
    const { proposal } = createSkillCandidate(f.db, { skill_id: "deploy-order", skill_md: SKILL_MD, actions_json: actions(OK), origin: "user" });
    expect(() => applyProposalRevision(f.db, proposal.id, { actions_json: actions(["bash", "-c", "{env}"]) }, proposal.updated_at)).toThrow("解释器");
    const revised = applyProposalRevision(f.db, proposal.id, { change_summary: "只给 staging", actions_json: actions(OK).replace("^(staging|prod)$", "^staging$") }, proposal.updated_at);
    expect(String(revised.actions[0]!.payload.actions_json)).toContain("^staging$");
    const card = projectAppFeed(f.db).page.items.find((item) => item.type === "card" && item.card.subject_ref.id === proposal.id);
    expect(card).toMatchObject({ card: { label: "玄武想学 · 新技能", tone: "xuanwu", subject_ref: { type: "skill_candidate" }, primary: { label: "留下" }, secondary: [{ label: "改一下" }, { label: "删除" }, { label: "稍后" }] } });
    if (card?.type !== "card") throw new Error("missing card");
    expect(card.card.headline).toBe("想学：deploy-order");
    expect(card.card.body).toContain("**什么时候用**：有人请我上线 order-service");
    const rejected = await f.call(`/api/pi/action-proposals/${proposal.id}/reject`, { method: "POST", json: { reason: "不需要" } });
    expect(rejected.status).toBe(200);
    expect(listSkillCandidates(f.db)[0]).toMatchObject({ status: "deleted" });
    expect(authorizedBusinessSkills(f.db)).toHaveLength(0);
    const restored = await f.call(`/api/pi/skill-candidates/${listSkillCandidates(f.db)[0]!.id}/restore`, { method: "POST", json: {} });
    expect(restored.status).toBe(200);
  });

  test("skill card headline is the skill's own title, not the whole trigger description", async () => {
    const f = await setup();
    const { proposal } = createSkillCandidate(f.db, { skill_id: "deploy-order", skill_md: SKILL_MD + "\n# 订单服务上线\n", actions_json: actions(OK), origin: "user" });
    const card = projectAppFeed(f.db).page.items.find((item) => item.type === "card" && item.card.subject_ref.id === proposal.id);
    expect(card?.type === "card" && card.card.headline).toBe("想学：订单服务上线");
  });

  test("revoking the grant stops new cards", async () => {
    const f = await setup();
    await adopt(f);
    const key = authorizedBusinessSkills(f.db)[0]!.skill.key;
    expect((await f.call(`/api/pi/business-skills/${key}/revoke`, { method: "POST", json: { reason: "不用了" } })).status).toBe(200);
    expect(() => skillRunProposal(f)).toThrow("skill_not_authorized");
  });

  test("triage turns run_skill into a skill.run card; a skill that cannot run becomes a regular task card", async () => {
    for (const skillId of ["deploy-order", "deploy-everything"]) {
      const f = await setup();
      await adopt(f);
      const chat = getInboxChat(f.db, f.chats["chat-a"]!)!;
      const job = buildTriageJob(f.db, chat, new Date("2026-10-31T10:00:00.000Z"));
      const model: TriageModel = async () => ({ output: { summary: "上线请求", decisions: [
        { event_refs: [`e${f.ids.a1}`], conclusion: "run_skill", skill: { id: skillId, params: { service: "order-service", env: "prod" } }, reason: "请我上线", risk: "low", confidence: 0.9 },
        { event_refs: [`e${f.ids.a2}`], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 0.9 }
      ] } });
      await runInboxTriage(f.db, job, new AbortController().signal, { model, now: () => new Date("2026-10-31T10:00:00.000Z"), rules: { compiled: "", hash: "" } });
      const decision = listInboxDecisions(f.db, chat.id, 10).find((item) => item.event_ids.includes(f.ids.a1!))!;
      if (skillId === "deploy-order") {
        expect(decision.conclusion).toBe("run_skill");
        expect(getActionProposal(f.db, decision.proposal_id)?.actions[0]).toMatchObject({ type: "skill.run", payload: { skill_id: "deploy-order", params: { env: "prod" } } });
      } else {
        expect(decision.conclusion).toBe("triage_issue");
        expect(getActionProposal(f.db, decision.proposal_id)).toMatchObject({ status: "proposed", actions: [{ type: "issue.create", payload: { title: "请我上线", project_confirmation_required: true } }] });
      }
    }
  });

  test("one message with two of the same thing runs the skill once for each; an exact repeat is dropped", async () => {
    const f = await setup();
    await adopt(f);
    const chat = getInboxChat(f.db, f.chats["chat-a"]!)!;
    const run = (env: string) => ({ event_refs: [`e${f.ids.a1}`], conclusion: "run_skill", skill: { id: "deploy-order", params: { service: "order-service", env } }, reason: `上线到 ${env}`, risk: "low", confidence: 0.9 });
    const model: TriageModel = async () => ({ output: { summary: "上线请求", decisions: [run("staging"), run("prod"), run("prod"),
      { event_refs: [`e${f.ids.a2}`], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 0.9 }] } });
    const at = new Date("2026-10-31T10:00:00.000Z");
    await runInboxTriage(f.db, buildTriageJob(f.db, chat, at), new AbortController().signal, { model, now: () => at, rules: { compiled: "", hash: "" } });
    const cards = listActionProposals(f.db, { status: "proposed" }).filter((item) => item.actions[0]?.type === "skill.run");
    expect(cards.map((item) => (item.actions[0]!.payload.params as { env: string }).env).sort()).toEqual(["prod", "staging"]);
  });

  test("triage sees matches; an automatic run is checked against auto_when and otherwise leaves the card", async () => {
    const f = await setup();
    const split = JSON.parse(actions(OK));
    split.trigger = { ...split.trigger, matches: "提到服务发布的消息", auto_when: "对方明确要求现在上线" };
    await adopt(f, JSON.stringify(split));
    const events = listInboxChatMessages(f.db, f.chats["chat-a"]!);
    const context = buildTriageContext(f.db, { chat: getInboxChat(f.db, f.chats["chat-a"]!)!, events, pendingEventIds: events.map((event) => event.id) });
    expect(context.text).toContain("- deploy-order：提到服务发布的消息");
    const seen: string[] = [];
    const says = (output: unknown): TriageModel => async (request) => { seen.push(request.userPrompt); return { output } as never; };
    const held = skillRunProposal(f);
    expect(await runInboxProposalAutonomy(f.context, held.id, { skillCheckModel: says('{"ok":false,"why":"还没定时间"}') })).toMatchObject({ status: "asked" });
    expect(getActionProposal(f.db, held.id)?.status).toBe("proposed");
    expect(listBrainEvents(f.db, { origin: "skill" }).find((event) => event.kind === "skill_auto_held")?.title).toContain("还没定时间");
    for (const output of ["看不懂", { ok: "true" }]) expect(await runInboxProposalAutonomy(f.context, held.id, { skillCheckModel: says(output) })).toMatchObject({ status: "asked" });
    expect(seen[0]).toContain("对方明确要求现在上线");
    expect(seen[0]).toContain("★");
    expect(await runInboxProposalAutonomy(f.context, held.id, { skillCheckModel: says({ ok: true, why: "" }) })).toMatchObject({ status: "auto_executed" });
  });

  test("web revise runs in the background; bad rewrites are reported and leave the card unchanged", async () => {
    const f = await setup();
    const { candidate, proposal } = createSkillCandidate(f.db, { skill_id: "deploy-order", skill_md: SKILL_MD, actions_json: actions(OK), origin: "user" });
    let answer: Record<string, string> = { change_summary: "只给 staging", actions_json: actions(OK).replace("^(staging|prod)$", "^staging$") };
    setSkillRevisionModel(f, async () => ({ output: answer }));
    const started = await f.call(`/api/pi/skill-candidates/${candidate.id}/revise`, { method: "POST", json: { instruction: "只允许 staging" } });
    expect(started).toMatchObject({ status: 202, body: { status: "revising" } });
    await settleCandidateRevision(proposal.id);
    expect(String(getActionProposal(f.db, proposal.id)!.actions[0]!.payload.actions_json)).toContain("^staging$");
    answer = { actions_json: actions(["bash", "-c", "{env}"]) };
    const before = getActionProposal(f.db, proposal.id)!.updated_at;
    await f.call(`/api/pi/skill-candidates/${candidate.id}/revise`, { method: "POST", json: { instruction: "直接用 bash 跑" } });
    await settleCandidateRevision(proposal.id);
    expect(getActionProposal(f.db, proposal.id)!.updated_at).toBe(before);
    const listed = await f.call("/api/pi/skill-candidates");
    expect(listed.body.candidates[0].revision).toMatchObject({ status: "failed", instruction: "直接用 bash 跑" });
    expect((await f.call(`/api/pi/skill-candidates/${candidate.id}/revise`, { method: "POST", json: { instruction: "" } })).status).toBe(400);
  });
});
