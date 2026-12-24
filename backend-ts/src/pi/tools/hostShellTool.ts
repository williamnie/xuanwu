import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { createPendingPiAction, executeSafePiAction, type PiActionContext } from "../actions/actionEngine.ts";
import {
  HOST_SHELL_DEFAULT_TIMEOUT_SECONDS, HOST_SHELL_EXEC_ACTION, HOST_SHELL_MAX_COMMAND_CHARS, HOST_SHELL_MAX_TIMEOUT_SECONDS,
  HOST_SHELL_READ_ACTION, alwaysAllowableProgram, isReadOnlyHostCommand, isSafeDevCommand, normalizeHostShellRequest, runHostShellCommand
} from "./hostShell.ts";
import { isHostShellProgramAllowed } from "./hostShellAllow.ts";
import { verifiedLocalRead } from "./hostShellVerifiedRead.ts";
import { objectValue as asRecord } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

export const HOST_SHELL_TOOL_NAMES = ["host_shell"] as const;

/**
 * 卡片的有效期：过了就算批准也不跑，避免隔天误点执行旧命令。
 * 提交后立即返回，不在原地等（ADR-XW-0104）；主人批准后由动作关卡执行，结果回到发起它的那段会话（pi/actions/actionReturns.ts）。
 */
const APPROVAL_LEASE_MS = 12 * 3_600_000;

const parameters = () => (Type.Object({
  command: Type.String({ minLength: 1, maxLength: HOST_SHELL_MAX_COMMAND_CHARS, description: bt("b.pi.tools.hostShellTool.1") }),
  reason: Type.String({ minLength: 1, maxLength: 300, description: bt("b.pi.tools.hostShellTool.2") }),
  cwd: Type.Optional(Type.String({ description: bt("b.pi.tools.hostShellTool.3") })),
  timeout_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: HOST_SHELL_MAX_TIMEOUT_SECONDS }))
}, { additionalProperties: false }));

export function createHostShellTools(db: RunnerDatabase, context: PiActionContext): ToolDefinition[] {
  const tool: ToolDefinition<ReturnType<typeof parameters>> = {
    name: "host_shell",
    label: "Run Shell Command",
    description: [
      bt("b.pi.tools.hostShellTool.4"),
      bt("b.pi.tools.hostShellTool.5"),
      bt("b.pi.tools.hostShellTool.6"),
      bt("b.pi.tools.hostShellTool.7"),
      bt("b.pi.tools.hostShellTool.8"),
      bt("b.pi.tools.hostShellTool.9"),
      bt("b.pi.tools.hostShellTool.10", { HOST_SHELL_DEFAULT_TIMEOUT_SECONDS })
    ].join(""),
    parameters: parameters(),
    async execute(_id, params, signal) {
      const details = await runHostShellTool(db, context, params, signal);
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output", maxChars: 70_000 }) }], details };
    }
  };
  return [tool as unknown as ToolDefinition];
}

export async function runHostShellTool(
  db: RunnerDatabase,
  context: PiActionContext,
  params: { command: string; reason: string; cwd?: string; timeout_seconds?: number },
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const request = normalizeHostShellRequest(params);
  const shown = request.command.length > 300 ? `${request.command.slice(0, 300)}…` : request.command;
  const rationale = bt("b.pi.tools.hostShellTool.11", { value: params.reason.trim(), shown, cwd: request.cwd });
  if (isReadOnlyHostCommand(request.command)) {
    const result = await executeSafePiAction(db, context, {
      actionType: HOST_SHELL_READ_ACTION, payload: { ...request, reason: params.reason }, rationale,
      riskOverride: { riskLevel: "low", requiresConfirmation: false },
      execute: () => runHostShellCommand(request, signal)
    });
    return { mode: "read_only", ...asRecord(result) };
  }
  // 后台回合（manual）没有主人在场，除了只读的一律要批准：下面两条「不用问」的路在那里都不算数。
  const attended = context.authorization?.mode !== "manual";
  if (attended && isSafeDevCommand(request.command)) {
    // 用户 2026-11-19 定：常见开发命令（构建、测试、检查）不再问，仍记一条动作审计。
    const result = await executeSafePiAction(db, context, {
      actionType: HOST_SHELL_EXEC_ACTION, payload: { ...request, reason: params.reason, safe_dev: true }, rationale,
      riskOverride: { riskLevel: "medium", requiresConfirmation: false },
      execute: () => runHostShellCommand(request, signal)
    });
    return { mode: "safe_dev", ...asRecord(result) };
  }
  const program = alwaysAllowableProgram(request.command);
  const granted = isHostShellProgramAllowed(db, program);
  const verified = !attended && program ? verifiedLocalRead(request) : undefined;
  if (granted && verified) {
    // 主人点过「以后都允许」，这条又逐个参数核对过、确实只读一个本机文件：后台也不用再问，按只读记审计。
    const result = await executeSafePiAction(db, context, {
      actionType: HOST_SHELL_READ_ACTION, payload: { ...request, reason: params.reason, always_allowed: program }, rationale,
      riskOverride: { riskLevel: "low", requiresConfirmation: false },
      execute: () => runHostShellCommand(request, signal, verified.argv)
    });
    return { mode: "always_allowed", program, ...asRecord(result) };
  }
  if (granted && attended) {
    // 用户点过「以后都允许」：同一程序的单条简单命令直接执行，仍记一条动作审计。
    const result = await executeSafePiAction(db, context, {
      actionType: HOST_SHELL_EXEC_ACTION, payload: { ...request, reason: params.reason, always_allowed: program }, rationale,
      riskOverride: { riskLevel: "medium", requiresConfirmation: false },
      execute: () => runHostShellCommand(request, signal)
    });
    return { mode: "always_allowed", program, ...asRecord(result) };
  }
  const pending = asRecord(await createPendingPiAction(db, context, {
    actionType: HOST_SHELL_EXEC_ACTION,
    payload: {
      ...request, reason: params.reason, lease_expires_at: new Date(Date.now() + APPROVAL_LEASE_MS).toISOString(),
      // 点了没用的「以后都允许」不给：后台只有核对得过的只读命令才认这个授权。
      ...(program && (attended || verified) ? { always_allow_program: program } : {})
    },
    rationale
  }));
  const actionID = String(pending.action_id ?? pending.id ?? "");
  const initial = actionID ? getPiAction(db, actionID) : null;
  if (!initial) return { mode: "approval", status: "denied", note: bt("b.pi.tools.hostShellTool.12"), gate: pending };
  if (initial.status === "denied") return { mode: "approval", action_id: actionID, status: "denied", reason: initial.gate_reason };
  return { mode: "approval", action_id: actionID, status: "waiting_for_owner", note: bt("b.pi.tools.hostShellTool.15") };
}
