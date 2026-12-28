import { providerSessionStartedEvent } from "../core/sessionLifecycle.ts";
import { ProviderInterruptedError, type ProviderRunInput, type ProviderRunResult } from "../types.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";
import { AcpRemoteError, type AcpAgentRequest, type AcpNotification, type AcpTransport } from "./acpTransport.ts";
import {
  AGY_PROMPT_SETTLED,
  agyCompletedEvent,
  agyErrorEvent,
  agyInterruptedEvent,
  agyMessageCompletedEvent,
  agyMessageDeltaEvent,
  agySession,
  agyToolCompletedEvent,
  agyTranscriptToolItem,
  classifyAgyFailure,
  type AgyToolState
} from "./events.ts";
import { type AgyApprovalBroker, agyPermissionOptions, agyPermissionOutcome, agyPolicyDecision, agyPolicyEnforceable, agyPolicyNotEnforceableMessage, agyRequestedPolicy, agyToolCall, PROVIDER } from "./permissions.ts";
import { agyModelCatalog, assertUsableCwd, promptImages, type ActiveInvocation } from "./providerSupport.ts";

export type AgyExecuteInput = Pick<ProviderRunInput, "cwd" | "prompt" | "images" | "model" | "reasoningEffort" | "policy" | "approvalPolicy" | "sandbox" | "onEvent"> & { /** 没选模型时沿用的那个，agy 现在还有才用。 */ keepModel?: string };

export type AgyInvocationHost = {
  active: Map<string, ActiveInvocation>;
  approvals: AgyApprovalBroker;
  defaultModel: string;
  inactivityMs: number;
  /** 当前生效的 agy toolPermission（隔离模式恒为 strict）。 */
  toolPermission(): string;
  thoughtLevels(): string[];
  rememberModels(result: Record<string, unknown>): void;
};

/** 单次 prompt：建/续会话 → 设置模型 → session/prompt 直到 stopReason；中断、断进程、无活动都收口为终态事件。 */
export function assertAgyPolicyEnforceable(host: Pick<AgyInvocationHost, "toolPermission">, input: AgyExecuteInput): void {
  const requested = agyRequestedPolicy(input);
  const permission = host.toolPermission();
  if (!agyPolicyEnforceable(requested, permission)) throw new Error(agyPolicyNotEnforceableMessage(requested, permission));
}

