import { isAbsolute, relative, resolve } from "node:path";
import { normalizedRunEvent } from "../runEvents.ts";
import type { ApprovalDecision, ProviderEvent, ProviderRunInput } from "../types.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";
import { approvalPrompt, chosenOption, type ApprovalOption, type ApprovalPrompt } from "../core/approvalPrompt.ts";

export const PROVIDER = "antigravity" as const;

/** ACP tool kind：read/edit/delete/move/search/execute/think/fetch/switch_mode/other。 */
export type AgyToolCall = {
  args: Record<string, unknown>;
  kind: string;
  name: string;
  title: string;
  toolCallId: string;
};

export type AgyPermissionOption = { kind: string; optionId: string };

export type AgyPolicyDecision = "allow" | "ask" | "deny";

const READ_KINDS = new Set(["read", "search", "think", "fetch"]);
const WRITE_KINDS = new Set(["edit", "delete", "move"]);
const ROUTINE_COMMAND = /^(?:git\s+(?:status|diff|show|log)(?:\s|$)|(?:bun|npm|pnpm|yarn)\s+(?:test|run\s+(?:test|lint|build|format|check|typecheck))(?:\s|$)|(?:cargo|go)\s+(?:test|check|build)(?:\s|$)|(?:pytest|python3?\s+-m\s+pytest|swift\s+test|xcodebuild\b)|(?:ls|pwd|cat|head|tail|wc|grep|rg|find)(?:\s|$))/;

export function agyToolCall(value: unknown): AgyToolCall {
  const raw = objectValue(value);
  return {
    args: objectValue(raw.rawInput ?? raw.args),
    kind: cleanString(raw.kind) || "other",
    name: cleanString(raw.name) || "tool",
    title: cleanString(raw.title),
    toolCallId: cleanString(raw.toolCallId)
  };
}

export function agyToolCommand(call: Pick<AgyToolCall, "args">): string {
  return cleanString(call.args.CommandLine ?? call.args.command ?? call.args.cmd);
}

export function agyToolPaths(call: Pick<AgyToolCall, "args">, locations: unknown = undefined): string[] {
  const paths = [call.args.Path, call.args.path, call.args.TargetFile, call.args.AbsolutePath, call.args.file_path]
    .map(cleanString).filter(Boolean);
  if (Array.isArray(locations)) {
    for (const location of locations) {
      const path = cleanString(objectValue(location).path);
      if (path) paths.push(path);
    }
  }
  return [...new Set(paths)];
}

export function agyPathsOutside(paths: readonly string[], cwdValue: string): boolean {
  const cwd = cwdValue.trim();
  if (!isAbsolute(cwd)) return true;
  if (paths.length === 0) return true;
  return paths.some((path) => {
    const target = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
    const scoped = relative(resolve(cwd), target);
    return scoped.startsWith("..") || isAbsolute(scoped);
  });
}

/**
 * 玄武执行策略 → 单次工具调用决定。agy 以 strict 模式运行，所有工具都会经此回调：
 * - read-only：只放行读/搜类；
 * - provider-native-development：拒绝项目外写入；
 * - unattended：其余放行；ask-every-side-effect：副作用都转人工；默认只把敏感操作转人工。
 */
export type AgyRequestedPolicy = { access: string; approval: string };

/** 旧调用方只给 sandbox/approvalPolicy 时的等价请求；Provider Core 解析过的 policy 优先。 */
export function agyRequestedPolicy(input: Pick<ProviderRunInput, "policy" | "sandbox" | "approvalPolicy">): AgyRequestedPolicy {
  if (input.policy) return { access: input.policy.requested.access, approval: input.policy.requested.approval };
  const sandbox = cleanString(input.sandbox);
  const approval = cleanString(input.approvalPolicy);
  const access = sandbox === "read-only" ? "read-only" : sandbox === "danger-full-access" ? "unrestricted-host" : "provider-native-development";
  return { access, approval: approval === "never" ? "unattended" : approval === "untrusted" ? "ask-every-side-effect" : "ask-sensitive" };
}

/**
 * 共用模式下 agy 按用户的 toolPermission 放行工具；只有 strict 时每次调用都会来问。
 * 非 strict 时玄武管不住受限策略，只允许无人值守（且非只读）的运行，其余直接拒绝，不假装执行了策略。
 */
export function agyPolicyEnforceable(requested: AgyRequestedPolicy, toolPermission: string): boolean {
  if (toolPermission === "strict") return true;
  return requested.approval === "unattended" && requested.access !== "read-only";
}

