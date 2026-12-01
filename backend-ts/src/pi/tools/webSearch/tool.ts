import { dirname } from "node:path";
import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../../db/database.ts";
import { readLocalSettingsSync } from "../../../config/localSettings.ts";
import { createDatabaseSecretService } from "../../../security/secrets/service.ts";
import { formatUntrustedContent } from "../../../security/promptInjectionDefense.ts";
import { recordBrainEvent } from "../../brain/brainLedger.ts";
import { searchWeb } from "./client.ts";
import { bt } from "../../../i18n/text.ts";

const stateDirs = new WeakMap<RunnerDatabase, string>();

/** 设置接口按 config.stateDir 读写；工具须用同一目录，XUANWU_DB 不在 stateDir 时也一致。 */
export function configureWebSearchStateDirectory(db: RunnerDatabase, stateDir?: string): void {
  if (stateDir) stateDirs.set(db, stateDir);
}

function searchConfig(db: RunnerDatabase) {
  const stateDir = stateDirs.get(db) ?? dirname(db.path);
  const settings = readLocalSettingsSync(stateDir).integrations?.webSearch;
  if (!settings?.enabled) return undefined;
  if (!["tavily", "brave", "searxng", "custom"].includes(settings.provider)) return undefined;
  if (["searxng", "custom"].includes(settings.provider) && !settings.endpoint) return undefined;
  const secrets = createDatabaseSecretService(db, { stateDir });
  if (settings.apiKeyRef && secrets.describe(settings.apiKeyRef)?.status !== "active") return undefined;
  const apiKey = secrets.resolveOptional(settings.apiKeyRef || "");
  if (["tavily", "brave"].includes(settings.provider) && !apiKey) return undefined;
  return { ...settings, apiKey };
}

export function createChatWebSearchTools(
  db: RunnerDatabase, selection: { promptProfile: string; chatToolMode?: string }, projectId?: string
): ToolDefinition[] {
  if (selection.promptProfile !== "chat" || selection.chatToolMode === "review" || !searchConfig(db)) return [];
  return [createWebSearchTool(db, projectId)];
}

export function createWebSearchTool(db: RunnerDatabase, projectId?: string): ToolDefinition {
  return {
    name: "web_search", label: bt("b.pi.tools.webSearch.tool.1"),
    description: bt("b.pi.tools.webSearch.tool.2"),
    parameters: Type.Object({ query: Type.String({ minLength: 1 }), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10, default: 5 })) }),
    async execute(_id, params) {
      let ok = false;
      try {
        const config = searchConfig(db);
        if (!config) throw new Error("web search is not configured or enabled");
        const { query, limit = 5 } = params as { query: string; limit?: number };
        if (typeof query !== "string" || !query.trim() || !Number.isFinite(limit) || limit < 1) throw new Error("invalid search arguments");
        const count = Math.min(10, Math.floor(limit));
        const results = (await searchWeb(config, query, count)).slice(0, count);
        const text = formatUntrustedContent(results, "web");
        ok = true;
        return { content: [{ type: "text", text }], details: { ok, results: text } };
      } catch {
        return { content: [{ type: "text", text: bt("b.pi.tools.webSearch.tool.3") }], details: { ok: false, status: "failed" } };
      } finally {
        recordBrainEvent(db, { origin: "weapon", kind: "tool_used", subjectRef: "tool:web_search", projectId,
          title: ok ? bt("b.pi.tools.webSearch.tool.4") : bt("b.pi.tools.webSearch.tool.5"), detail: { ok } });
      }
    }
  };
}