export async function executeAgyPrompt(
  host: AgyInvocationHost,
  transport: AcpTransport,
  input: AgyExecuteInput,
  resume = ""
): Promise<ProviderRunResult> {
  const cwd = cleanString(input.cwd);
  assertUsableCwd(cwd);
  if (!cleanString(input.prompt)) throw new Error("Antigravity prompt must not be empty");
  if (resume && host.active.has(resume)) throw new Error(`Antigravity session ${resume} is already running`);
  let sessionId = resume;
  let model = cleanString(input.model);
  if (resume) {
    const resumed = objectValue(await transport.request("session/resume", { sessionId: resume, cwd, mcpServers: [] }));
    if (!model && agyModelCatalog(resumed).models.some((one) => one.id === input.keepModel)) model = input.keepModel!;
  } else {
    const created = objectValue(await transport.request("session/new", { cwd, mcpServers: [] }));
    host.rememberModels(created);
    sessionId = cleanString(created.sessionId);
    if (!sessionId) throw new Error("agy acp session/new returned no session id");
  }
  const invocationRef = `agy-acp-${crypto.randomUUID()}`;
  const sink = input.onEvent;
  // 一开工就带上轮次编号：中途断掉时，恢复要靠它续接。
  const session = agySession(sessionId, invocationRef);
  sink?.(providerSessionStartedEvent(PROVIDER, sessionId, {
    method: resume ? "antigravity/session_resumed" : "antigravity/session_started",
    metadata: { model: model || host.defaultModel, transport: "acp" },
    turnId: invocationRef
  }));
  let inactivity: ReturnType<typeof setTimeout> | undefined;
  let failLocal: ((error: Error) => void) | undefined;
  const localFailure = new Promise<never>((_, reject) => { failLocal = reject; });
  localFailure.catch(() => undefined);
  const active: ActiveInvocation = {
    cwd,
    interrupted: false,
    interruptReason: "",
    invocationRef,
    message: "",
    messages: 0,
    requested: agyRequestedPolicy(input),
    sessionId,
    sink,
    tools: new Map(),
    touch: () => {
      if (inactivity) clearTimeout(inactivity);
      inactivity = setTimeout(() => {
        active.cancel();
        failLocal?.(new Error(`agy acp session had no activity for ${host.inactivityMs}ms`));
      }, host.inactivityMs);
      inactivity.unref?.();
    },
    cancel: () => transport.notify("session/cancel", { sessionId }),
    forceInterrupt: () => failLocal?.(new ProviderInterruptedError(active.interruptReason || "Antigravity session interrupted by host"))
  };
  let promptEnded = false;
  let prompt: Promise<unknown> | undefined;
  const offExit = transport.onExit((reason) => failLocal?.(new Error(reason)));
  host.active.set(sessionId, active);
  active.touch();
  try {
    await applyAgySettings(transport, sessionId, { ...input, model }, host);
    const blocks = [{ type: "text", text: input.prompt }, ...promptImages(input.images)];
    prompt = transport.requestUntilSettled("session/prompt", { sessionId, prompt: blocks });
    const result = objectValue(await Promise.race([prompt, localFailure]));
    promptEnded = true;
    const stopReason = cleanString(result.stopReason) || "end_turn";
    if (active.interrupted || stopReason === "cancelled") {
      throw new ProviderInterruptedError(active.interruptReason || "Antigravity prompt was cancelled");
    }
    if (stopReason === "refusal") throw new Error("Antigravity model refused the request");
    const notice = result.usage ? "" : agyBlockedNotice(active);
    if (notice) {
      active.message = "";
      throw new Error(notice);
    }
    flushAgyMessage(active);
    sink?.(agyCompletedEvent(agySession(sessionId, invocationRef), result.usage, stopReason));
    return { runId: invocationRef, session: { provider: PROVIDER, sessionId, turnId: invocationRef } };
  } catch (error) {
    flushAgyMessage(active);
    if (active.interrupted || error instanceof ProviderInterruptedError) {
      const reason = active.interruptReason || (error instanceof Error ? error.message : "interrupted");
      // 本地等待超时也会抛中断，只有收到 ACP 回复才能确认它不会接着改文件。
      sink?.({ ...agyInterruptedEvent(session, reason), payload: { promptEnded } });
      // 等不及先收了尾的，它后来真停了（或进程退了）再补一声。
      if (!promptEnded) {
        const settled = () => sink?.({ provider: PROVIDER, raw: { method: AGY_PROMPT_SETTLED }, session, type: "raw" });
        void prompt?.then(settled, settled);
      }
      throw error instanceof ProviderInterruptedError ? error : new ProviderInterruptedError(reason);
    }
    const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
    sink?.(agyErrorEvent(message, session, "antigravity/session/prompt", classifyAgyFailure(message).retryable));
    throw new Error(message);
  } finally {
    if (inactivity) clearTimeout(inactivity);
    offExit();
    host.approvals.rejectInvocation(invocationRef, "Antigravity invocation finished while approval was pending");
    if (host.active.get(sessionId) === active) host.active.delete(sessionId);
  }
}

/** 账号要验证这类，agy 只回一句 ⚠ 提示，照样报 end_turn，也没有用量。什么都没做，不能算做完。 */
function agyBlockedNotice(active: ActiveInvocation): string {
  const said = active.message.trim();
  if (active.worked || active.messages > 0 || !said.startsWith("⚠")) return "";
  return /verification required/i.test(said) ? bt("b.providers.antigravity.account.verify") : said;
}