export function agyPolicyNotEnforceableMessage(requested: AgyRequestedPolicy, toolPermission: string): string {
  return bt("b.providers.antigravity.permissions.1", { toolPermission, access: requested.access, approval: requested.approval }) +
    bt("b.providers.antigravity.permissions.2");
}

export function agyPolicyDecision(
  requested: AgyRequestedPolicy,
  call: AgyToolCall,
  cwd: string,
  locations?: unknown
): AgyPolicyDecision {
  const readKind = READ_KINDS.has(call.kind);
  const access = requested.access;
  if (access === "read-only") return readKind ? "allow" : "deny";
  if (readKind) return "allow";
  const writesOutside = WRITE_KINDS.has(call.kind) && agyPathsOutside(agyToolPaths(call, locations), cwd);
  if (access === "provider-native-development" && writesOutside) return "deny";
  if (requested.approval === "unattended") return "allow";
  if (requested.approval === "ask-every-side-effect") return "ask";
  return agyToolSensitivity(call, cwd, locations) === "routine" ? "allow" : "ask";
}

export function agyToolSensitivity(call: AgyToolCall, cwd: string, locations?: unknown): "routine" | "sensitive" {
  if (call.kind === "edit") return agyPathsOutside(agyToolPaths(call, locations), cwd) ? "sensitive" : "routine";
  if (call.kind !== "execute") return "sensitive";
  const command = agyToolCommand(call);
  if (/[;&|`$<>]/.test(command.replace(/\s2>&1\s*$/, ""))) return "sensitive";
  return ROUTINE_COMMAND.test(command.trim()) ? "routine" : "sensitive";
}

export function agyPermissionOutcome(options: readonly AgyPermissionOption[], allow: boolean): Record<string, unknown> {
  const wanted = allow ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of wanted) {
    const option = options.find((entry) => entry.kind === kind);
    if (option) return { outcome: { outcome: "selected", optionId: option.optionId } };
  }
  return allow
    ? { outcome: { outcome: "selected", optionId: options[0]?.optionId ?? "allow" } }
    : { outcome: { outcome: "cancelled" } };
}

export function agyPermissionOptions(value: unknown): AgyPermissionOption[] {
  if (!Array.isArray(value)) return [];
  return value.map(objectValue).map((option) => ({ kind: cleanString(option.kind), optionId: cleanString(option.optionId) }))
    .filter((option) => option.optionId !== "");
}

export function agyApprovalInputSummary(call: AgyToolCall, locations?: unknown): string {
  const command = agyToolCommand(call);
  const path = agyToolPaths(call, locations)[0] ?? "";
  return JSON.stringify({
    tool: call.name,
    kind: call.kind,
    ...(command ? { command: redactSensitiveText(command).slice(0, 160) } : {}),
    ...(path ? { path: redactSensitiveText(path).slice(0, 200) } : {})
  }).slice(0, 400);
}

type PendingApproval = {
  call: AgyToolCall;
  id: string;
  invocationRef: string;
  locations?: unknown;
  options: AgyPermissionOption[];
  resolve: (allow: boolean, decision: string, optionId?: string) => void;
  sessionRef: string;
  sink: ProviderRunInput["onEvent"];
  timer: ReturnType<typeof setTimeout>;
};

export function agyApprovalEvent(
  pending: Pick<PendingApproval, "call" | "id" | "invocationRef" | "locations" | "sessionRef">,
  method: "approval/requested" | "approval/resolved",
  status: string
): ProviderEvent {
  const session = pending.sessionRef ? { provider: PROVIDER, sessionId: pending.sessionRef } : undefined;
  const command = agyToolCommand(pending.call);
  const payload = {
    id: pending.id,
    method: "antigravity/session/request_permission",
    ...(method === "approval/resolved" ? { decision: status } : {}),
    params: {
      callback_owner_ref: pending.invocationRef,
      invocation_ref: pending.invocationRef,
      policy_revision: "xw.resolved-execution-policy.v1",
      threadId: pending.sessionRef,
      ...(command ? { command: redactSensitiveText(command).slice(0, 500) } : {}),
      reason: pending.call.title ? redactSensitiveText(pending.call.title).slice(0, 200) : undefined,
      tool_kind: pending.call.kind,
      tool_name: pending.call.name,
      tool_use_id: pending.call.toolCallId,
      tool_input_summary: agyApprovalInputSummary(pending.call, pending.locations)
    }
  };
  const resolved = method === "approval/resolved";
  return {
    ...(command ? { command } : {}),
    payload,
    provider: PROVIDER,
    raw: { method, payload },
    runEvent: normalizedRunEvent({
      kind: resolved ? "approval_resolved" : "approval_requested",
      method,
      outcome: resolved ? "running" : "waiting_approval",
      provider: PROVIDER,
      session
    }),
    session,
    status,
    type: "approval"
  };
}

/** agy 给的 ACP 选项映射成统一选项；id 就是 ACP optionId，原样交回。 */
export function agyApprovalPrompt(pending: Pick<PendingApproval, "call" | "id" | "locations" | "options">, timeoutMs: number): ApprovalPrompt {
  const kinds: Record<string, ApprovalOption["kind"]> = { allow_once: "allow_once", allow_always: "allow_always", reject_once: "deny" };
  const options = pending.options.flatMap((option): ApprovalOption[] => kinds[option.kind] ? [{ id: option.optionId, kind: kinds[option.kind]! }] : []);
  if (!options.some((option) => option.kind === "allow_once")) options.unshift({ id: "allow", kind: "allow_once" });
  if (!options.some((option) => option.kind === "deny")) options.push({ id: "deny", kind: "deny" });
  const command = agyToolCommand(pending.call);
  const path = agyToolPaths(pending.call, pending.locations)[0] ?? "";
  return approvalPrompt({ id: pending.id, tool: pending.call.name || pending.call.kind, detail: redactSensitiveText(command || path || pending.call.title), options, timeoutMs });
}

export type AgyApprovalOutcome = { allow: boolean; optionId?: string };

/** 把 ask 决定转成玄武审批；超时或中断按拒绝收口。 */
export class AgyApprovalBroker {
  private readonly pending = new Map<string, PendingApproval>();

  constructor(private readonly timeoutMs = 4 * 60_000 + 50_000) {}

  get size(): number {
    return this.pending.size;
  }

  request(input: {
    call: AgyToolCall;
    invocationRef: string;
    locations?: unknown;
    sessionRef: string;
    sink: ProviderRunInput["onEvent"];
    options?: AgyPermissionOption[];
  }): Promise<AgyApprovalOutcome> {
    const id = `${input.invocationRef}:${input.call.toolCallId || crypto.randomUUID()}`;
    const existing = this.pending.get(id);
    if (existing) existing.resolve(false, "superseded");
    return new Promise<AgyApprovalOutcome>((resolvePromise) => {
      const timer = setTimeout(() => entry.resolve(false, "timeout"), this.timeoutMs);
      timer.unref?.();
      const entry: PendingApproval = {
        ...input,
        options: input.options ?? [],
        id,
        timer,
        resolve: (allow, decision, optionId) => {
          if (this.pending.get(id) !== entry) return;
          this.pending.delete(id);
          clearTimeout(timer);
          entry.sink?.(agyApprovalEvent(entry, "approval/resolved", decision));
          resolvePromise({ allow, ...(optionId ? { optionId } : {}) });
        }
      };
      this.pending.set(id, entry);
      input.sink?.({ ...agyApprovalEvent(entry, "approval/requested", "pending"), approvalPrompt: agyApprovalPrompt(entry, this.timeoutMs) });
    });
  }

  async resolveApproval(requestId: string, decision: ApprovalDecision): Promise<void> {
    const entry = this.pending.get(requestId.trim());
    if (!entry) throw new Error(`Antigravity approval request is not pending: ${requestId.trim()}`);
    if (decision.option) {
      const option = chosenOption(agyApprovalPrompt(entry, this.timeoutMs), decision);
      if (!option) throw new Error(`unknown approval option: ${decision.option}`);
      const allow = option.kind !== "deny";
      // 只有 agy 自己给的 optionId 才原样交回；补出来的「允许 / 拒绝」走默认映射。
      const native = entry.options.some((entryOption) => entryOption.optionId === option.id);
      entry.resolve(allow, allow ? "approve" : "deny", native ? option.id : undefined);
      return;
    }
    const approved = ["approve", "approved", "allow", "accept", "yes"].includes(cleanString(decision.decision).toLowerCase());
    entry.resolve(approved, approved ? "approve" : "deny");
  }

  rejectInvocation(invocationRef: string, reason: string): void {
    for (const entry of [...this.pending.values()]) {
      if (entry.invocationRef === invocationRef) entry.resolve(false, reason);
    }
  }

  rejectAll(reason: string): void {
    for (const entry of [...this.pending.values()]) entry.resolve(false, reason);
  }
}
