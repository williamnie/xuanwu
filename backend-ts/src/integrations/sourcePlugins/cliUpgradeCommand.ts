/** 依赖程序的升级命令：按程序实际所在位置（解析软链后）认安装方式。 */
import { realpathSync } from "node:fs";
import type { CliCommandTemplate } from "../../pi/intake/cliConnectorManifest.ts";
import type { ConnectorRequirementUpdate } from "../../pi/intake/connectorManifestV1.ts";
import { userLocalDir } from "../../util/userBin.ts";
import { hostBaseEnv } from "./pluginEnv.ts";

export type CliUpgradeMethod = "npm" | "brew" | "self" | "manual";
export type CliUpgradePlan = { method: CliUpgradeMethod; command: CliCommandTemplate };

/**
 * npm 全局安装（在 `node_modules/<包名>/` 下）→ `npm install -g <包>@latest`；一键安装的在 `~/.local` 下，升级要带同一个 `--prefix`；
 * Homebrew（在 `Cellar/` 下）→ `brew upgrade <formula>`；其余用程序自带的升级命令；都没有返回 null。
 */
export function upgradeCommandFor(
  update: ConnectorRequirementUpdate, realPath: string, which: (bin: string) => string | null
): CliUpgradePlan | null {
  if (realPath.includes(`/node_modules/${update.npm}/`)) {
    const npm = which("npm");
    const local = userLocalDir();
    const prefix = realPath.startsWith(`${local}/lib/node_modules/`) ? ["--prefix", local] : [];
    if (npm) return { method: "npm", command: { executable: npm, args: ["install", "-g", ...prefix, `${update.npm}@latest`] } };
  }
  if (update.brew && realPath.includes("/Cellar/")) {
    const brew = which("brew");
    if (brew) return { method: "brew", command: { executable: brew, args: ["upgrade", update.brew] } };
  }
  if (update.self) return { method: "self", command: update.self };
  return null;
}

export function defaultWhich(bin: string): string | null {
  return Bun.which(bin, { PATH: hostBaseEnv().PATH ?? "" });
}

/** PATH 里找到的程序解析软链后的真实路径；找不到返回空串。 */
export function resolveBinary(bin: string): string {
  const found = defaultWhich(bin);
  if (!found) return "";
  try {
    return realpathSync(found);
  } catch {
    return found;
  }
}
