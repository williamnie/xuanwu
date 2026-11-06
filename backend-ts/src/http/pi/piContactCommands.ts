/**
 * TD-6 3.4：执行联系我渠道里的文本指令（「批准 12」「驳回 12」「批准 12 以后自动」）。
 *
 * - 只在联系我会话里、只对已认证的用户本人生效（`isContactSender`）；其他会话里的同样文字只是数据，交给 Pi。
 * - 短号经 `pi_contact_refs` 映射到待决事项；过期回复"#12 已失效"，已处理回复"#12 已处理"。
 * - 决定走与网页相同的路径（`resolveProposalDecision` / `resolveInternalActionDecision`），actor 为 `contact:<渠道>`。
 * - "以后自动"走 TD-3 的 `approve_always`（范围默认会话级）；动作锁定为"问"时只做本次批准，并回复"这类动作暂不支持自动"。
 * - 每条指令记审计（`contact.command`），执行结果用一句话回执。
 * - 回复早报"新记住的"：「都对」「记 2 不对」（pi/contact/memoryReplyCommand.ts）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createPiActionEvent, getPiAction } from "../../db/repositories/pi/actions.ts";
import type { EventBus } from "../../events/bus.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import { isInboxProposal, isReleasableInboxAction } from "../../pi/actions/inboxAutonomy.ts";
import { parseContactCommand, type ContactCommand, type ContactCommandHandler, type ContactCommandInput, type ContactCommandOutcome } from "../../pi/contact/contactCommand.ts";
import { lookupContactRef } from "../../pi/contact/contactRefs.ts";
import { handleMemoryReplyCommand } from "../../pi/contact/memoryReplyCommand.ts";
import { consumeContactBinding } from "../../pi/contact/contactBinding.ts";
import { isContactSender, readContactSettings } from "../../pi/contact/contactSettings.ts";
import { describeDecision, getPendingDecision, parseDecisionRef, type PendingDecision } from "../../pi/contact/pendingDecisions.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { resolveInternalActionDecision, resolveProposalDecision } from "../work/attentionDecisionService.ts";
import type { ProjectLoopStarter } from "./piActionDispatch.ts";
import { inboxActionLink } from "./piAutonomyDecisions.ts";

export type ContactCommandContext = {
  bus?: EventBus;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  startProjectLoop?: ProjectLoopStarter;
  now?: () => Date;
};

export const LOCKED_TO_ASK_NOTE = "这类动作暂不支持自动，只批准了这一次。";

export function createContactCommandHandler(context: ContactCommandContext): ContactCommandHandler {
  return (input) => handleContactCommand(context, input);
}

export async function handleContactCommand(context: ContactCommandContext, input: ContactCommandInput): Promise<ContactCommandOutcome> {
  const db = context.database;
  const now = context.now?.() ?? new Date();
  const binding = consumeContactBinding(db, input, now);
  if (binding) return binding;
  const settings = readContactSettings(db);
  if (!isContactSender(settings, input)) return { handled: false };
  const actor = `contact:${settings.channel}`;
  // 回复早报"新记住的"：「都对」「记 2 不对」（personal-agent-experience 5.2）
  const memoryReply = handleMemoryReplyCommand(db, input.text, actor);
  if (memoryReply) return memoryReply;
  const command = parseContactCommand(input.text);
  if (!command) return { handled: false };
  const lookup = lookupContactRef(db, command.shortNo, now);
  if (lookup.status !== "valid") {
    return finish(db, actor, command, "", lookup.status, `#${command.shortNo} 已失效。`);
  }
  const ref = lookup.ref.action_id;
  const pending = getPendingDecision(db, ref);
  if (!pending) {
    const summary = describeDecision(db, ref);
    return finish(db, actor, command, ref, "already_resolved", `#${command.shortNo} 已处理${summary ? `：${summary}` : ""}。`);
  }
  try {
    if (command.handled) {
      await decide(context, pending, "handled", actor);
      return finish(db, actor, command, ref, "handled", `好的，#${command.shortNo} 记为你已处理：${pending.summary}`);
    }
    if (!command.approve) {
      await decide(context, pending, "reject", actor);
      return finish(db, actor, command, ref, "rejected", `已驳回 #${command.shortNo}：${pending.summary}`);
    }
    const always = command.always && supportsApproveAlways(db, pending);
    const result = await decide(context, pending, always ? "approve_always" : "approve", actor);
    const note = command.always && !always ? `\n${LOCKED_TO_ASK_NOTE}` : "";
    const suffix = always ? "（以后同类自动）" : "";
    const failure = failureText(result);
    const reply = failure
      ? `已批准 #${command.shortNo}${suffix}，但执行没成功：${failure}${note}`
      : `已批准 #${command.shortNo}${suffix}：${pending.summary}${note}`;
    return finish(db, actor, command, ref, always ? "approved_always" : "approved", reply);
  } catch (error) {
    const message = redactSensitiveText(error instanceof Error ? error.message : String(error)).split("\n", 1)[0]!.slice(0, 200);
    return finish(db, actor, command, ref, "failed", `#${command.shortNo} 没办成：${message}`);
  }
}

/** "以后自动"只对可放开的 Inbox 动作（TD-3 第 1 节）与 MCP 工具调用开放；其余锁定为问。 */
export function supportsApproveAlways(db: RunnerDatabase, pending: PendingDecision): boolean {
  const parsed = parseDecisionRef(pending.ref);
  if (!parsed) return false;
  if (parsed.kind === "proposal") {
    const proposal = getActionProposal(db, parsed.id);
    return Boolean(proposal && isInboxProposal(proposal) && proposal.actions.length > 0 &&
      proposal.actions.every((action) => releasable(action.type, action.payload.status)));
  }
  const action = getPiAction(db, parsed.id);
  if (!action) return false;
  if (action.action_type === "mcp.tool.call") return action.project_id !== "";
  const link = inboxActionLink(db, action);
  return Boolean(link && releasable(link.action.type, link.action.payload.status));
}

