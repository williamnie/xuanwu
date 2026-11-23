/**
 * ADR-XW-0101 第 4 节补充（2026-11-19）：按技能办里的「派活」——给 coding agent 建任务。
 *
 * - 建任务，`start` 为真时入队开工；用户点的执行和放权自动执行一样（用户 2026-11-19 定：留下的技能直接办）。
 * - 任务正文 = 模板（只取参数和命令输出）+ 验收 + 本技能的步骤（用户采纳过的 SKILL.md）+ 触发消息的引用。
 *   别人消息的原文不进任务正文，避免一句外部消息变成 coding agent 的指令。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { validateAppPlan, type MobilePlan } from "../../app/appPlans.ts";
import { renderSkillReply, type SkillIssue } from "./skillActions.ts";
import type { BusinessSkill } from "./skillGrants.ts";

const SKILL_STEPS_CHARS = 3000;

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
  payload: Record<string, unknown>, ops: SkillIssueOps, outcomes: SkillIssueOutcome[], actionId = ""
): Record<string, string> {
  const refs: Record<string, string> = {};
  const rendered = found.actions.issues.map((issue) => renderSkillIssue(db, issue, params, output));
  for (const issue of rendered) {
    const body = [issue.body, provenance(found, payload)].join("\n\n");
    const plan: MobilePlan = { title: issue.title, body, project_id: issue.project, provider: issue.provider, acceptance: issue.acceptance };
    const { project, profile } = validateAppPlan({ database: db }, plan);
    // 返回任务号才提交；建单抛错时，外层可以据此确认此次建单已回滚。
    const created = db.transaction(() => ops.createIssue({
      title: issue.title, description: `${body}\n\n验收：${issue.acceptance}`, status: "triage", project_id: project.id,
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

function provenance(found: BusinessSkill, payload: Record<string, unknown>): string {
  const refs = Array.isArray(payload.evidence_refs) ? payload.evidence_refs.map(String).slice(0, 5) : [];
  return [
    "## 技能执行说明",
    `按业务技能「${found.skill.id}」办（版本 ${found.skill.revision}）。下面是用户采纳过的做法，照着做，结果以实际执行和验证为准：`,
    skillSteps(found.directory).split("\n").map(line => `> ${line}`).join("\n"),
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
