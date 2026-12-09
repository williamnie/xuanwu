/**
 * ADR-XW-0101 第 4 节补充（2026-11-19）：按技能办里的「派活」——给 coding agent 建任务。
 *
 * - 建任务，`start` 为真时入队开工；用户点的执行和放权自动执行一样（用户 2026-11-19 定：留下的技能直接办）。
 * - 任务正文 = 模板（只取参数和命令输出）+ 验收（模板正文已有验收一节时不再重复）+ 一行来源。
 *   别人消息的原文不进任务正文，避免一句外部消息变成 coding agent 的指令。
 * - SKILL.md 不进任务正文（用户 2026-12-08 定）：技能是教玄武分拣时认出这类请求、写出派活正文的，
 *   派活正文就是它的产出；执行者拿到全文只会读到触发人、回复口吻、建单规则这些与干活无关的内容。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { validateAppPlan, type MobilePlan } from "../../app/appPlans.ts";
import { renderSkillReply, type SkillIssue } from "./skillActions.ts";
import type { BusinessSkill } from "./skillGrants.ts";
import { bt } from "../../i18n/text.ts";

export type SkillIssueOps = {
  createIssue: (input: Record<string, unknown>) => { id: number };
  enqueue: (issueId: number) => void;
};

export type SkillIssueOutcome = {
  id: string; project: string; title: string;
  issue_id?: number; started: boolean;
};

export type RenderedSkillIssue = { id: string; project: string; provider: "codex" | "claude"; title: string; body: string; acceptance: string; start: boolean };

/** 展开模板；缺值时报错（任务不能带空洞派出去）。 */
export function renderSkillIssue(db: RunnerDatabase, issue: SkillIssue, params: Record<string, string>, output: Record<string, string>): RenderedSkillIssue {
  const project = getProject(db, issue.project);
  if (!project) throw new Error(bt("b.skills.business.skillRunIssues.1", { project: issue.project }));
  const fields = { title: issue.title, body: issue.body, acceptance: issue.acceptance };
  const rendered: Record<string, string> = {};
  for (const [name, template] of Object.entries(fields)) {
    const { text, missing } = renderSkillReply(template, params, output);
    if (missing.length) throw new Error(bt("b.skills.business.skillRunIssues.3", { id: issue.id, name, value: missing.join(bt("b.skills.business.skillRunIssues.2")) }));
    rendered[name] = text;
  }
  const provider = issue.provider || (project.provider === "claude" ? "claude" : "codex");
  return { id: issue.id, project: project.id, provider, title: rendered.title!, body: rendered.body!, acceptance: rendered.acceptance!, start: issue.start };
}

export function runSkillIssues(
  db: RunnerDatabase, found: BusinessSkill, params: Record<string, string>, output: Record<string, string>,
  payload: Record<string, unknown>, ops: SkillIssueOps, outcomes: SkillIssueOutcome[], actionId = ""
): Record<string, string> {
  const refs: Record<string, string> = {};
  const rendered = found.actions.issues.map((issue) => renderSkillIssue(db, issue, params, output));
  for (const issue of rendered) {
    const body = [withAcceptance(issue), provenance(found, payload)].join("\n\n");
    const plan: MobilePlan = { title: issue.title, body, project_id: issue.project, provider: issue.provider, acceptance: issue.acceptance };
    const { project, profile } = validateAppPlan({ database: db }, plan);
    // 返回任务号才提交；建单抛错时，外层可以据此确认此次建单已回滚。
    const created = db.transaction(() => ops.createIssue({
      title: issue.title, description: body, status: "triage", project_id: project.id,
      ...source(payload, actionId),
      ...(project.provider !== issue.provider && profile ? { agent_profile_id: profile.id } : {})
    }))();
    const outcome = { id: issue.id, project: project.id, title: issue.title, issue_id: created.id, started: false };
    outcomes.push(outcome);
    if (issue.start) {
      ops.enqueue(created.id);
      outcome.started = true;
    }
    refs[issue.id] = `#${created.id}`;
  }
  return refs;
}

/** 记下是哪个会话、哪条消息让建的：做完后据此起草回复（completionReply.ts），格式和分拣建的任务一致。 */
function source(payload: Record<string, unknown>, actionId: string): Record<string, string> {
  const chatId = Number(payload.inbox_chat_id);
  if (!Number.isInteger(chatId) || chatId <= 0) return {};
  const refs = Array.isArray(payload.evidence_refs) ? payload.evidence_refs.map(String) : [];
  return { source_turn_id: `inbox_chat:${chatId}`, source_excerpt: [actionId ? `skill_run:${actionId}` : "", ...refs].filter(Boolean).join("\n") };
}

/** 正文模板自己写了「验收」一节时，验收字段多半是同一段话的复述，不再追加；追加时单独成节，免得落进模板末尾的「## 依赖」。 */
function withAcceptance(issue: RenderedSkillIssue): string {
  if (!issue.acceptance.trim() || /^#{1,6}\s*(验收|Acceptance)/im.test(issue.body)) return issue.body;
  return bt("b.skills.business.skillRunIssues.4", { body: issue.body, acceptance: issue.acceptance });
}

function provenance(found: BusinessSkill, payload: Record<string, unknown>): string {
  const refs = Array.isArray(payload.evidence_refs) ? payload.evidence_refs.map(String).slice(0, 5) : [];
  // 单独成节且不写「#N」：模板正文常以「## 依赖」收尾，跟在后面的「#2」会被认成依赖任务。
  return [
    bt("b.skills.business.skillRunIssues.5"),
    bt("b.skills.business.skillRunIssues.6", { id: found.skill.id, revision: found.skill.revision }) +
      bt("b.skills.business.skillRunIssues.8", { value: Number(payload.inbox_chat_id) || 0, value2: refs.length ? bt("b.skills.business.skillRunIssues.7", { value: refs.join(bt("b.skills.business.skillRunIssues.2")) }) : "" })
  ].join("\n");
}