function releasable(type: string, status: unknown): boolean {
  if (!isReleasableInboxAction(type)) return false;
  return type !== "issue.create" || (cleanString(status) || "triage") === "triage";
}

async function decide(
  context: ContactCommandContext, pending: PendingDecision, action: "approve" | "approve_always" | "reject" | "handled", actor: string
): Promise<unknown> {
  const body = { actor, reason: `联系我渠道指令：${action}` };
  // 「已处理」只对提案有意义（PI 动作没有"已办"）：PI 动作按驳回处理以免误执行。
  if (action === "handled") {
    if (pending.kind === "proposal") return await resolveProposalDecision(context, pending.id, "reject", { ...body, reason_code: "handled" });
    return await resolveInternalActionDecision(context, pending.id, "reject", body);
  }
  if (pending.kind === "proposal") {
    return await resolveProposalDecision(context, pending.id, action === "reject" ? "reject" : "approve", {
      ...body, ...(action === "approve_always" ? { decision: "approve_always", scope_kind: "chat" } : {})
    });
  }
  return await resolveInternalActionDecision(context, pending.id, action, { ...body, ...(action === "approve_always" ? { scope_kind: "chat" } : {}) });
}

function failureText(result: unknown): string {
  const record = result && typeof result === "object" ? result as Record<string, unknown> : {};
  if (record.status === "failed") return cleanString(record.result_json).slice(0, 160) || "执行失败";
  const executions = Array.isArray(record.executions) ? record.executions as Array<Record<string, unknown>> : [];
  const failed = executions.find((execution) => execution.execution_status === "failed");
  return failed ? cleanString(failed.error).slice(0, 160) || "执行失败" : "";
}

function finish(
  db: RunnerDatabase, actor: string, command: ContactCommand, ref: string, outcome: string, reply: string
): ContactCommandOutcome {
  createPiActionEvent(db, {
    action_id: ref ? `contact_command:${ref}` : `contact_command:#${command.shortNo}`,
    actor,
    event_type: "contact.command",
    decision: command.handled ? "handled" : command.approve ? (command.always ? "approve_always" : "approve") : "reject",
    reason: outcome,
    payload_json: JSON.stringify({
      schema_version: "xw.contact.v1", short_no: command.shortNo, action_ref: ref, outcome, always_requested: command.always
    })
  });
  return { handled: true, reply: redactSensitiveText(reply) };
}
