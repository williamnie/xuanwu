import { dirname } from "node:path";
import type { RunnerConfig } from "../../config/env.ts";
import { localSettingsPath, readLocalSettingsFile, updateLocalSettingsFile } from "../../config/localSettings.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createDatabaseSecretService } from "../../security/secrets/service.ts";
import { searchWeb, type WebSearchSettings } from "../../pi/tools/webSearch/client.ts";
import { configureWebSearchStateDirectory } from "../../pi/tools/webSearch/tool.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";

const defaults: WebSearchSettings = { enabled: false, provider: "tavily", endpoint: "", apiKeyRef: "" };
export function registerWebSearchSettingsRoutes(router: Router, context: { config?: RunnerConfig; database: RunnerDatabase }): void {
  const stateDir = context.config?.stateDir || dirname(context.database.path);
  configureWebSearchStateDirectory(context.database, stateDir);
  const path = localSettingsPath(stateDir);
  const secrets = createDatabaseSecretService(context.database, { stateDir });
  const read = async () => ({ ...defaults, ...(await readLocalSettingsFile(path)).integrations?.webSearch });
  const publicSettings = (settings: WebSearchSettings) => ({
    enabled: settings.enabled, provider: settings.provider, endpoint: settings.endpoint, apiKeyRef: settings.apiKeyRef,
    api_key_configured: Boolean(settings.apiKeyRef && secrets.describe(settings.apiKeyRef)?.status === "active") });
  router.get("/api/settings/web-search", async () => json(publicSettings(await read())));
  router.put("/api/settings/web-search", async request => {
    const body = await parseJsonBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "settings must be an object");
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some(key => !["enabled", "provider", "endpoint", "api_key"].includes(key))) throw new HttpError(400, "unsupported settings field");
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new HttpError(400, "enabled must be boolean");
    for (const key of ["provider", "endpoint", "api_key"]) {
      if (input[key] !== undefined && typeof input[key] !== "string") throw new HttpError(400, `${key} must be a string`);
    }
    const saved = await updateLocalSettingsFile(path, current => {
      const next = { ...defaults, ...current.integrations?.webSearch };
      if (input.enabled !== undefined) next.enabled = input.enabled as boolean;
      if (input.provider !== undefined) next.provider = input.provider as WebSearchSettings["provider"];
      if (input.endpoint !== undefined) next.endpoint = (input.endpoint as string).trim();
      validate(next);
      const key = (input.api_key as string | undefined)?.trim();
      if (key) next.apiKeyRef = secrets.putOrRotate("integrations/web-search/api-key", key, "user", "updated web search API key").ref;
      return { ...current, integrations: { ...current.integrations, webSearch: next } };
    });
    return json(publicSettings(saved.integrations!.webSearch!));
  });
  router.post("/api/settings/web-search/test", async () => {
    const settings = await read();
    if (!settings.enabled) throw new HttpError(400, "web search is disabled");
    try {
      const results = await searchWeb({ ...settings, apiKey: secrets.resolveOptional(settings.apiKeyRef) }, "xuanwu");
      return json({ count: results.length });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
    }
  });
}
function validate(settings: WebSearchSettings) {
  if (!["tavily", "brave", "searxng", "custom"].includes(settings.provider)) throw new HttpError(400, "invalid web search provider");
  if (!settings.endpoint && ["searxng", "custom"].includes(settings.provider)) throw new HttpError(400, "endpoint is required");
  if (settings.endpoint) {
    let url: URL;
    try { url = new URL(settings.endpoint); } catch { throw new HttpError(400, "invalid endpoint URL"); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new HttpError(400, "endpoint must be an HTTP(S) URL without credentials");
  }
}
