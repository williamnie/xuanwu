/**
 * ADR-XW-0101 第 4 节补充（2026-11-19）：按技能办里的「派活」——给 coding agent 建任务。
 *
 * - 用户点了执行卡（L1，approved_by 是用户）：这一下就是确认，直接建任务，`start` 为真时入队开工；
 * - 放权自动执行（L2，approved_by 是 inbox_autonomy）：不开工，只出一张手机计划卡，等用户点「开始」。
 *   用户 2026-11-19 定的：派给 coding agent 的活每次都要用户点一下。
 * - 任务正文 = 模板（只取参数和命令输出）+ 验收 + 本技能的步骤（用户采纳过的 SKILL.md）+ 触发消息的引用。
 *   别人消息的原文不进任务正文，避免一句外部消息变成 coding agent 的指令。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { createAppPlan, validateAppPlan, type MobilePlan } from "../../app/appPlans.ts";
import { renderSkillReply, type SkillIssue } from "./skillActions.ts";
import type { BusinessSkill } from "./skillGrants.ts";

const SKILL_STEPS_CHARS = 3000;

export type SkillIssueOps = {
  /** 这次执行是用户自己点的（不是放权自动）。 */
  userApproved: boolean;
  createIssue: (input: Record<string, unknown>) => { id: number };
  enqueue: (issueId: number) => void;
};

export type SkillIssueOutcome = {
  id: string; project: string; title: string;
  issue_id?: number; started: boolean; plan_proposal_id?: string;
};

export type RenderedSkillIssue = { id: string; project: string; provider: "codex" | "claude"; title: string; body: string; acceptance: string; start: boolean };

/** 展开模板；缺值时报错（任务不能带空洞派出去）。 */
export function renderSkillIssue(db: RunnerDatabase, issue: SkillIssue, params: Record<string, string>, output: Record<string, string>): RenderedSkillIssue {
  const project = getProject(db, issue.project);
  if (!project) throw new Error(`技能要派活的项目 ${issue.project} 没有登记`);
  const fields = { title: issue.title, body: issue.body, acceptance: issue.acceptance };
  const rendered: Record<string, string> = {};
  for (const [name, template] of Object.entries(fields)) {
    const { text, missing } = renderSkillReply(template, params, output);
    if (missing.length) throw new Error(`任务 ${issue.id} 的 ${name} 缺少 ${missing.join("、")}`);
    rendered[name] = text;
  }
  const provider = issue.provider || (project.provider === "claude" ? "claude" : "codex");
  return { id: issue.id, project: project.id, provider, title: rendered.title!, body: rendered.body!, acceptance: rendered.acceptance!, start: issue.start };
}

export function runSkillIssues(
  db: RunnerDatabase, found: BusinessSkill, params: Record<string, string>, output: Record<string, string>,
  payload: Record<string, unknown>, ops: SkillIssueOps
): { outcomes: SkillIssueOutcome[]; refs: Record<string, string> } {
  const outcomes: SkillIssueOutcome[] = [];
  const refs: Record<string, string> = {};
  const rendered = found.actions.issues.map((issue) => renderSkillIssue(db, issue, params, output));
  for (const issue of rendered) {
    const body = [issue.body, provenance(found, payload)].join("\n\n");
    const plan: MobilePlan = { title: issue.title, body, project_id: issue.project, provider: issue.provider, acceptance: issue.acceptance };
    if (!ops.userApproved) {
      const proposal = createAppPlan({ database: db }, plan);
      outcomes.push({ id: issue.id, project: issue.project, title: issue.title, plan_proposal_id: proposal.id, started: false });
      refs[issue.id] = "（计划卡待你确认）";
      continue;
    }
    const { project, profile } = validateAppPlan({ database: db }, plan);
    const created = ops.createIssue({
      title: issue.title, description: `${body}\n\n验收：${issue.acceptance}`, status: "triage", project_id: project.id,
      ...(project.provider !== issue.provider && profile ? { agent_profile_id: profile.id } : {})
    });
    if (issue.start) ops.enqueue(created.id);
    refs[issue.id] = `#${created.id}`;
    outcomes.push({ id: issue.id, project: project.id, title: issue.title, issue_id: created.id, started: issue.start });
  }
  return { outcomes, refs };
}

function provenance(found: BusinessSkill, payload: Record<string, unknown>): string {
  const refs = Array.isArray(payload.evidence_refs) ? payload.evidence_refs.map(String).slice(0, 5) : [];
  return [
    "---",
    `按业务技能「${found.skill.id}」办（版本 ${found.skill.revision}）。下面是用户采纳过的做法，照着做，结果以实际执行和验证为准：`,
    skillSteps(found.directory),
    `触发：收件箱会话 #${Number(payload.inbox_chat_id) || 0}${refs.length ? `，消息 ${refs.join("、")}` : ""}（原文不在这里，需要时让玄武查）。`
  ].join("\n");
}

function skillSteps(directory: string): string {
  try {
    const text = readFileSync(join(directory, "SKILL.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
    const characters = Array.from(text);
    return characters.length > SKILL_STEPS_CHARS ? `${characters.slice(0, SKILL_STEPS_CHARS).join("")}…` : text;
  } catch {
    return "（没读到技能说明）";
  }
}
