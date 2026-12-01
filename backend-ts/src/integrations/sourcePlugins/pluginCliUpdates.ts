/**
 * 来源插件依赖程序（钉钉 dws、飞书 lark-cli）的新版本检测与升级（2026-11-29）。
 *
 * - 当前版本：跑 manifest `requires[].check`（如 `dws version`），取输出里第一个版本号。
 * - 最新版本：npm registry 的 `latest`（两个 CLI 都以 npm 发布，dws 自己的版本检查也走 npm）。
 * - 启动后延迟一次、之后每天一次；发现新版本时经联系我渠道告诉用户一次（同一版本只说一次，幂等键带版本号）。
 * - 升级只由用户在页面上点：按程序实际安装位置选升级命令（npm 全局 / Homebrew / 程序自带），
 *   后台运行、页面轮询进度；完成后重新检测版本并重启用到这个程序的运行中插件。
 */
import type { CliCommandTemplate } from "../../pi/intake/cliConnectorManifest.ts";
import type { ConnectorRequirement, ConnectorRequirementUpdate } from "../../pi/intake/connectorManifestV1.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { CatalogPlugin } from "./pluginCatalog.ts";
import { hostBaseEnv, runPluginCommand, type PluginCommandResult } from "./pluginEnv.ts";
import { visibleLoginOutput } from "./pluginLogin.ts";
import { compareVersions, fetchNpmLatest, normalizeVersion, parseVersion } from "./cliVersions.ts";
import { defaultWhich, resolveBinary, upgradeCommandFor, type CliUpgradeMethod, type CliUpgradePlan } from "./cliUpgradeCommand.ts";
import { safeError as errorText } from "../../util/text.ts";
import { bt } from "../../i18n/text.ts";

export { compareVersions, fetchNpmLatest, normalizeVersion, parseVersion };

export const CLI_UPDATE_INTERVAL_MS = 24 * 60 * 60_000;
export const CLI_UPDATE_INITIAL_DELAY_MS = 3 * 60_000;
export const CLI_VERSION_TIMEOUT_MS = 15_000;
export const CLI_UPGRADE_TIMEOUT_MS = 10 * 60_000;
const OUTPUT_LIMIT = 8 * 1024;

export type { CliUpgradeMethod };

export type CliUpdateStatus = {
  bin: string;
  package: string;
  current: string;
  latest: string;
  available: boolean;
  method: CliUpgradeMethod;
  checked_at: string;
  error: string;
};

export type CliUpgradeView = {
  bin: string;
  state: "running" | "succeeded" | "failed";
  method: CliUpgradeMethod;
  from: string;
  to: string;
  output: string;
  started_at: string;
  finished_at: string;
};

/** 一个依赖程序和用到它的插件（同一个程序被多个插件依赖时只查一次）。 */
export type CliTarget = { requirement: ConnectorRequirement & { update: ConnectorRequirementUpdate }; plugin: CatalogPlugin; instances: string[]; enabled: boolean };

export type CliUpdateCheckerOptions = {
  /** 当前已安装的插件实例与对应目录插件。 */
  targets: () => CliTarget[];
  /** 新版本提醒（经联系我渠道）；返回投递状态，只用于日志。 */
  notify?: (status: CliUpdateStatus, names: string[]) => string;
  /** 升级成功后重启用到这个程序的插件实例。 */
  restart?: (instanceIds: string[]) => Promise<void>;
  audit?: (instanceId: string, action: string, payload: Record<string, unknown>) => void;
  fetchLatest?: (pkg: string) => Promise<string>;
  run?: (plugin: CatalogPlugin, command: CliCommandTemplate, timeoutMs: number) => Promise<PluginCommandResult>;
  resolveBin?: (bin: string) => string;
  which?: (bin: string) => string | null;
  intervalMs?: number;
  initialDelayMs?: number;
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
};

export class CliUpdateChecker {
  private readonly statuses = new Map<string, CliUpdateStatus>();
  private readonly upgrades = new Map<string, CliUpgradeView>();
  private readonly running = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private checking: Promise<CliUpdateStatus[]> | null = null;

  constructor(private readonly options: CliUpdateCheckerOptions) {}

