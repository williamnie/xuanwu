// ADR-XW-0101 补充（2026-11-19）：业务技能派活。用户的「上线」实际是给 coding agent 建任务，
// 原来清单只有命令和回复，技能接不上这一步。全部为构造数据。
import { describe, expect, test } from "bun:test";
// 先载入放权执行与夹具：直接先载入 skillRun.ts 会撞上 triageApply 的既有循环引用（改动前就有）。
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { autonomyFixture, SOURCE, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { getActionProposal, listActionProposals } from "../../db/repositories/pi/actionProposals.ts";
import { findAutonomyRule } from "../../db/repositories/pi/autonomyRules.ts";
import { getIssue, listIssues } from "../../db/repositories/issues.ts";
import { draftCompletionReply } from "../../pi/issues/completionReply.ts";
import { createSkillCandidate } from "../../skills/business/skillCandidates.ts";
import { parseSkillActions, skillActionsDigest, validateSkillParams } from "../../skills/business/skillActions.ts";
import { planSkillRun } from "../../skills/business/skillRun.ts";
import { skillRunBody } from "../../app/skillCards.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";

const setup = autonomyFixture("xuanwu-skill-issues-");
const SKILL_MD = "---\nname: deploy-pages\ndescription: 有人请我把页面分支部署到 Dev 时，交给 coding agent 合并并部署\n---\n1. 只合并已确认的提交到 app-dev。\n2. 部署后核对页面再回复。\n";
const actionsJson = (project = "demo-project", extra: Record<string, unknown> = {}) => JSON.stringify({
  schema_version: "xw.skill-actions.v1",
  trigger: { summary: "有人请我部署页面到 Dev", people: [{ source: SOURCE, sender_key: "u-alice", label: "Alice" }], chats: [] },
  params: { branch: { pattern: "^[A-Za-z0-9._/-]{1,100}$" }, commit: { pattern: "^[0-9a-f]{7,40}$" } },
  issues: [{
    id: "dev", project, title: "部署 {branch}@{commit} 到 Dev",
    body: "把 {branch} 上已确认的提交 {commit} 合并到 app-dev，并部署 Dev。\n\n## 依赖\n- 无。", acceptance: "Dev 上能看到 {commit} 的改动", ...extra
  }],
  replies: [{ id: "ack", to: "requester", template: "收到，已安排部署，任务 {issue.dev}" }]
});

async function adopt(f: AutonomyFixture, json = actionsJson()) {
  const { proposal } = createSkillCandidate(f.db, { skill_id: "deploy-pages", skill_md: SKILL_MD, actions_json: json, origin: "user", kind: "new" });
  expect((await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} })).status).toBe(200);
}

function runCard(f: AutonomyFixture) {
  const plan = planSkillRun(f.db, {
    skill_id: "deploy-pages", params: { branch: "codex/new-landing", commit: "ecf29ce" }, chat: { id: f.chats["chat-a"]!, source: SOURCE },
    sender_keys: ["u-alice"], triage_run_id: 0, evidence_refs: [`external_event:${f.ids.a1}`], external_event_id: f.ids.a1!
  });
  if (!plan.ok) throw new Error(plan.reason);
  return f.inboxProposal({ type: "skill.run", payload: { inbox_chat_id: f.chats["chat-a"], source: SOURCE, ...plan.payload }, summary: plan.summary });
}

const drafts = (f: AutonomyFixture) => listActionProposals(f.db, { status: "proposed" }).filter((item) => item.id.startsWith("skill-run-reply-"));
const plans = (f: AutonomyFixture) => f.db.sqlite.query<{ proposal_id: string }, []>("select proposal_id from app_plans").all();

