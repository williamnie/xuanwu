/**
 * ADR-XW-0101 第 6 节：按技能办（`skill.run`）。
 *
 * - planSkillRun：分拣给出 run_skill 后，宿主核对授权、触发范围与参数，算出提案 payload（命令只预览）；
 * - executeSkillRun：动作被批准（或按放权规则自动）后执行。执行时按已安装技能重新展开命令、重新核对授权与
 *   revision，不使用 payload 里的命令文本；命令逐条跑，任一失败即停。
 * - 派活（issues）在命令之后：用户点的执行直接建任务并按 start 开工；放权自动只出计划卡（skillRunIssues.ts）。
 * - 回复一律生成回复草稿提案，由用户发送（第 9 节）。只跑命令的技能当场办完，当场起草；
 *   派了任务的技能这时只是开工，不起草——任务做完验收后由完成回复（completionReply.ts）起草，
 *   做的过程中已替你通知过对方就不再起草（用户 2026-11-23：「已建任务 #1141，交给 Codex」同事看不懂，也得等做完再回）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { recordBrainEvent } from "../../pi/brain/brainLedger.ts";
import { basePayload, replyTarget } from "../../pi/inbox/triageApplyWrites.ts";
import { normalizeHostShellRequest, runHostShellCommand, type HostShellResult } from "../../pi/tools/hostShell.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { parseCommandOutput, renderSkillCommands, renderSkillReply, validateSkillParams } from "./skillActions.ts";
import { authorizedBusinessSkills, skillTriggerMatches, verifiedBusinessSkill } from "./skillGrants.ts";
import { runSkillIssues, type SkillIssueOps, type SkillIssueOutcome } from "./skillRunIssues.ts";
import { runSkillCommandOnNode } from "../../nodes/nodeSkillCommand.ts";

export const SKILL_RUN_ACTION = "skill.run";
export const SKILL_RUN_STARTED_EVENT = "skill_runtime.started";
export { SKILL_RUN_COMPLETED_EVENT, skillRunsToday } from "../../pi/actions/inboxAutonomySkill.ts";
import { SKILL_RUN_COMPLETED_EVENT } from "../../pi/actions/inboxAutonomySkill.ts";
import { bt } from "../../i18n/text.ts";

/** 放权规则里的类别：每个技能单独一类，规则范围仍是会话 / 人 / 来源。 */
export function skillRunAutonomyType(skillId: string): string {
  return `${SKILL_RUN_ACTION}:${skillId}`;
}

export type SkillRunRequest = {
  skill_id: string; params: unknown; chat: { id: number; source: string }; sender_keys: string[];
  triage_run_id: number; evidence_refs: string[]; external_event_id: number;
};
export type SkillRunPlan = { ok: true; payload: Record<string, unknown>; summary: string } | { ok: false; reason: string };

export function planSkillRun(db: RunnerDatabase, input: SkillRunRequest): SkillRunPlan {
  const found = authorizedBusinessSkills(db).find((item) => item.skill.id === input.skill_id);
  if (!found) return { ok: false, reason: `skill_not_authorized:${input.skill_id}` };
  if (!skillTriggerMatches(found.actions, { source: input.chat.source, chat_id: input.chat.id, sender_keys: input.sender_keys })) {
    return { ok: false, reason: `skill_trigger_mismatch:${input.skill_id}` };
  }
  let params: Record<string, string>;
  try { params = validateSkillParams(found.actions, input.params); }
  catch (error) { return { ok: false, reason: `skill_params_invalid:${error instanceof Error ? error.message : String(error)}`.slice(0, 300) }; }
  const commands = renderSkillCommands(found.actions, params, found.directory);
  return {
    ok: true,
    summary: found.actions.trigger.summary.slice(0, 300),
    payload: {
      skill_id: found.skill.id, skill_key: found.skill.key, revision: found.skill.revision, actions_digest: found.digest,
      params, trigger_summary: found.actions.trigger.summary, inbox_chat_id: input.chat.id, inbox_triage_run_id: input.triage_run_id,
      external_event_id: input.external_event_id, evidence_refs: input.evidence_refs,
      on_duty_only: found.actions.limits.on_duty_only, daily_cap: found.actions.limits.daily_cap,
      // 只给人看：执行时按已安装技能重新展开，不使用这里的文本。
      commands_preview: commands.map((command) => ({ id: command.id, command: command.command, cwd: command.cwd })),
      issues_preview: found.actions.issues.map((issue) => ({
        id: issue.id, project: issue.project, start: issue.start, title: renderSkillReply(issue.title, params, {}).text
      })),
      replies_preview: found.actions.replies.map((reply) => ({ id: reply.id, template: reply.template }))
    }
  };
}

export type SkillRunResult = {
  skill_id: string; status: "succeeded" | "failed"; commands: { id: string; command: string; exit_code: number | null; timed_out: boolean; duration_ms: number; output_tail: string }[];
  issues: SkillIssueOutcome[]; reply_proposal_ids: string[]; missing_reply_fields: string[]; error?: string;
};