async function applyAgySettings(transport: AcpTransport, sessionId: string, input: AgyExecuteInput, host: AgyInvocationHost): Promise<void> {
  const model = cleanString(input.model) || host.defaultModel;
  if (model && model !== "default" && model !== "codex-default") {
    await transport.request("session/set_model", { sessionId, modelId: model });
  }
  const effort = cleanString(input.reasoningEffort).toLowerCase();
  if (effort && host.thoughtLevels().includes(effort)) {
    await transport.request("session/set_config_option", { sessionId, configId: "thought_level", value: effort });
  }
}

function flushAgyMessage(invocation: ActiveInvocation): void {
  const text = invocation.message.trim();
  invocation.message = "";
  if (!text) return;
  invocation.messages += 1;
  invocation.sink?.(agyMessageCompletedEvent(`${invocation.invocationRef}-message-${invocation.messages}`, text,
    agySession(invocation.sessionId, invocation.invocationRef)));
}

/** 正在跑的会话的 session/update：消息增量直接转发，工具调用在终态时投影成一条 item。 */
export function handleAgyNotification(active: Map<string, ActiveInvocation>, message: AcpNotification): void {
  if (message.method !== "session/update") return;
  const sessionId = cleanString(message.params.sessionId);
  const invocation = active.get(sessionId);
  if (!invocation) return;
  invocation.touch();
  const update = objectValue(message.params.update);
  const kind = cleanString(update.sessionUpdate);
  const session = agySession(sessionId, invocation.invocationRef);
  if (kind === "agent_message_chunk") {
    const content = objectValue(update.content);
    const text = typeof content.text === "string" ? content.text : "";
    invocation.message += text;
    if (text) invocation.sink?.(agyMessageDeltaEvent(text, session));
    return;
  }
  if (kind !== "tool_call" && kind !== "tool_call_update") return;
  invocation.worked = true;
  flushAgyMessage(invocation);
  const toolCallId = cleanString(update.toolCallId);
  if (!toolCallId) return;
  const previous = invocation.tools.get(toolCallId);
  const merged = { ...(previous ? { ...previous.call, rawInput: previous.call.args } : {}), ...update };
  const state: AgyToolState = {
    call: agyToolCall(merged),
    locations: update.locations ?? previous?.locations,
    startedAt: previous?.startedAt ?? Date.now()
  };
  const status = cleanString(update.status);
  if (status === "completed" || status === "failed") {
    invocation.tools.delete(toolCallId);
    const item = agyTranscriptToolItem(state, update, invocation.cwd, Math.max(0, Date.now() - state.startedAt));
    invocation.sink?.(agyToolCompletedEvent(item, session));
    return;
  }
  invocation.tools.set(toolCallId, state);
}

/** agy 以 strict 运行：每个工具调用都来问；按策略放行/拒绝，ask 转玄武审批。 */
export async function answerAgyPermission(
  active: Map<string, ActiveInvocation>,
  approvals: AgyApprovalBroker,
  request: AcpAgentRequest
): Promise<unknown> {
  if (request.method !== "session/request_permission") {
    throw new AcpRemoteError(request.method, -32601, `Xuanwu does not provide ${request.method}`);
  }
  const options = agyPermissionOptions(request.params.options);
  const invocation = active.get(cleanString(request.params.sessionId));
  if (!invocation || invocation.interrupted) return agyPermissionOutcome(options, false);
  invocation.touch();
  const toolCall = objectValue(request.params.toolCall);
  const call = agyToolCall(toolCall);
  const decision = agyPolicyDecision(invocation.requested, call, invocation.cwd, toolCall.locations);
  if (decision !== "ask") return agyPermissionOutcome(options, decision === "allow");
  const outcome = await approvals.request({
    call,
    invocationRef: invocation.invocationRef,
    locations: toolCall.locations,
    sessionRef: invocation.sessionId,
    sink: invocation.sink,
    options
  });
  invocation.touch();
  if (outcome.optionId && outcome.allow && !invocation.interrupted) return { outcome: { outcome: "selected", optionId: outcome.optionId } };
  if (outcome.optionId && !outcome.allow) return { outcome: { outcome: "selected", optionId: outcome.optionId } };
  return agyPermissionOutcome(options, outcome.allow && !invocation.interrupted);
}