describe("business skills dispatch issues to coding agents", () => {
  test("the actions list accepts issues, rejects templated projects and unknown variables, and keeps old digests", () => {
    const parsed = parseSkillActions(actionsJson());
    expect(parsed.issues[0]).toMatchObject({ id: "dev", project: "demo-project", start: true, provider: "" });
    expect(() => parseSkillActions(actionsJson("{branch}"))).toThrow("必须写死一个已登记的项目 id");
    expect(() => parseSkillActions(actionsJson("demo-project", { body: "看 {message}" }))).toThrow("未声明的变量 message");
    expect(() => parseSkillActions(actionsJson("demo-project", { provider: "gpt" }))).toThrow("只能是 codex 或 claude");
    // 线上玄武写成 dispatches / project_id：要报错并指出正确写法，不能静默忽略。
    const misnamed = JSON.parse(actionsJson()) as Record<string, unknown>;
    misnamed.dispatches = misnamed.issues; delete misnamed.issues;
    expect(() => parseSkillActions(JSON.stringify(misnamed))).toThrow("dispatches（应为 issues）");
    expect(() => parseSkillActions(actionsJson("demo-project", { project_id: "demo-project" }))).toThrow("project_id（应为 project）");
    const old = JSON.parse(actionsJson()) as Record<string, unknown>;
    delete old.issues;
    old.replies = [{ id: "ack", to: "requester", template: "收到" }];
    const withEmpty = { ...old, issues: [] };
    expect(skillActionsDigest(parseSkillActions(JSON.stringify(withEmpty)))).toBe(skillActionsDigest(parseSkillActions(JSON.stringify(old))));
  });

  test("a kept skill runs on the first matching message: issue created and started, the reply waits until it is done", async () => {
    // 用户 2026-11-19 定：留下的技能直接办，不用先点「按技能办」，也不用先批准 3 次。
    const f = await setup();
    await adopt(f);
    const card = runCard(f);
    expect(skillRunBody(getActionProposal(f.db, card.id)!.actions[0]!.payload)).toContain("派活（demo-project）：部署 codex/new-landing@ecf29ce 到 Dev（建好就开工）");
    expect(await runInboxProposalAutonomy(f.context, card.id)).toMatchObject({ status: "auto_executed" });
    const [issue] = listIssues(f.db, { projectId: "demo-project" });
    expect(issue).toMatchObject({ title: "部署 codex/new-landing@ecf29ce 到 Dev" });
    expect(issue!.status).not.toBe("triage");
    const detail = await f.call(`/api/issues/${issue!.id}`);
    expect(detail.body.dependency.direct_dependencies).toEqual([]);
    expect(issue!.description).toContain("把 codex/new-landing 上已确认的提交 ecf29ce 合并到 app-dev");
    // 用户 2026-12-08：SKILL.md 教玄武认出请求、写出正文，不进执行者的任务正文；只留一行来源。
    expect(issue!.description).not.toContain("只合并已确认的提交到 app-dev。");
    expect(issue!.description).toMatch(/## 来源\n业务技能「deploy-pages」（版本 [^）]+）；收件箱会话 \d+，消息 external_event:\d+。$/);
    expect(issue!.description).toContain("## 验收\nDev 上能看到 ecf29ce 的改动");
    expect(issue!.description).not.toContain("明早九点提醒我交周报");
    // 用户 2026-11-23：派活时只是开工，「已建任务 #N」对方看不懂；等做完再起草。
    expect(drafts(f)).toEqual([]);
    expect(issue!.source_turn_id).toMatch(/^inbox_chat:\d+$/);
    expect(issue!.source_excerpt).toMatch(/^skill_run:\S+\nexternal_event:\d+/);
    f.db.sqlite.run("update issues set status='done' where id=?", [issue!.id]);
    const done = await draftCompletionReply(f.db, getIssue(f.db, issue!.id)!, { summary: "已部署" }, {
      model: async () => ({ output: "部署好了，可以验证了" }) as never
    });
    expect(done?.actions[0]?.payload).toMatchObject({ draft: "部署好了，可以验证了", inbox_chat_id: Number(issue!.source_turn_id.slice(11)) });
    expect(plans(f)).toEqual([]);
    const listed = await f.call("/api/pi/business-skills");
    expect(listed.body.skills[0]).toMatchObject({ id: "deploy-pages", issues: [{ id: "dev", project: "demo-project" }] });
    expect(listed.body.skills[0].rules).toContainEqual(expect.objectContaining({ scope_kind: "person", mode: "auto", auto_runs: 1 }));
  });

  test("a body that already has an acceptance section is not followed by the same acceptance again", async () => {
    // #1257：模板正文写了「## 验收标准」，验收字段又在末尾复述一遍。
    const f = await setup();
    await adopt(f, actionsJson("demo-project", { body: "合并 {commit} 到 app-dev 并部署 Dev。\n\n## 验收标准\n- Dev 上能看到 {commit} 的改动" }));
    expect(await runInboxProposalAutonomy(f.context, runCard(f).id)).toMatchObject({ status: "auto_executed" });
    const [issue] = listIssues(f.db, { projectId: "demo-project" });
    expect(issue!.description).toContain("## 验收标准\n- Dev 上能看到 ecf29ce 的改动");
    expect(issue!.description).not.toMatch(/^## 验收$/m);
  });

  test("after the user turns the rule back to ask, the run is a card and the user's tap in the App starts it", async () => {
    const f = await setup();
    await adopt(f);
    const rule = findAutonomyRule(f.db, { action_type: "skill.run:deploy-pages", source: SOURCE, scope_kind: "person", scope_key: "u-alice" })!;
    expect(rule).toMatchObject({ mode: "auto" });
    expect((await f.call(`/api/pi/autonomy/rules/${rule.id}`, { method: "PATCH", json: { mode: "ask" } })).status).toBe(200);
    const proposal = runCard(f);
    expect(await runInboxProposalAutonomy(f.context, proposal.id)).toMatchObject({ status: "asked" });
    expect(listIssues(f.db, { projectId: "demo-project" })).toEqual([]);
    const item = projectAppFeed(f.db).page.items.find((entry) => entry.type === "card" && entry.card.label === "要你定 · 按上次的做法");
    if (item?.type !== "card") throw new Error("missing skill run card");
    const response = await f.call(`/api/app/cards/${encodeURIComponent(item.card.id)}/decision`, {
      method: "POST", json: { decision: "approve", expected_updated_at: item.card.updated_at }
    });
    expect(response.status).toBe(200);
    expect(listIssues(f.db, { projectId: "demo-project" })[0]?.status).not.toBe("triage");
  });

  test("start: false only creates the issue; an unregistered project fails the run, reverts the rule and sends no reply", async () => {
    const f = await setup();
    await adopt(f, actionsJson("demo-project", { start: false }));
    expect(await runInboxProposalAutonomy(f.context, runCard(f).id)).toMatchObject({ status: "auto_executed" });
    expect(listIssues(f.db, { projectId: "demo-project" })[0]!.status).toBe("triage");

    const g = await setup();
    await adopt(g, actionsJson("not-registered"));
    const failing = runCard(g);
    await runInboxProposalAutonomy(g.context, failing.id);
    expect(getActionProposal(g.db, failing.id)!.actions[0]).toMatchObject({ execution_status: "failed" });
    expect(String(getActionProposal(g.db, failing.id)!.actions[0]!.error)).toContain("项目 not-registered 没有登记");
    expect(drafts(g)).toEqual([]);
    expect(findAutonomyRule(g.db, { action_type: "skill.run:deploy-pages", source: SOURCE, scope_kind: "person", scope_key: "u-alice" })?.mode).toBe("ask");
  });

  test("派活建单失败后刷新仍见报错，修复后同一卡片只建一个任务", async () => {
    const f = await setup();
    await adopt(f);
    const proposal = runCard(f);
    f.db.sqlite.run("create temp trigger refuse_issue before insert on issues begin select raise(abort, 'fixture create failure'); end");
    expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("asked");
    const card = () => {
      const entry = projectAppFeed(f.db).page.items.find(item => item.type === "card" && item.card.label === "要你定 · 按上次的做法");
      if (entry?.type !== "card") throw new Error("missing skill card");
      return entry.card;
    };
    const approve = () => {
      const current = card();
      return f.call(`/api/app/cards/${encodeURIComponent(current.id)}/decision`, {
        method: "POST", json: { decision: "approve", expected_updated_at: current.updated_at }
      });
    };
    expect((await approve()).status).toBe(422);
    expect(card().body).toContain("fixture create failure");
    expect(getActionProposal(f.db, proposal.id)?.status).toBe("proposed");
    f.db.sqlite.run("drop trigger refuse_issue");
    expect((await approve()).status).toBe(200);
    expect(getActionProposal(f.db, proposal.id)?.status).toBe("approved");
    await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} });
    expect(listIssues(f.db, { projectId: "demo-project" })).toHaveLength(1);
    expect(drafts(f)).toEqual([]);
  });

  test("建单后入队失败，手动批准保留卡片且不重复建单", async () => {
    const f = await setup();
    await adopt(f);
    const proposal = runCard(f);
    f.db.sqlite.run("create temp trigger refuse_enqueue before update of status on issues when new.status='todo' begin select raise(abort, 'fixture enqueue failure'); end");
    const failed = await runInboxProposalAutonomy(f.context, proposal.id);
    expect(failed.status).toBe("asked");
    f.db.sqlite.run("drop trigger refuse_enqueue");
    const response = await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} });
    expect(response.body).toMatchObject({ status: "proposed", executions: [{ execution_status: "failed", pi_action_id: failed.pi_action_id }] });
    const issues = listIssues(f.db, { projectId: "demo-project" });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.status).toBe("triage");
    expect(response.body.executions[0].error).toContain(`已建任务 #${issues[0]!.id}`);
    expect(drafts(f)).toEqual([]);
  });

  test("text-only params may contain spaces (real page names do); params that reach commands stay strict", () => {
    // 线上 2026-11-19 修订卡：页面名 "Hashtag Generator" 被拒，参数一律不许空格，技能每次都会失败。
    const actions = parseSkillActions(JSON.stringify({
      ...JSON.parse(actionsJson()),
      params: { page: { pattern: "^[A-Za-z0-9 ._()-]{1,80}$" }, branch: { pattern: "^[A-Za-z0-9._/-]{1,100}$" }, commit: { pattern: "^[0-9a-f]{7,40}$" } },
      commands: [{ id: "show", argv: ["git", "show", "{commit}"], cwd: "~" }],
      issues: [{ id: "dev", project: "demo-project", title: "将 {page} 更新 {commit} 部署到 Dev", body: "{branch}", acceptance: "Dev 上能看到 {commit}" }]
    }));
    expect(validateSkillParams(actions, { page: "AI Anime Video Generator", branch: "codex/x", commit: "5915ec5" }))
      .toMatchObject({ page: "AI Anime Video Generator" });
    for (const bad of ["a\nb", "x`id`", "a; rm", "$(x)", "a|b", "\"q\""]) {
      expect(() => validateSkillParams(actions, { page: bad, branch: "codex/x", commit: "5915ec5" })).toThrow("page");
    }
    expect(() => validateSkillParams(actions, { page: "ok", branch: "codex/x", commit: "59 15ec5" })).toThrow("commit");
    expect(() => parseSkillActions(JSON.stringify({
      ...JSON.parse(actionsJson()), params: { env: { enum: ["dev env"] } }, issues: [],
      commands: [{ id: "deploy", argv: ["./deploy.sh", "{env}"], cwd: "~" }], replies: []
    }))).toThrow("用在命令里");
  });
});
