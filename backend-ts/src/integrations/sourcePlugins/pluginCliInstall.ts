/** 来源插件依赖程序（dws、lark-cli）的一键安装：安装方式只取自插件清单 `requires[].install`。 */
import { bt } from "../../i18n/text.ts";
import type { ConnectorRequirement } from "../../pi/intake/connectorManifestV1.ts";
import type { ToolInstallCheck, ToolInstallPlan } from "../toolInstall/toolInstaller.ts";
import { parseVersion } from "./cliVersions.ts";
import { defaultWhich } from "./cliUpgradeCommand.ts";
import type { CatalogPlugin } from "./pluginCatalog.ts";
import { hostBaseEnv, runPluginCommand } from "./pluginEnv.ts";

/** 页面用：能一键安装 / 要先装 Node.js / 清单没声明安装方式（只能看安装说明）。 */
export type CliInstallSupport = "ready" | "needs_npm" | "";

export function cliInstallSupport(requirement: ConnectorRequirement, which: (bin: string) => string | null = defaultWhich): CliInstallSupport {
  if (!requirement.install) return "";
  return "npm" in requirement.install && !which("npm") ? "needs_npm" : "ready";
}

export function cliInstallPlan(requirement: ConnectorRequirement): ToolInstallPlan | null {
  const install = requirement.install;
  if (!install) return null;
  return "npm" in install ? { method: "npm", package: install.npm } : { method: "script", url: install.script, ...(install.env ? { env: install.env } : {}) };
}

/** 装完后现场检测：PATH 里找得到，且清单的检测命令能跑通。 */
export async function checkInstalledCli(plugin: CatalogPlugin, requirement: ConnectorRequirement): Promise<ToolInstallCheck> {
  const { bin } = requirement;
  if (!defaultWhich(bin)) return { version: "", reason: bt("b.integrations.toolInstall.5", { bin }) };
  const command = requirement.check ?? { executable: bin, args: ["--version"] };
  const result = await runPluginCommand(plugin, command, { env: hostBaseEnv(), timeoutMs: 15_000 });
  const version = parseVersion(`${result.stdout}\n${result.stderr}`);
  return { version, reason: result.status === 0 ? "" : bt("b.integrations.toolInstall.6", { bin, error: result.error ?? result.stderr.trim().slice(0, 300) }) };
}