export async function executeSkillRun(
  db: RunnerDatabase, payload: Record<string, unknown>, actionId: string, run = runHostShellCommand, issueOps?: SkillIssueOps
): Promise<SkillRunResult> {
  const skillKey = String(payload.skill_key ?? "");
  const found = await verifiedBusinessSkill(db, skillKey);
  if (found.skill.revision !== payload.revision || found.digest !== payload.actions_digest) throw new Error(bt("b.skills.business.skillRun.1"));
  const params = validateSkillParams(found.actions, payload.params);
  const commands = renderSkillCommands(found.actions, params, found.directory);
  const event = (type: string, extra: Record<string, unknown>) => createPiActionEvent(db, {
    action_id: actionId, actor: "skill_runtime", event_type: type, decision: String(extra.status ?? "started"), reason: found.skill.id,
    payload_json: JSON.stringify({ schema_version: "xw.skill-run.v1", skill_id: found.skill.id, skill_key: skillKey, revision: found.skill.revision, params, ...extra })
  });
  event(SKILL_RUN_STARTED_EVENT, { commands: commands.map((command) => command.id) });
  const result: SkillRunResult = { skill_id: found.skill.id, status: "succeeded", commands: [], issues: [], reply_proposal_ids: [], missing_reply_fields: [] };
  let output: Record<string, string> = {};
  for (const command of commands) {
    // v0.4.0 M2.5：声明了 runs_on 的在那个节点上跑，cwd 原样交给节点按自己的 home 展开。
    const executed: HostShellResult = found.actions.runs_on
      ? await runSkillCommandOnNode(found.actions.runs_on, { command: command.command, cwd: command.cwd, timeout_seconds: command.timeout_seconds })
      : await run(normalizeHostShellRequest({ command: command.command, cwd: command.cwd, timeout_seconds: command.timeout_seconds }));
    result.commands.push({
      id: command.id, command: command.command, exit_code: executed.exit_code, timed_out: executed.timed_out, duration_ms: executed.duration_ms,
      output_tail: redactSensitiveText(`${executed.stdout}\n${executed.stderr}`.trim()).slice(-2000)
    });
    if (executed.exit_code !== 0 || executed.timed_out) {
      result.status = "failed";
      result.error = executed.timed_out ? bt("b.skills.business.skillRun.2", { id: command.id }) : bt("b.skills.business.skillRun.3", { id: command.id, exit_code: executed.exit_code });
      break;
    }
    output = { ...output, ...parseCommandOutput(executed.stdout) };
  }
  let issueRefs: Record<string, string> = {};
  let retrySafe = false;
  if (result.status === "succeeded" && found.actions.issues.length) {
    try {
      if (!issueOps) throw new Error(bt("b.skills.business.skillRun.4"));
      issueRefs = runSkillIssues(db, found, params, output, payload, issueOps, result.issues, actionId);
    } catch (error) {
      result.status = "failed";
      // 这一步在回复草稿之前。只有尚未跑命令、也没有提交任何任务才可重试。
      retrySafe = commands.length === 0 && result.issues.length === 0;
      result.error = bt("b.skills.business.skillRun.5", { value: error instanceof Error ? error.message : String(error) });
      if (result.issues.length) result.error += bt("b.skills.business.skillRun.7", { value: result.issues.map(issue => `#${issue.issue_id}`).join(bt("b.skills.business.skillRun.6")) });
    }
  }
  if (result.status === "succeeded" && !result.issues.length) {
    for (const reply of found.actions.replies) {
      const rendered = renderSkillReply(reply.template, params, output, issueRefs);
      result.missing_reply_fields.push(...rendered.missing);
      const id = createReplyDraft(db, payload, actionId, reply.id, rendered.text, found.skill.id);
      if (id) result.reply_proposal_ids.push(id);
    }
  }
  event(SKILL_RUN_COMPLETED_EVENT, { status: result.status, retry_safe: retrySafe, error: result.error ?? "", commands: result.commands.map(({ output_tail: _, ...rest }) => rest), issues: result.issues, reply_proposal_ids: result.reply_proposal_ids });
  recordBrainEvent(db, {
    origin: "skill", kind: result.status === "succeeded" ? "skill_run_succeeded" : "skill_run_failed", subjectRef: `pi_action:${actionId}`,
    title: bt("b.skills.business.skillRun.10", { value: result.status === "succeeded" ? bt("b.skills.business.skillRun.8") : bt("b.skills.business.skillRun.9"), value2: found.actions.trigger.summary.slice(0, 60), id: found.skill.id }), importance: result.status === "succeeded" ? "info" : "needs_owner",
    detail: { skill_id: found.skill.id, error: result.error ?? "", issues: result.issues, reply_proposal_ids: result.reply_proposal_ids }
  });
  if (result.status === "failed") throw Object.assign(new Error(bt("b.skills.business.skillRun.11", { error: result.error, id: found.skill.id })), { skillRun: result });
  return result;
}

function createReplyDraft(db: RunnerDatabase, payload: Record<string, unknown>, actionId: string, replyId: string, text: string, skillId: string): string {
  const chat = getInboxChat(db, Number(payload.inbox_chat_id));
  if (!chat || !text.trim()) return "";
  const evidence = Array.isArray(payload.evidence_refs) ? payload.evidence_refs.map(String) : [];
  const draft = redactSensitiveText(text);
  const purpose = bt("b.skills.business.skillRun.12", { skillId });
  const record = createActionProposal(db, {
    id: `skill-run-reply-${actionId}-${replyId}`, origin: "inbox", skill_run_id: `skill_run:${actionId}`,
    source_item_ids: [`inbox_chat:${chat.id}`], summary: purpose, evidence_refs: evidence, confidence: 1, status: "proposed",
    actions: [{
      id: "action-1-message-reply-draft", type: "message.reply_draft", risk: "high", requires_approval: true, confidence: 1,
      rationale: purpose, summary: purpose, evidence_refs: evidence,
      payload: {
        ...basePayload(chat, Number(payload.inbox_triage_run_id) || 0, evidence), draft, purpose, reply_target: replyTarget(chat),
        external_event_id: Number(payload.external_event_id) || 0, target_chat_key: chat.chat_key, target_thread_key: chat.thread_key, skill_id: skillId
      }
    }]
  });
  return record.id;
}
