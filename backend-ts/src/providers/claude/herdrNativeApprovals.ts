import { normalizedRunEvent } from "../runEvents.ts";
import type { ApprovalDecision, ProviderEvent, SessionRef } from "../types.ts";
import { approvalPrompt, chosenOption, type ApprovalOption, type ApprovalPrompt } from "../core/approvalPrompt.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, firstText } from "../../util/values.ts";
import type { HookBody } from "./herdrHooks.ts";

/** hook 命令的 curl 上限是 310 秒；留出余量，赶在 Claude 放弃 hook 之前给出答复。 */
export const NATIVE_APPROVAL_TIMEOUT_MS = 4 * 60_000 + 50_000;

type Pending = {
  id: string;
  invocationRef: string;
  prompt: ApprovalPrompt;
  suggestions: unknown[];
  emit: (event: ProviderEvent) => void;
  session: () => SessionRef | undefined;
  resolve: (output: Record<string, unknown>) => void;
  timer: ReturnType<typeof setTimeout>;
};

/**
 * 续聊进用户自己会话的 Claude 保留它原本的权限模式（不加玄武的 PreToolUse 闸门）。
 * Claude 自己要弹授权时，PermissionRequest hook 把请求连同它给的选项（含「以后都允许」规则建议）交给 App / 桌宠，
 * 用户挑一个再原样答复；到点没人答按拒绝收口，不让 hook 超时后卡在看不见的终端里。
 */
export class HerdrNativeApprovals {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly timeoutMs = NATIVE_APPROVAL_TIMEOUT_MS) {}

  request(invocationRef: string, body: HookBody, emit: (event: ProviderEvent) => void, session: () => SessionRef | undefined): Promise<Record<string, unknown>> {
    const id = `${invocationRef}:${cleanString(body.tool_use_id) || crypto.randomUUID()}`;
    const suggestions = Array.isArray(body.permission_suggestions) ? body.permission_suggestions : [];
    const toolName = cleanString(body.tool_name) || "tool";
    const options: ApprovalOption[] = [{ id: "allow_once", kind: "allow_once" }];
    const rule = suggestionRule(suggestions);
    if (suggestions.length) options.push({ id: "allow_always", kind: "allow_always", ...(rule ? { rule } : {}) });
    options.push({ id: "deny", kind: "deny" });
    const prompt = approvalPrompt({ id, tool: toolName, detail: toolDetail(body.tool_input), options, timeoutMs: this.timeoutMs });
    this.pending.get(id)?.resolve(denied("superseded"));
    return new Promise((resolve) => {
      const entry: Pending = {
        id, invocationRef, prompt, suggestions, emit, session,
        resolve: (output) => {
          if (this.pending.get(id) !== entry) return;
          this.pending.delete(id);
          clearTimeout(entry.timer);
          resolve(output);
        },
        timer: setTimeout(() => this.finish(entry, denied("Claude approval timed out"), "timeout"), this.timeoutMs)
      };
      entry.timer.unref?.();
      this.pending.set(id, entry);
      emit({ ...approvalEvent(entry, "approval/requested", "pending"), approvalPrompt: prompt });
    });
  }

  has(id: string): boolean { return this.pending.has(id.trim()); }

  resolve(id: string, decision: ApprovalDecision): void {
    const entry = this.pending.get(id.trim());
    if (!entry) throw new Error(`Claude approval request is not pending: ${id.trim()}`);
    const option = chosenOption(entry.prompt, decision);
    if (!option) throw new Error(`unknown approval option: ${decision.option ?? decision.decision}`);
    const output = option.kind === "deny" ? denied("The user denied this tool use")
      : { behavior: "allow", ...(option.kind === "allow_always" && entry.suggestions.length ? { updatedPermissions: entry.suggestions } : {}) };
    this.finish(entry, output, option.kind === "deny" ? "deny" : "approve");
  }

  rejectInvocation(invocationRef: string, reason: string): void {
    for (const entry of [...this.pending.values()]) if (entry.invocationRef === invocationRef) this.finish(entry, denied(reason), "cancel");
  }

  rejectAll(reason: string): void {
    for (const entry of [...this.pending.values()]) this.finish(entry, denied(reason), "cancel");
  }

  private finish(entry: Pending, decision: Record<string, unknown>, status: string): void {
    if (this.pending.get(entry.id) !== entry) return;
    entry.resolve({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
    try { entry.emit(approvalEvent(entry, "approval/resolved", status)); } catch { /* 事件只是展示 */ }
  }
}

function denied(message: string) { return { behavior: "deny", message: redactSensitiveText(message) }; }

function toolDetail(input: unknown): string {
  const value = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const text = firstText(value.command, value.cmd, value.file_path, value.path, value.notebook_path, value.url, value.pattern);
  return redactSensitiveText(text || JSON.stringify(value).slice(0, 400));
}

/** 把 Claude 的规则建议写成一行，如 `Bash(git status:*)`；看不懂的形状就不写，只说「以后都允许」。 */
function suggestionRule(suggestions: unknown[]): string {
  const rules: string[] = [];
  for (const suggestion of suggestions) {
    const value = suggestion && typeof suggestion === "object" ? suggestion as Record<string, unknown> : {};
    if (value.type === "addDirectories" && Array.isArray(value.directories)) rules.push(...value.directories.map(String));
    if (value.type === "setMode" && typeof value.mode === "string") rules.push(`mode: ${value.mode}`);
    if (Array.isArray(value.rules)) {
      for (const rule of value.rules) {
        const item = rule && typeof rule === "object" ? rule as Record<string, unknown> : {};
        const tool = cleanString(item.toolName);
        if (tool) rules.push(item.ruleContent ? `${tool}(${cleanString(item.ruleContent)})` : tool);
      }
    }
  }
  return redactSensitiveText(rules.join(", "));
}

function approvalEvent(entry: Pending, method: "approval/requested" | "approval/resolved", status: string): ProviderEvent {
  const session = entry.session();
  const payload = { id: entry.id, method: "claude/PermissionRequest", params: { invocation_ref: entry.invocationRef, tool_name: entry.prompt.tool, threadId: session?.sessionId ?? "", turnId: session?.turnId ?? "" } };
  const resolved = method === "approval/resolved";
  return {
    provider: "claude", type: "approval", status, session, payload, raw: { method, payload },
    runEvent: normalizedRunEvent({ kind: resolved ? "approval_resolved" : "approval_requested", method, outcome: resolved ? "running" : "waiting_approval", provider: "claude", session })
  };
}
