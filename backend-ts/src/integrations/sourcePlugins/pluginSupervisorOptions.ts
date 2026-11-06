/** PluginSupervisor 的构造参数（从 pluginSupervisor.ts 拆出，命令参数模块也要用）。 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { CatalogPlugin } from "./pluginCatalog.ts";
import type { CatchUpOptions, CatchUpReport } from "./pluginGaps.ts";
import type { PluginHealthSnapshot } from "./pluginHealth.ts";
import type { PluginRegistry } from "./pluginRegistry.ts";
import type { PluginHost } from "./localPluginHost.ts";

export type PluginSupervisorOptions = {
  db: RunnerDatabase;
  registry: PluginRegistry;
  instanceId: string;
  plugin: CatalogPlugin;
  host: PluginHost;
  resolveSecret?: (ref: string) => string;
  /** Inbox 会话因新消息变化时通知（SSE 推送） */
  onInboxChatChanged?: (inboxChatId: number) => void;
  backoffMs?: number[];
  stableMs?: number;
  circuit?: { maxRestarts: number; windowMs: number };
  linesPerSecond?: number;
  pollTimeoutMs?: number;
  /** 测试用：覆盖 manifest 的 poll 间隔（manifest 下限 10s） */
  pollIntervalMs?: number;
  clock?: () => number;
  /** 入库时钟上限；回放可传虚拟时钟 */
  ingestNow?: () => Date;
  /** 进入 failed 时调用（宿主据此进 Attention） */
  onFailed?: (snapshot: PluginHealthSnapshot) => void;
  /** 测试用：覆盖 manifest 的 history / send 超时 */
  historyTimeoutMs?: number;
  sendTimeoutMs?: number;
  catchUpDelayMs?: number;
  catchUp?: Partial<CatchUpOptions>;
  /** 每次补拉结束时调用（日志 / 测试） */
  onCatchUp?: (report: CatchUpReport) => void;
};
