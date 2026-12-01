import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction, type PiAction } from "../../db/repositories/pi.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { createPendingPiAction, executeSafePiAction, type PiActionContext } from "../actions/actionEngine.ts";
import {
  HOST_SHELL_DEFAULT_TIMEOUT_SECONDS, HOST_SHELL_EXEC_ACTION, HOST_SHELL_MAX_COMMAND_CHARS, HOST_SHELL_MAX_TIMEOUT_SECONDS,
  HOST_SHELL_READ_ACTION, alwaysAllowableProgram, isReadOnlyHostCommand, isSafeDevCommand, normalizeHostShellRequest, runHostShellCommand
} from "./hostShell.ts";
import { isHostShellProgramAllowed } from "./hostShellAllow.ts";
import { objectValue as asRecord } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

export const HOST_SHELL_TOOL_NAMES = ["host_shell"] as const;

/** 等用户批准的时长。超时后卡片仍然有效（到 lease 截止），批准后照样执行，结果记在动作记录里。 */
const APPROVAL_WAIT_MS = 10 * 60_000;
/** 卡片本身的有效期：过了就算批准也不跑，避免隔天误点执行旧命令。 */
const APPROVAL_LEASE_MS = 30 * 60_000;
const POLL_MS = 1000;
const FINISHED = new Set(["completed", "failed", "rejected", "denied", "expired", "cancelled", "superseded"]);

const parameters = () => (Type.Object({
  command: Type.String({ minLength: 1, maxLength: HOST_SHELL_MAX_COMMAND_CHARS, description: bt("b.pi.tools.hostShellTool.1") }),
  reason: Type.String({ minLength: 1, maxLength: 300, description: bt("b.pi.tools.hostShellTool.2") }),
  cwd: Type.Optional(Type.String({ description: bt("b.pi.tools.hostShellTool.3") })),
  timeout_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: HOST_SHELL_MAX_TIMEOUT_SECONDS }))
}, { additionalProperties: false }));

export type HostShellToolOptions = { approvalWaitMs?: number; pollMs?: number };

export function createHostShellTools(
  db: RunnerDatabase, context: PiActionContext, options: HostShellToolOptions = {}
): ToolDefinition[] {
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
      const details = await runHostShellTool(db, context, params, signal, options);
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output", maxChars: 70_000 }) }], details };
    }
  };
  return [tool as unknown as ToolDefinition];
}

export async function runHostShellTool(
  db: RunnerDatabase,
  context: PiActionContext,
  params: { command: string; reason: string; cwd?: string; timeout_seconds?: number },
  signal?: AbortSignal,
  options: HostShellToolOptions = {}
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
  if (isSafeDevCommand(request.command)) {
    // 用户 2026-11-19 定：常见开发命令（构建、测试、检查）不再问，仍记一条动作审计。
    const result = await executeSafePiAction(db, context, {
      actionType: HOST_SHELL_EXEC_ACTION, payload: { ...request, reason: params.reason, safe_dev: true }, rationale,
      riskOverride: { riskLevel: "medium", requiresConfirmation: false },
      execute: () => runHostShellCommand(request, signal)
    });
    return { mode: "safe_dev", ...asRecord(result) };
  }
  const program = alwaysAllowableProgram(request.command);
  if (program && isHostShellProgramAllowed(db, program)) {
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
      ...(program ? { always_allow_program: program } : {})
    },
    rationale
  }));
  const actionID = String(pending.action_id ?? pending.id ?? "");
  const initial = actionID ? getPiAction(db, actionID) : null;
  if (!initial) return { mode: "approval", status: "denied", note: bt("b.pi.tools.hostShellTool.12"), gate: pending };
  if (initial.status === "denied") return { mode: "approval", action_id: actionID, status: "denied", reason: initial.gate_reason };
  const settled = await waitForDecision(db, actionID, signal, options);
  return describeOutcome(settled, actionID);
}

async function waitForDecision(db: RunnerDatabase, id: string, signal: AbortSignal | undefined, options: HostShellToolOptions): Promise<PiAction | null> {
  const deadline = Date.now() + (options.approvalWaitMs ?? APPROVAL_WAIT_MS);
  const poll = options.pollMs ?? POLL_MS;
  let action = getPiAction(db, id);
  while (action && !FINISHED.has(action.status) && Date.now() < deadline && !signal?.aborted) {
    await new Promise(resolve => setTimeout(resolve, poll));
    action = getPiAction(db, id);
  }
  return action;
}

function describeOutcome(action: PiAction | null, id: string): Record<string, unknown> {
  if (!action) return { mode: "approval", action_id: id, status: "missing" };
  const result = parse(action.result_json);
  if (action.status === "completed") return { mode: "approved", action_id: id, status: "completed", approved_by: action.approved_by, ...result };
  if (action.status === "failed") return { mode: "approved", action_id: id, status: "failed", error: result.error ?? bt("b.pi.tools.hostShellTool.13") };
  if (FINISHED.has(action.status)) return { mode: "approval", action_id: id, status: action.status, note: bt("b.pi.tools.hostShellTool.14"), reason: result.reason ?? action.gate_reason };
  return {
    mode: "approval", action_id: id, status: action.status,
    note: bt("b.pi.tools.hostShellTool.15")
  };
}

function parse(text: string): Record<string, unknown> {
  try { return asRecord(JSON.parse(text)); } catch { return {}; }
}

