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

export const HOST_SHELL_TOOL_NAMES = ["host_shell"] as const;

/** 等用户批准的时长。超时后卡片仍然有效（到 lease 截止），批准后照样执行，结果记在动作记录里。 */
const APPROVAL_WAIT_MS = 10 * 60_000;
/** 卡片本身的有效期：过了就算批准也不跑，避免隔天误点执行旧命令。 */
const APPROVAL_LEASE_MS = 30 * 60_000;
const POLL_MS = 1000;
const FINISHED = new Set(["completed", "failed", "rejected", "denied", "expired", "cancelled", "superseded"]);

const parameters = Type.Object({
  command: Type.String({ minLength: 1, maxLength: HOST_SHELL_MAX_COMMAND_CHARS, description: "要执行的命令，按用户登录 Shell（-lc）解释" }),
  reason: Type.String({ minLength: 1, maxLength: 300, description: "一句话说明为什么要跑，会显示在给用户的批准卡上" }),
  cwd: Type.Optional(Type.String({ description: "绝对路径或 ~/ 开头；默认用户主目录" })),
  timeout_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: HOST_SHELL_MAX_TIMEOUT_SECONDS }))
}, { additionalProperties: false });

export type HostShellToolOptions = { approvalWaitMs?: number; pollMs?: number };

export function createHostShellTools(
  db: RunnerDatabase, context: PiActionContext, options: HostShellToolOptions = {}
): ToolDefinition[] {
  const tool: ToolDefinition<typeof parameters> = {
    name: "host_shell",
    label: "Run Shell Command",
    description: [
      "在玄武中心所在的机器（用户的 Mac mini）上执行一条 Shell 命令，返回退出码和输出。",
      "用于安装工具或技能（例如用户给的 install.sh / brew / npm -g）、运行已启用技能自带的脚本（cwd 用 skill_use 返回的 base_directory，不要往里写文件）、查看本机环境、排查本机问题。",
      "简单只读命令（ls、cat、rg、git status/log/diff、xx --version 等）和常见开发命令（git fetch、bun/npm/pnpm test、run build/lint/typecheck、cargo/go test、tsc --noEmit 等）直接执行；参数里的通配符、正则放在单引号里即可。用户点过「以后都允许」的程序，单条简单命令也直接执行；删文件、git push、部署、改系统设置等其余命令会给用户发一张批准卡，批准后才执行，本工具最多等 10 分钟。",
      "能拆开的就拆成单条简单命令（不要用 ;、&&、管道把查看类命令串起来），这样更可能直接执行、少打扰用户。",
      "用户拒绝或没批准时不要换个写法重试同一件事，直接告诉用户。",
      "改代码仓库、跑测试、写功能仍然要建 Work 交给 coding agent，不要用本工具代替。",
      `默认超时 ${HOST_SHELL_DEFAULT_TIMEOUT_SECONDS} 秒；命令不能交互（stdin 关闭），需要交互或浏览器授权的步骤要请用户自己完成。`
    ].join(""),
    parameters,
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
  const rationale = `${params.reason.trim()}\n命令：${shown}\n目录：${request.cwd}`;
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
  if (!initial) return { mode: "approval", status: "denied", note: "没能生成批准卡", gate: pending };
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
  if (action.status === "failed") return { mode: "approved", action_id: id, status: "failed", error: result.error ?? "执行失败" };
  if (FINISHED.has(action.status)) return { mode: "approval", action_id: id, status: action.status, note: "用户没有批准，命令没有执行。", reason: result.reason ?? action.gate_reason };
  return {
    mode: "approval", action_id: id, status: action.status,
    note: "批准卡已发给用户，还没处理。命令尚未执行；用户批准后会自动执行（30 分钟内有效）。告诉用户去 App 或网页批准即可，不要重复发起。"
  };
}

function parse(text: string): Record<string, unknown> {
  try { return asRecord(JSON.parse(text)); } catch { return {}; }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
