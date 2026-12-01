/**
 * 来源插件依赖程序升级（2026-11-29）：
 *
 * | POST /api/source-plugins/:id/cli-upgrade    升级依赖程序（body.bin），后台运行；完成后重启用到它的插件 |
 * | GET  /api/source-plugins/:id/cli-upgrade    升级进度（?bin=） |
 *
 * 只接受用户发起（托管执行者 403，由 requireUser 判断）；审计由 CliUpdateChecker 经 PluginRegistry 写。
 */
import type { SourcePluginRecord } from "../../db/repositories/sourcePlugins.ts";
import { CliUpdateError } from "../../integrations/sourcePlugins/pluginCliUpdates.ts";
import type { SourcePluginRuntime } from "../../integrations/sourcePlugins/sourcePluginRuntime.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export type CliUpgradeRouteHelpers = {
  requireUser: (request: Request) => string;
  requireInstalled: (runtime: SourcePluginRuntime, request: Request) => SourcePluginRecord;
  objectBody: (request: Request) => Promise<Record<string, unknown>>;
};

export function registerCliUpgradeRoutes(router: Router, runtime: SourcePluginRuntime, helpers: CliUpgradeRouteHelpers): void {
  router.post("/api/source-plugins/:id/cli-upgrade", async (request) => {
    const actor = helpers.requireUser(request);
    const record = helpers.requireInstalled(runtime, request);
    const bin = cleanString((await helpers.objectBody(request)).bin);
    const plugin = runtime.registry.plugin(record);
    if (!plugin?.manifest.requires?.some((item) => item.bin === bin && item.update)) throw new HttpError(400, bt("b.http.settings.sourcePluginCliUpgradeApi.1"));
    try {
      return json({ upgrade: runtime.cliUpdates.startUpgrade(bin, actor) });
    } catch (error) {
      if (error instanceof CliUpdateError) throw new HttpError(409, error.message);
      throw error;
    }
  });
  router.get("/api/source-plugins/:id/cli-upgrade", (request) => {
    helpers.requireInstalled(runtime, request);
    return json({ upgrade: runtime.cliUpdates.upgrade(cleanString(new URL(request.url).searchParams.get("bin"))) });
  });
}
