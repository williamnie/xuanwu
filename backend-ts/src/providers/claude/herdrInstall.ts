/**
 * herdr 一键安装（中心与远程节点共用）：跑 herdr 官方安装脚本（自带 SHA-256 校验），装到 `~/.local/bin/herdr`。
 * 版本过旧时也走这里，脚本总是装最新稳定版。
 */
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { ToolInstaller, type ToolInstallCheck, type ToolInstallView } from "../../integrations/toolInstall/toolInstaller.ts";
import { bt } from "../../i18n/text.ts";
import { userLocalDir, whichOnPath } from "../../util/userBin.ts";
import { herdrVersion, herdrVersionSupported } from "./herdrVersion.ts";

export const HERDR_INSTALL_SCRIPT = "https://herdr.dev/install.sh";

/** `needed`：没装或版本过旧，且能用一键安装解决；由其他包管理器装的旧版本要用户自己升级。 */
export type HerdrInstallStatus = { needed: boolean; install: ToolInstallView | null };
type HerdrInstallDeps = {
  installer?: ToolInstaller;
  which?: () => string | null;
  readVersion?: (path: string) => string;
};

export class HerdrInstall {
  private readonly installer: ToolInstaller;
  private readonly which: () => string | null;
  private readonly readVersion: (path: string) => string;

  /** `onInstalled`：装好后重新检测 Claude（节点上还要重新握手）。 */
  constructor(private readonly onInstalled: () => Promise<void>, deps: HerdrInstallDeps = {}) {
    this.installer = deps.installer ?? new ToolInstaller();
    this.which = deps.which ?? (() => whichOnPath("herdr"));
    this.readVersion = deps.readVersion ?? readHerdrVersion;
  }

  status(): HerdrInstallStatus {
    return { needed: process.platform !== "win32" && this.installable(), install: this.installer.get("herdr") };
  }

  start(): HerdrInstallStatus {
    const running = this.installer.get("herdr")?.state === "running";
    if (!running && !this.status().needed) throw new Error(bt("b.providers.claude.herdrInstall.1"));
    this.installer.start({ bin: "herdr", plan: { method: "script", url: HERDR_INSTALL_SCRIPT }, verify: () => this.verify(), onInstalled: this.onInstalled });
    return this.status();
  }

  private installable(): boolean {
    const path = this.which();
    if (!path) return true;
    return !herdrVersionSupported(this.readVersion(path)) && isUserLocal(path);
  }

  private verify(): ToolInstallCheck {
    const path = this.which();
    if (!path) return { version: "", reason: bt("b.integrations.toolInstall.5", { bin: "herdr" }) };
    const version = this.readVersion(path);
    return { version, reason: herdrVersionSupported(version) ? "" : bt("b.providers.claude.herdrInstall.2", { path, version: version || "?" }) };
  }
}

function readHerdrVersion(path: string): string {
  const result = Bun.spawnSync([path, "--version"], { timeout: 3000, stdout: "pipe", stderr: "ignore" });
  return result.exitCode === 0 ? herdrVersion(result.stdout.toString()) : "";
}

/** PATH 里先找到的就是 `~/.local/bin/herdr` 本体（不是指向 Homebrew 等处的软链），重装才会生效。 */
function isUserLocal(path: string): boolean {
  const own = join(userLocalDir(), "bin", "herdr");
  if (path !== own) return false;
  try { return realpathSync(path) === join(realpathSync(join(userLocalDir(), "bin")), "herdr"); } catch { return false; }
}
