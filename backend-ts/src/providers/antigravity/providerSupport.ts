import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname } from "node:path";
import type { ProviderEvent, ProviderPromptImage } from "../types.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { AcpRemoteError, type AcpTransport } from "./acpTransport.ts";
import type { AgyToolState } from "./events.ts";
import { agyPermissionOptions, agyPermissionOutcome, type AgyRequestedPolicy } from "./permissions.ts";
import { AGY_HISTORY_UPDATE_LIMIT, agySessionInfo, type AgySessionInfo } from "./sessionHistory.ts";

export type ActiveInvocation = {
  cwd: string;
  interrupted: boolean;
  interruptReason: string;
  invocationRef: string;
  requested: AgyRequestedPolicy;
  sessionId: string;
  sink?: (event: ProviderEvent) => void;
  tools: Map<string, AgyToolState>;
  touch: () => void;
  forceInterrupt?: () => void;
};

export type AgyModelInfo = { id: string; name: string };

const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const ACP_INVALID_PARAMS = -32602;
const REPLAYED_UPDATES = ["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"];

export function promptImages(images: readonly ProviderPromptImage[] | undefined): Array<Record<string, unknown>> {
  if (!images?.length) return [];
  return images.flatMap((image) => {
    const mimeType = IMAGE_MIME[extname(image.path).toLowerCase()];
    if (!mimeType) return [];
    try {
      return [{ type: "image", mimeType, data: readFileSync(image.path).toString("base64") }];
    } catch {
      return [];
    }
  });
}

export function assertUsableCwd(cwd: string): void {
  if (!cwd) throw new Error("Antigravity execution requires a working directory");
  try {
    if (statSync(cwd).isDirectory()) return;
  } catch {
    // fall through
  }
  throw new Error(`Antigravity working directory does not exist: ${cwd}`);
}

export function isMissingSession(error: unknown): boolean {
  return error instanceof AcpRemoteError
    ? error.code === ACP_INVALID_PARAMS && /not found/i.test(error.message)
    : error instanceof Error && /session not found/i.test(error.message);
}

export function normalizeLimit(value: number | undefined): number {
  if (!Number.isSafeInteger(value) || (value ?? 0) <= 0) return 50;
  return Math.min(value!, 100);
}

export async function listAgySessions(transport: AcpTransport, cwd = ""): Promise<AgySessionInfo[]> {
  const sessions: AgySessionInfo[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page += 1) {
    const result = objectValue(await transport.request("session/list", { ...(cwd ? { cwd } : {}), ...(cursor ? { cursor } : {}) }));
    for (const entry of Array.isArray(result.sessions) ? result.sessions : []) {
      const info = agySessionInfo(entry);
      if (info) sessions.push(info);
    }
    cursor = cleanString(result.nextCursor);
    if (!cursor) break;
  }
  return sessions.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/** 用独立的短命进程回放历史，避免 session/load 干扰主进程里正在跑的会话。 */
export async function replayAgySession(
  reader: AcpTransport,
  sessionId: string,
  cwd: string
): Promise<{ model: string; truncated: boolean; updates: Array<Record<string, unknown>> }> {
  const updates: Array<Record<string, unknown>> = [];
  let truncated = false;
  reader.onNotification((message) => {
    if (message.method !== "session/update" || cleanString(message.params.sessionId) !== sessionId) return;
    const update = objectValue(message.params.update);
    if (!REPLAYED_UPDATES.includes(cleanString(update.sessionUpdate))) return;
    if (updates.length >= AGY_HISTORY_UPDATE_LIMIT) {
      truncated = true;
      return;
    }
    updates.push(update);
  });
  reader.setRequestHandler(async (request) => {
    if (request.method === "session/request_permission") return agyPermissionOutcome(agyPermissionOptions(request.params.options), false);
    throw new AcpRemoteError(request.method, -32601, `Xuanwu does not provide ${request.method}`);
  });
  try {
    const result = objectValue(await reader.request("session/load", { sessionId, cwd: cwd || homedir(), mcpServers: [] }, 120_000));
    return { model: cleanString(objectValue(result.models).currentModelId), truncated, updates };
  } catch (error) {
    if (isMissingSession(error)) return { model: "", truncated: false, updates: [] };
    throw error;
  } finally {
    await reader.stop(500).catch(() => undefined);
  }
}

/** session/new|resume 结果里的模型目录与思考档位。 */
export function agyModelCatalog(result: Record<string, unknown>): { current: string; models: AgyModelInfo[]; thoughtLevels: string[] } {
  const models = objectValue(result.models);
  const available = Array.isArray(models.availableModels) ? models.availableModels.map(objectValue) : [];
  const options = Array.isArray(result.configOptions) ? result.configOptions.map(objectValue) : [];
  const thought = options.find((option) => cleanString(option.id) === "thought_level");
  return {
    current: cleanString(models.currentModelId),
    models: available.map((entry) => ({ id: cleanString(entry.modelId), name: cleanString(entry.name) })).filter((entry) => entry.id),
    thoughtLevels: thought && Array.isArray(thought.options)
      ? thought.options.map((option) => cleanString(objectValue(option).value)).filter(Boolean)
      : []
  };
}
