import { providerSessionDetail, providerSessionSummary, type ProviderSessionDetailView, type ProviderSessionTurn, type ProviderSessionView } from "../core/sessionView.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { agyContentText, agyTranscriptToolItem } from "./events.ts";
import { agyToolCall, PROVIDER } from "./permissions.ts";

export type AgySessionInfo = {
  cwd: string;
  sessionId: string;
  title: string;
  updatedAt: string;
};

export const AGY_HISTORY_UPDATE_LIMIT = 4000;

export function agySessionInfo(value: unknown): AgySessionInfo | undefined {
  const raw = objectValue(value);
  const sessionId = cleanString(raw.sessionId);
  if (!sessionId) return undefined;
  return { cwd: cleanString(raw.cwd), sessionId, title: cleanString(raw.title), updatedAt: cleanString(raw.updatedAt) };
}

function seconds(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

export function publicAgySessionSummary(info: AgySessionInfo, running = false): ProviderSessionView {
  const name = redactSensitiveText(info.title || "Antigravity session");
  return providerSessionSummary(PROVIDER, {
    sessionRef: info.sessionId,
    name,
    preview: name,
    cwd: info.cwd,
    status: running ? "running" : "idle",
    isRunning: running,
    createdAt: seconds(info.updatedAt),
    updatedAt: seconds(info.updatedAt)
  });
}

/**
 * session/load 以 session/update 通知回放整段历史；把回放折叠成 xw.provider-session.v1 turns。
 * 每段 user_message_chunk 开启新 turn；连续的 agent/thought 块合并成一条消息。
 */
export function agyTranscriptTurns(updates: ReadonlyArray<Record<string, unknown>>, cwd = ""): ProviderSessionTurn[] {
  const turns: ProviderSessionTurn[] = [];
  const tools = new Map<string, Record<string, unknown>>();
  let open: { kind: "user" | "agent" | "reasoning"; item: Record<string, unknown> } | undefined;
  const currentTurn = () => {
    if (turns.length === 0) turns.push({ id: `antigravity-turn-1`, items: [] });
    return turns.at(-1)!;
  };
  updates.forEach((update, index) => {
    const kind = cleanString(update.sessionUpdate);
    if (kind === "user_message_chunk") {
      const text = redactSensitiveText(agyContentText(update.content));
      if (open?.kind === "user") {
        const content = open.item.content as Array<Record<string, unknown>>;
        content[0]!.text = `${String(content[0]!.text ?? "")}${text}`;
        return;
      }
      turns.push({ id: `antigravity-turn-${turns.length + 1}`, items: [] });
      open = { kind: "user", item: { id: `antigravity-user-${index}`, type: "userMessage", content: [{ type: "input_text", text }] } };
      currentTurn().items.push(open.item);
      return;
    }
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const text = redactSensitiveText(agyContentText(update.content));
      const itemKind = kind === "agent_message_chunk" ? "agent" : "reasoning";
      if (open?.kind === itemKind) {
        if (itemKind === "agent") open.item.text = `${String(open.item.text ?? "")}${text}`;
        else {
          const content = open.item.content as Array<Record<string, unknown>>;
          content[0]!.text = `${String(content[0]!.text ?? "")}${text}`;
        }
        return;
      }
      open = itemKind === "agent"
        ? { kind: "agent", item: { id: `antigravity-agent-${index}`, type: "agentMessage", text } }
        : { kind: "reasoning", item: { id: `antigravity-reasoning-${index}`, type: "reasoning", content: [{ type: "text", text }] } };
      currentTurn().items.push(open.item);
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      open = undefined;
      const toolCallId = cleanString(update.toolCallId);
      const previous = toolCallId ? tools.get(toolCallId) : undefined;
      const merged = { ...(previous ?? {}), ...update };
      const status = cleanString(merged.status);
      if (status !== "completed" && status !== "failed") {
        if (toolCallId) tools.set(toolCallId, merged);
        return;
      }
      const item = agyTranscriptToolItem({ call: agyToolCall(merged), locations: merged.locations, startedAt: 0 }, merged, cwd);
      const turn = currentTurn();
      const existing = turn.items.findIndex((entry) => entry.id === item.id);
      if (existing >= 0) turn.items[existing] = item;
      else turn.items.push(item);
      if (toolCallId) tools.set(toolCallId, merged);
    }
  });
  return turns.filter((turn) => turn.items.length > 0);
}

export function publicAgySessionDetail(
  sessionId: string,
  info: AgySessionInfo | undefined,
  updates: ReadonlyArray<Record<string, unknown>>,
  options: { model?: string; running?: boolean; truncated?: boolean; extensions?: Record<string, unknown> } = {}
): ProviderSessionDetailView {
  const cwd = info?.cwd ?? "";
  const turns = agyTranscriptTurns(updates, cwd);
  const firstUser = turns.flatMap((turn) => turn.items).find((item) => item.type === "userMessage");
  const preview = cleanString(objectValue((firstUser?.content as unknown[] | undefined)?.[0]).text).slice(0, 200);
  const name = redactSensitiveText(info?.title || preview || "Antigravity session");
  return providerSessionDetail(PROVIDER, {
    sessionRef: sessionId,
    name,
    preview: preview || name,
    cwd,
    status: options.running ? "running" : "idle",
    isRunning: options.running === true,
    createdAt: seconds(info?.updatedAt ?? ""),
    updatedAt: seconds(info?.updatedAt ?? ""),
    ...(options.model ? { model: options.model } : {}),
    turns,
    extensions: {
      history: { loaded_updates: updates.length, limit: AGY_HISTORY_UPDATE_LIMIT, truncated: options.truncated === true },
      ...(options.extensions ?? {})
    }
  });
}
