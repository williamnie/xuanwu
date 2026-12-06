import { registerFeishuSettingsRoutes } from "./feishuSettingsApi.ts";
import { registerTelegramSettingsRoutes } from "./telegramSettingsApi.ts";
import { registerRunnerSettingsRoutes } from "./runnerSettingsApi.ts";
import { registerGitHubSettingsRoutes } from "./githubSettingsApi.ts";
import { registerWebSearchSettingsRoutes } from "./webSearchSettingsApi.ts";
import { registerVoiceSettingsRoutes } from "./voiceSettingsApi.ts";
import { registerCodeAgentsRoutes } from "./codeAgentsApi.ts";
import type { Router } from "../router.ts";

type Context = Omit<Parameters<typeof registerFeishuSettingsRoutes>[1], "onConfigChanged">
  & Omit<Parameters<typeof registerTelegramSettingsRoutes>[1], "onConfigChanged">
  & Parameters<typeof registerRunnerSettingsRoutes>[1]
  & Parameters<typeof registerGitHubSettingsRoutes>[1]
  & { onFeishuConfigChanged?: Parameters<typeof registerFeishuSettingsRoutes>[1]["onConfigChanged"];
      onTelegramConfigChanged?: Parameters<typeof registerTelegramSettingsRoutes>[1]["onConfigChanged"];
      providersRegistry?: Parameters<typeof registerCodeAgentsRoutes>[1]["providersRegistry"] };
export function registerIntegrationSettingsRoutes(router: Router, runtime: Context): void {
    if (runtime.config && runtime.providers && runtime.providersRegistry) {
      registerCodeAgentsRoutes(router, { config: runtime.config, database: runtime.database,
        providers: runtime.providers, providersRegistry: runtime.providersRegistry });
    }
    registerFeishuSettingsRoutes(router, {
      config: runtime.config,
      database: runtime.database,
      onConfigChanged: runtime.onFeishuConfigChanged
    });
    registerTelegramSettingsRoutes(router, {
      config: runtime.config,
      database: runtime.database,
      onConfigChanged: runtime.onTelegramConfigChanged
    });
    registerRunnerSettingsRoutes(router, {
      bus: runtime.bus,
      config: runtime.config,
      database: runtime.database,
      providers: runtime.providers
    });
    registerGitHubSettingsRoutes(router, { config: runtime.config, database: runtime.database, githubIssueSync: runtime.githubIssueSync });
    registerWebSearchSettingsRoutes(router, runtime);
    registerVoiceSettingsRoutes(router, runtime);
}
