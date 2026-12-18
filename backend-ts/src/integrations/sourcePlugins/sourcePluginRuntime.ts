/**
 * 来源插件运行时装配：PluginCatalog + PluginRegistry + 每个已启用实例一个 PluginSupervisor。
 * 只在 core 进程里运行（`runtime/core.ts`）。第一版只有 LocalPluginHost（host = local）；
 * host = node:<id> 的实例要等 NodePluginHost（TD-2 P6），此处跳过并记诊断。
 * 另负责 TD-2 第 6 节：history 读取入口，以及插件代发 outbox 的投递循环（结果未知绝不重发）。
 */
import type { MediaResult } from "./pluginMedia.ts";
import type { DirectoryResult } from "./pluginDirectory.ts";
import { join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { upsertPiGuardianAlert } from "../../db/repositories/pi/guardianAlerts.ts";
import { PluginCatalog, officialPluginsDir, type CatalogRoot } from "./pluginCatalog.ts";
import type { PluginHealthSnapshot } from "./pluginHealth.ts";
import { PluginRegistry } from "./pluginRegistry.ts";
import { PluginSupervisor, type PluginSupervisorOptions } from "./pluginSupervisor.ts";
import { LocalPluginHost, type PluginHost } from "./localPluginHost.ts";
import { SendNotStarted, type HistoryRequest, type HistoryResult, type SendOutcome, type SendRequest } from "./pluginActions.ts";
import { dispatchSourcePluginOutbox, recoverInterruptedSourcePluginSends, type SourcePluginDispatchResult } from "./pluginOutbox.ts";
import { hostBaseEnv, missingRequirements, runPluginCommand } from "./pluginEnv.ts";
import { PluginLoginSessions, visibleLoginOutput, type PluginLoginView } from "./pluginLogin.ts";
import { AUTH_CHECK_TIMEOUT_MS } from "./pluginSupervisor.ts";
import { CliUpdateChecker, cliTargets, type CliUpdateCheckerOptions, type CliUpdateStatus } from "./pluginCliUpdates.ts";
import { sendCliUpdateNotice } from "./cliUpdateNotice.ts";
import { checkInstalledCli, cliInstallPlan } from "./pluginCliInstall.ts";
import { ToolInstaller, type ToolInstallView } from "../toolInstall/toolInstaller.ts";
import { bt } from "../../i18n/text.ts";

export const SOURCE_PLUGIN_ALERT_TYPE = "source_plugin_failed";
export const OUTBOX_INTERVAL_MS = 5_000;

export type SourcePluginRuntimeOptions = {
  db: RunnerDatabase;
  /** 数据目录；本地插件在 `<stateDir>/plugins/<id>/` */
  stateDir?: string;
  roots?: CatalogRoot[];
  host?: PluginHost;
  resolveSecret?: (ref: string) => string;
  supervisor?: Partial<PluginSupervisorOptions>;
  log?: (event: Record<string, unknown>) => void;
  /** 代发 outbox 的投递间隔；0 = 不自动投递（测试里手动调 dispatchOutbox） */
  outboxIntervalMs?: number;
  login?: PluginLoginSessions;
  /** 依赖程序新版本检测的覆盖项（测试用）；intervalMs: 0 = 不定期检测。 */
  cliUpdates?: Partial<CliUpdateCheckerOptions>;
  cliInstalls?: ToolInstaller;
};

/** 设置页"概览"用的现场检测：依赖与授权（TD-5 4.2）。 */
export type SourcePluginChecks = {
  requires_missing: string[];
  auth: { status: "authorized" | "unauthorized" | "not_required"; detail: string };
  /** 声明了 update 的依赖程序的版本检测结果。 */
  updates: CliUpdateStatus[];
};

export class SourcePluginRuntime {
  readonly catalog: PluginCatalog;
  readonly registry: PluginRegistry;
  private readonly supervisors = new Map<string, PluginSupervisor>();
  private readonly host: PluginHost;
  private readonly log: (event: Record<string, unknown>) => void;
  private outboxTimer: ReturnType<typeof setInterval> | null = null;
  private dispatching: Promise<SourcePluginDispatchResult> | null = null;
  readonly login: PluginLoginSessions;
  readonly cliUpdates: CliUpdateChecker;
  readonly cliInstalls: ToolInstaller;

  constructor(private readonly options: SourcePluginRuntimeOptions) {
    const roots = options.roots ?? defaultRoots(options.stateDir);
    this.catalog = new PluginCatalog(roots);
    this.registry = new PluginRegistry(options.db, this.catalog);
    this.host = options.host ?? new LocalPluginHost();
    this.log = options.log ?? ((event) => console.info(JSON.stringify(event)));
    this.login = options.login ?? new PluginLoginSessions();
    this.cliInstalls = options.cliInstalls ?? new ToolInstaller();
    this.cliUpdates = new CliUpdateChecker({
      targets: () => cliTargets(this.registry.list().map((record) => ({ id: record.id, enabled: record.enabled, plugin: this.registry.plugin(record) }))),
      notify: (status, names) => sendCliUpdateNotice(options.db, status, names),
      restart: async (ids) => { for (const id of ids) await this.restart(id, "system"); },
      audit: (id, action, payload) => this.registry.recordCliUpdate(id, action, payload),
      log: this.log,
      ...options.cliUpdates
    });
  }

  async start(): Promise<void> {
    for (const diagnostic of this.catalog.diagnostics) this.log({ event: "source_plugins.catalog_skipped", ...diagnostic });
    const upgraded = await this.registry.syncVersions().catch((error) => {
      this.log({ event: "source_plugins.upgrade_failed", error: String(error) });
      return [] as string[];
    });
    if (upgraded.length > 0) this.log({ event: "source_plugins.upgraded", instances: upgraded });
    const interrupted = recoverInterruptedSourcePluginSends(this.options.db);
    if (interrupted > 0) this.log({ event: "source_plugins.send_interrupted", count: interrupted });
    for (const record of this.registry.list()) {
      if (record.enabled) await this.startInstance(record.id);
    }
    const interval = this.options.outboxIntervalMs ?? OUTBOX_INTERVAL_MS;
    if (interval > 0 && !this.outboxTimer) {
      this.outboxTimer = setInterval(() => { void this.dispatchOutbox(); }, interval);
    }
    this.cliUpdates.start();
  }

  async stop(): Promise<void> {
    if (this.outboxTimer) clearInterval(this.outboxTimer);
    this.outboxTimer = null;
    this.cliUpdates.stop();
    this.login.stopAll();
    await this.dispatching?.catch(() => undefined);
    const all = [...this.supervisors.values()];
    this.supervisors.clear();
    await Promise.all(all.map((supervisor) => supervisor.stop()));
  }

  /** 启用并启动；已在运行时先停后起（升级、改设置后调用）。 */
  async enable(id: string, actor?: string): Promise<void> {
    this.registry.setEnabled(id, true, actor);
    await this.stopInstance(id);
    await this.startInstance(id);
  }

  async disable(id: string, actor?: string): Promise<void> {
    this.registry.setEnabled(id, false, actor);
    await this.stopInstance(id);
  }

  /** 重启已启用的实例（改设置后"重启"按钮）；未启用时什么都不做，返回 false。 */
  async restart(id: string, actor?: string): Promise<boolean> {
    const record = this.registry.get(id);
    if (!record?.enabled) return false;
    await this.stopInstance(id);
    await this.startInstance(id);
    this.registry.recordAction(id, "restarted", actor);
    return true;
  }

  isRunning(id: string): boolean {
    return this.supervisors.has(id);
  }

  /** 现场检测依赖与授权；只看退出码与脱敏后的首行输出（TD-2 4.3）。 */
  async checks(id: string): Promise<SourcePluginChecks> {
    const plugin = this.catalog.get(this.registry.get(id)?.plugin_id ?? id);
    if (!plugin) return { requires_missing: [], auth: { status: "not_required", detail: "" }, updates: [] };
    const requiresMissing = await missingRequirements(plugin);
    const bins = (plugin.manifest.requires ?? []).filter((item) => item.update && !requiresMissing.includes(item.bin)).map((item) => item.bin);
    // 只查已安装实例的依赖（未安装的插件没有实例，检测器不认识它）。
    const updates = bins.length > 0 && this.registry.get(id) ? await this.cliUpdates.checkAll({ bins }).catch(() => []) : [];
    const check = plugin.manifest.auth?.check;
    if (!check) return { requires_missing: requiresMissing, auth: { status: "not_required", detail: "" }, updates };
    const result = await runPluginCommand(plugin, check, { env: hostBaseEnv(), timeoutMs: AUTH_CHECK_TIMEOUT_MS });
    const firstLine = (result.stdout.trim() || result.stderr.trim() || result.error || "").split("\n")[0] ?? "";
    return {
      updates,
      requires_missing: requiresMissing,
      auth: { status: result.status === 0 ? "authorized" : "unauthorized", detail: visibleLoginOutput(firstLine).slice(0, 300) }
    };
  }

  /** 一键安装缺少的依赖程序（后台运行）；插件不必先安装。清单没声明安装方式时返回 null。 */
  startCliInstall(id: string, bin: string, actor: string): ToolInstallView | null {
    const plugin = this.catalog.get(this.registry.get(id)?.plugin_id ?? id);
    const requirement = plugin?.manifest.requires?.find((item) => item.bin === bin);
    const plan = requirement ? cliInstallPlan(requirement) : null;
    if (!plugin || !requirement || !plan) return null;
    if (this.cliInstalls.get(bin)?.state !== "running") this.registry.recordCliUpdate(id, "cli_install_started", { bin, method: plan.method, actor });
    return this.cliInstalls.start({
      bin, plan,
      verify: () => checkInstalledCli(plugin, requirement),
      // 因缺程序而停下的来源重新启动。
      onInstalled: async () => {
        for (const record of this.registry.list()) {
          if (record.enabled && this.registry.plugin(record)?.manifest.requires?.some((item) => item.bin === bin)) await this.restart(record.id, "system");
        }
      },
      onFinished: (view) => this.registry.recordCliUpdate(id, view.state === "succeeded" ? "cli_installed" : "cli_install_failed", { bin, method: view.method, version: view.version, actor })
    });
  }

  /** 发起 auth.login；输出脱敏后给页面。 */
  async startLogin(id: string, actor?: string): Promise<PluginLoginView> {
    const record = this.registry.get(id);
    const plugin = this.catalog.get(record?.plugin_id ?? id);
    if (!plugin?.manifest.auth?.login) throw new Error(`plugin ${id} has no login command`);
    this.registry.recordAction(id, "login_started", actor);
    return this.login.start(id, plugin);
  }

  /** TD-2 6.1：按会话读历史（TD-1 组上文时用）。插件未运行或不支持时返回失败，调用方退回本地记录。 */
  async history(id: string, request: HistoryRequest): Promise<HistoryResult> {
    const supervisor = this.supervisors.get(id);
    if (!supervisor) {
      return { ok: false, error: `source plugin ${id} is not running`, stored: 0, pending: 0, duplicates: 0, excluded: 0, invalid: 0, errors: 0 };
    }
    return supervisor.history(request);
  }

  /** 数据目录（附件缓存放在 `<stateDir>/attachments/`）。 */
  get stateDir(): string | undefined {
    return this.options.stateDir;
  }

  /** 附件下载（personal-agent-experience 10.4）：插件没在运行或不支持时返回失败。 */
  media(id: string, ref: string, outDir: string): Promise<MediaResult> {
    const supervisor = this.supervisors.get(id);
    if (!supervisor) return Promise.resolve({ ok: false, error: `source plugin ${id} is not running` });
    return supervisor.media(ref, outDir);
  }

  /** 查通讯录（personal-agent-experience 10.5）。 */
  directory(id: string, keys: string[], groups?: string[]): Promise<DirectoryResult> {
    const supervisor = this.supervisors.get(id);
    if (!supervisor) return Promise.resolve({ ok: false, error: `source plugin ${id} is not running` });
    return supervisor.directory(keys, groups);
  }

  /** 正在运行、声明了某个能力的来源（附件 / 通讯录用）。 */
  sourcesWith(capability: "media" | "directory"): string[] {
    return [...this.supervisors.keys()].filter((id) => {
      const record = this.registry.get(id);
      return Boolean(this.catalog.get(record?.plugin_id ?? id)?.manifest.source[capability]);
    });
  }

  /** 投递一轮代发 outbox。同一时间只跑一轮（认领 CAS 之外的进程内保护）。 */
  dispatchOutbox(): Promise<SourcePluginDispatchResult> {
    this.dispatching ??= dispatchSourcePluginOutbox({ db: this.options.db, send: (source, request) => this.send(source, request) })
      .catch((error) => {
        this.log({ event: "source_plugins.outbox_failed", error: String(error) });
        return { processed: 0, sent: 0, retry: 0, failed: 0, unknown: 0, skipped: 0 };
      })
      .finally(() => { this.dispatching = null; });
    return this.dispatching;
  }

  private send(source: string, request: SendRequest): Promise<SendOutcome> {
    const supervisor = this.supervisors.get(source);
    if (!supervisor) return Promise.reject(new SendNotStarted(`source plugin ${source} is not running`));
    return supervisor.send(request);
  }

  supervisor(id: string): PluginSupervisor | undefined {
    return this.supervisors.get(id);
  }

  /** ADR-0076 诊断用：每个已安装实例的健康。 */
  health(): Array<{ id: string; plugin_id: string; version: string; origin: string; health: PluginHealthSnapshot | Record<string, unknown> }> {
    return this.registry.list().map((record) => ({
      id: record.id,
      plugin_id: record.plugin_id,
      version: record.version,
      origin: record.origin,
      health: this.supervisors.get(record.id)?.snapshot()
        ?? { ...record.health, state: record.enabled ? (record.health.state ?? "disconnected") : "disabled" }
    }));
  }

  private async startInstance(id: string): Promise<void> {
    const record = this.registry.get(id);
    if (!record || !record.enabled || this.supervisors.has(id)) return;
    const plugin = this.registry.plugin(record);
    if (!plugin) return this.log({ event: "source_plugins.plugin_missing", instance: id, plugin_id: record.plugin_id });
    if (record.host !== "local") return this.log({ event: "source_plugins.host_unsupported", instance: id, host: record.host });
    const supervisor = new PluginSupervisor({
      db: this.options.db,
      registry: this.registry,
      instanceId: id,
      plugin,
      host: this.host,
      resolveSecret: this.options.resolveSecret,
      onFailed: (snapshot) => this.raiseAttention(id, snapshot),
      ...this.options.supervisor
    });
    this.supervisors.set(id, supervisor);
    await supervisor.start().catch((error) => this.log({ event: "source_plugins.start_failed", instance: id, error: String(error) }));
  }

  private async stopInstance(id: string): Promise<void> {
    const supervisor = this.supervisors.get(id);
    if (!supervisor) return;
    this.supervisors.delete(id);
    await supervisor.stop();
  }

  /** TD-2 7.3：熔断、未授权、依赖缺失进 Attention。 */
  private raiseAttention(id: string, snapshot: PluginHealthSnapshot): void {
    this.log({ event: "source_plugins.failed", instance: id, reason: snapshot.reason, error: snapshot.last_error });
    try {
      upsertPiGuardianAlert(this.options.db, {
        alert_type: SOURCE_PLUGIN_ALERT_TYPE,
        run_group_id: `source-plugin:${id}`,
        severity: "high",
        message: bt("b.integrations.sourcePlugins.sourcePluginRuntime.1", { id, failureLabel: failureLabel(snapshot.reason) }),
        evidence_json: JSON.stringify({ instance: id, reason: snapshot.reason, last_error: snapshot.last_error, stderr_tail: snapshot.stderr_tail })
      });
    } catch (error) {
      this.log({ event: "source_plugins.attention_failed", instance: id, error: String(error) });
    }
  }
}

export function defaultRoots(stateDir?: string): CatalogRoot[] {
  const roots: CatalogRoot[] = [{ dir: officialPluginsDir(), origin: "catalog" }];
  if (stateDir) roots.push({ dir: join(stateDir, "plugins"), origin: "local" });
  return roots;
}

function failureLabel(reason: string): string {
  switch (reason) {
    case "circuit_open": return bt("b.integrations.sourcePlugins.sourcePluginRuntime.2");
    case "auth_required": return bt("b.integrations.sourcePlugins.sourcePluginRuntime.3");
    case "requires_missing": return bt("b.integrations.sourcePlugins.sourcePluginRuntime.4");
    default: return reason || bt("b.integrations.sourcePlugins.sourcePluginRuntime.5");
  }
}