  start(): void {
    const interval = this.options.intervalMs ?? CLI_UPDATE_INTERVAL_MS;
    if (interval <= 0 || this.timer) return;
    const tick = (delay: number) => {
      this.timer = setTimeout(() => {
        void this.checkAll({ notify: true }).finally(() => { if (this.timer) tick(interval); });
      }, delay);
      (this.timer as { unref?: () => void }).unref?.();
    };
    tick(this.options.initialDelayMs ?? CLI_UPDATE_INITIAL_DELAY_MS);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** 已知的检测结果（页面列表用，不触发检测）。 */
  status(bin: string): CliUpdateStatus | undefined {
    return this.statuses.get(bin);
  }

  upgrade(bin: string): CliUpgradeView | null {
    return this.upgrades.get(bin) ?? null;
  }

  /** 检测所有已安装插件的依赖程序；`notify` 时对启用中插件的新版本发一次提醒。同一时间只跑一轮。 */
  checkAll(options: { notify?: boolean; bins?: string[] } = {}): Promise<CliUpdateStatus[]> {
    if (this.checking && !options.bins) return this.checking;
    const work = this.runChecks(options).finally(() => { if (this.checking === work) this.checking = null; });
    if (!options.bins) this.checking = work;
    return work;
  }

  /** 发起升级（后台运行）；返回初始进度。已在升级时返回当前进度。 */
  startUpgrade(bin: string, actor: string): CliUpgradeView {
    const target = this.targetsByBin().get(bin);
    if (!target) throw new CliUpdateError("unknown_bin", bt("b.integrations.sourcePlugins.pluginCliUpdates.1", { bin }));
    const existing = this.upgrades.get(bin);
    if (existing?.state === "running") return existing;
    const plan = this.upgradeCommand(target);
    if (!plan) throw new CliUpdateError("manual_only", bt("b.integrations.sourcePlugins.pluginCliUpdates.2", { bin }));
    const view: CliUpgradeView = {
      bin, state: "running", method: plan.method, from: this.statuses.get(bin)?.current ?? "", to: "",
      output: `$ ${[plan.command.executable, ...(plan.command.args ?? [])].join(" ")}\n`, started_at: this.iso(), finished_at: ""
    };
    this.upgrades.set(bin, view);
    for (const id of target.instances) this.options.audit?.(id, "cli_upgrade_started", { bin, method: plan.method, from: view.from, actor });
    const job = this.runUpgrade(target, plan.command, view, actor).finally(() => this.running.delete(bin));
    this.running.set(bin, job);
    return view;
  }

  /** 测试与停机用：等正在进行的升级结束。 */
  async settle(): Promise<void> {
    await Promise.all([...this.running.values()]);
  }

  private async runChecks(options: { notify?: boolean; bins?: string[] }): Promise<CliUpdateStatus[]> {
    const results: CliUpdateStatus[] = [];
    for (const [bin, target] of this.targetsByBin()) {
      if (options.bins && !options.bins.includes(bin)) continue;
      const status = await this.checkOne(target);
      const previous = this.statuses.get(bin);
      this.statuses.set(bin, status);
      results.push(status);
      // 进程内同一版本只说一次；跨重启由提醒的幂等键（带版本号）去重。
      const known = previous?.available === true && previous.latest === status.latest;
      if (options.notify && status.available && target.enabled && !known) this.announce(status, target);
    }
    return results;
  }

  private announce(status: CliUpdateStatus, target: CliTarget): void {
    if (!this.options.notify) return;
    try {
      const delivery = this.options.notify(status, [target.plugin.manifest.name]);
      this.options.log?.({ event: "source_plugins.cli_update_notified", bin: status.bin, latest: status.latest, delivery });
    } catch (error) {
      this.options.log?.({ event: "source_plugins.cli_update_notify_failed", bin: status.bin, error: String(error) });
    }
  }

  private async checkOne(target: CliTarget): Promise<CliUpdateStatus> {
    const { bin, update } = target.requirement;
    const base: CliUpdateStatus = {
      bin, package: update.npm, current: "", latest: "", available: false, method: "manual", checked_at: this.iso(), error: ""
    };
    const errors: string[] = [];
    try {
      base.current = await this.currentVersion(target);
      if (!base.current) errors.push(bt("b.integrations.sourcePlugins.pluginCliUpdates.3", { bin }));
    } catch (error) {
      errors.push(errorText(error));
    }
    try {
      base.latest = normalizeVersion(await (this.options.fetchLatest ?? fetchNpmLatest)(update.npm));
      if (!base.latest) errors.push(bt("b.integrations.sourcePlugins.pluginCliUpdates.4"));
    } catch (error) {
      errors.push(bt("b.integrations.sourcePlugins.pluginCliUpdates.5", { errorText: errorText(error) }));
    }
    base.method = this.upgradeCommand(target)?.method ?? "manual";
    base.available = Boolean(base.current && base.latest && compareVersions(base.latest, base.current) > 0);
    base.error = redactSensitiveText(errors.join(bt("b.integrations.sourcePlugins.pluginCliUpdates.6"))).slice(0, 300);
    return base;
  }

  private async currentVersion(target: CliTarget): Promise<string> {
    const { requirement, plugin } = target;
    const command = requirement.check ?? { executable: requirement.bin, args: ["--version"] };
    const result = await this.run(plugin, command, CLI_VERSION_TIMEOUT_MS);
    if (result.error && result.status === null) throw new Error(bt("b.integrations.sourcePlugins.pluginCliUpdates.7", { bin: requirement.bin, error: result.error }));
    return parseVersion(`${result.stdout}\n${result.stderr}`);
  }

  /** 按程序实际所在位置选升级命令；认不出安装方式、也没有自带升级命令时返回 null（只能手动）。 */
  upgradeCommand(target: CliTarget): CliUpgradePlan | null {
    const { bin, update } = target.requirement;
    return upgradeCommandFor(update, this.options.resolveBin?.(bin) ?? resolveBinary(bin), this.options.which ?? defaultWhich);
  }

  private async runUpgrade(target: CliTarget, command: CliCommandTemplate, view: CliUpgradeView, actor: string): Promise<void> {
    const { bin } = target.requirement;
    let ok = false;
    try {
      const result = await this.run(target.plugin, command, CLI_UPGRADE_TIMEOUT_MS);
      view.output = tail(view.output + visibleLoginOutput([result.stdout, result.stderr, result.error ?? ""].filter(Boolean).join("\n")));
      ok = result.status === 0;
      if (!ok) view.output = tail(bt("b.integrations.sourcePlugins.pluginCliUpdates.9", { output: view.output, value: result.status ?? bt("b.integrations.sourcePlugins.pluginCliUpdates.8") }));
    } catch (error) {
      view.output = tail(`${view.output}\n${errorText(error)}`);
    }
    const [status] = await this.checkAll({ bins: [bin] }).catch(() => [] as CliUpdateStatus[]);
    view.to = status?.current ?? "";
    if (ok && status && status.current && view.from && compareVersions(status.current, view.from) <= 0) {
      ok = false;
      view.output = tail(bt("b.integrations.sourcePlugins.pluginCliUpdates.10", { output: view.output, current: status.current }));
    }
    view.state = ok ? "succeeded" : "failed";
    view.finished_at = this.iso();
    for (const id of target.instances) this.options.audit?.(id, ok ? "cli_upgraded" : "cli_upgrade_failed", { bin, method: view.method, from: view.from, to: view.to, actor });
    if (ok && this.options.restart) {
      await this.options.restart(target.instances).catch((error) => {
        view.output = tail(bt("b.integrations.sourcePlugins.pluginCliUpdates.11", { output: view.output, errorText: errorText(error) }));
      });
    }
  }

  private targetsByBin(): Map<string, CliTarget> {
    const byBin = new Map<string, CliTarget>();
    for (const target of this.options.targets()) {
      const existing = byBin.get(target.requirement.bin);
      if (!existing) byBin.set(target.requirement.bin, { ...target, instances: [...target.instances] });
      else {
        existing.instances.push(...target.instances);
        existing.enabled ||= target.enabled;
      }
    }
    return byBin;
  }

  private run(plugin: CatalogPlugin, command: CliCommandTemplate, timeoutMs: number): Promise<PluginCommandResult> {
    if (this.options.run) return this.options.run(plugin, command, timeoutMs);
    return runPluginCommand(plugin, command, { env: hostBaseEnv(), timeoutMs });
  }

  private iso(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }
}

export class CliUpdateError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** 插件实例 → 声明了 update 的依赖程序。 */
export function cliTargets(entries: Array<{ id: string; enabled: boolean; plugin: CatalogPlugin | undefined }>): CliTarget[] {
  const targets: CliTarget[] = [];
  for (const { id, enabled, plugin } of entries) {
    for (const requirement of plugin?.manifest.requires ?? []) {
      if (!requirement.update) continue;
      targets.push({ requirement: requirement as CliTarget["requirement"], plugin: plugin!, instances: [id], enabled });
    }
  }
  return targets;
}

function tail(text: string): string {
  return text.length > OUTPUT_LIMIT ? text.slice(-OUTPUT_LIMIT) : text;
}
