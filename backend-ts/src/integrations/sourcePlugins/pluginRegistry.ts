/**
 * TD-2 7.1 PluginRegistry：安装状态、设置、启停（数据库）与 9.2 审计。
 * 审计按现有 settings 审计的做法写 `pi_action_events`（与 GitHub 设置、secret 变更一致）。
 */
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { listSelfIdCandidates, reclassifySelfEvents, type SelfIdCandidate } from "../../db/repositories/inbox/inboxEvents.ts";
import {
  deleteSourcePlugin, getSourcePlugin, insertSourcePlugin, listSourcePlugins, updateSourcePlugin,
  type SourcePluginRecord, type SourcePluginSettingValue
} from "../../db/repositories/sourcePlugins.ts";
import { SECRET_REF_PREFIX } from "../../security/secrets/contracts.ts";
import { parseGaps } from "./pluginGaps.ts";
import type { PluginCatalog, CatalogPlugin } from "./pluginCatalog.ts";
import { hostBaseEnv, mergeSettings, missingRequirements, runPluginCommand, settingValueError } from "./pluginEnv.ts";
import { bt } from "../../i18n/text.ts";

export const SETUP_DEFAULT_TIMEOUT_MS = 300_000;
export type PluginInstallOptions = { checkRequirements?: boolean; actor?: string };

export class SourcePluginError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export class PluginRegistry {
  constructor(private readonly db: RunnerDatabase, readonly catalog: PluginCatalog) {}

  list(): SourcePluginRecord[] {
    return listSourcePlugins(this.db);
  }

  get(id: string): SourcePluginRecord | null {
    return getSourcePlugin(this.db, id);
  }

  plugin(record: SourcePluginRecord): CatalogPlugin | undefined {
    return this.catalog.get(record.plugin_id);
  }

  /** 安装：校验 manifest（catalog 已做）→ 检测 requires → 跑 setup → 写实例（默认不启用）。 */
  async install(pluginId: string, options: PluginInstallOptions = {}): Promise<SourcePluginRecord> {
    const plugin = this.requirePlugin(pluginId);
    if (this.get(plugin.id)) throw new SourcePluginError("already_installed", `plugin ${plugin.id} is already installed`);
    if (options.checkRequirements !== false) {
      const missing = await missingRequirements(plugin);
      if (missing.length > 0) throw new SourcePluginError("requires_missing", `missing required programs: ${missing.join(", ")}`);
    }
    await runSetup(plugin);
    const record = insertSourcePlugin(this.db, {
      id: plugin.id, plugin_id: plugin.id, version: plugin.version, origin: plugin.origin,
      settings: mergeSettings(plugin.manifest.settings ?? []).values
    });
    this.audit(record.id, "installed", options.actor, { version: plugin.version, origin: plugin.origin });
    return record;
  }

  /** 官方插件随程序升级：版本变化时重跑 setup，设置按 key 保留，删除的 key 丢弃并记审计。 */
  async syncVersions(actor = "system"): Promise<string[]> {
    const upgraded: string[] = [];
    for (const record of this.list()) {
      const plugin = this.plugin(record);
      if (!plugin || plugin.version === record.version) continue;
      await runSetup(plugin);
      const merged = mergeSettings(plugin.manifest.settings ?? [], record.settings);
      const secretKeys = new Set((plugin.manifest.settings ?? []).filter((s) => s.type === "secret").map((s) => s.key));
      const secretRefs = Object.fromEntries(Object.entries(record.secret_refs).filter(([key]) => secretKeys.has(key)));
      updateSourcePlugin(this.db, record.id, { version: plugin.version, settings: merged.values, secret_refs: secretRefs });
      const droppedSecrets = Object.keys(record.secret_refs).filter((key) => !secretKeys.has(key));
      this.audit(record.id, "upgraded", actor, {
        from: record.version, to: plugin.version, dropped_settings: [...merged.dropped, ...droppedSecrets]
      });
      upgraded.push(record.id);
    }
    return upgraded;
  }

  setEnabled(id: string, enabled: boolean, actor?: string): SourcePluginRecord {
    const record = this.requireRecord(id);
    if (record.enabled === enabled) return record;
    updateSourcePlugin(this.db, id, { enabled });
    this.audit(id, enabled ? "enabled" : "disabled", actor);
    return this.requireRecord(id);
  }

  /** 修改设置。秘密只接受 `secret://` 引用，审计里只记“已修改”。 */
  updateSettings(id: string, input: { values?: Record<string, unknown>; secretRefs?: Record<string, string> }, actor?: string): SourcePluginRecord {
    const record = this.requireRecord(id);
    const settings = this.requirePlugin(record.plugin_id).manifest.settings ?? [];
    const byKey = new Map(settings.map((setting) => [setting.key, setting]));
    const values = { ...record.settings };
    for (const [key, value] of Object.entries(input.values ?? {})) {
      const setting = byKey.get(key);
      if (!setting) throw new SourcePluginError("unknown_setting", `unknown setting ${key}`);
      const error = settingValueError(setting, value);
      if (error) throw new SourcePluginError("invalid_setting", `${key}: ${error}`);
      values[key] = value as SourcePluginSettingValue;
    }
    const secretRefs = { ...record.secret_refs };
    for (const [key, ref] of Object.entries(input.secretRefs ?? {})) {
      if (byKey.get(key)?.type !== "secret") throw new SourcePluginError("unknown_setting", `${key} is not a secret setting`);
      if (!ref.startsWith(SECRET_REF_PREFIX)) throw new SourcePluginError("invalid_setting", `${key} must be a secret:// reference`);
      secretRefs[key] = ref;
    }
    const selfBefore = this.selfIds(id);
    updateSourcePlugin(this.db, id, { settings: values, secret_refs: secretRefs });
    this.audit(id, "settings_changed", actor, {
      changed: Object.keys(input.values ?? {}), secrets_changed: Object.keys(input.secretRefs ?? {})
    });
    const selfAfter = this.selfIds(id);
    const added = selfAfter.filter((selfId) => !selfBefore.includes(selfId));
    if (added.length > 0) {
      // 没配本人 ID 时入库的本人消息被当成了他人消息：补标为本人，不再等分拣（已出的结论不回溯）。
      const result = reclassifySelfEvents(this.db, id, added);
      if (result.events > 0) this.audit(id, "self_events_reclassified", actor, { events: result.events, chats: result.chatIds.length });
    }
    return this.requireRecord(id);
  }

  uninstall(id: string, actor?: string): boolean {
    const removed = deleteSourcePlugin(this.db, id);
    if (removed) this.audit(id, "uninstalled", actor);
    return removed;
  }

  /** TD-2 9.3：role=self_id 设置的值就是该来源的本人 ID 列表。 */
  selfIds(source: string): string[] {
    const record = this.get(source);
    const plugin = record ? this.plugin(record) : undefined;
    if (!record || !plugin) return [];
    const ids: string[] = [];
    for (const setting of plugin.manifest.settings ?? []) {
      if (setting.role !== "self_id") continue;
      const value = record.settings[setting.key] ?? setting.default;
      if (typeof value === "string") ids.push(value);
      else if (Array.isArray(value)) ids.push(...value);
    }
    return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  }

  async recoverDirectPeer(id: string, chatId: number, peer: string, actor: string): Promise<{ changed: boolean }> {
    const record = this.requireRecord(id);
    const plugin = this.plugin(record);
    if (plugin?.id !== "dingtalk" || record.host !== "local" || !/^[a-zA-Z0-9][a-zA-Z0-9_:+=/.$-]{0,255}$/.test(peer)) {
      throw new SourcePluginError("invalid_peer", bt("b.integrations.sourcePlugins.pluginRegistry.1"));
    }
    const result = await runPluginCommand(plugin, { executable: "dws", args: ["chat", "+conversation-info", `--open-dingtalk-id=${peer}`, "--format=json"] }, { timeoutMs: 10000 });
    let verifiedConversation = "";
    try {
      const page = JSON.parse(result.stdout);
      const info = page?.result?.conversationInfo;
      if (result.status === 0 && !result.error && page.success === true && info?.singleChat === true && typeof info.openConversationId === "string") {
        verifiedConversation = info.openConversationId;
      }
    } catch { /* 缺乏独立映射证据时拒写 */ }
    if (!verifiedConversation) {
      throw new SourcePluginError("unverified_peer", bt("b.integrations.sourcePlugins.pluginRegistry.2"));
    }
    return this.db.sqlite.transaction(() => {
      const chat = getInboxChat(this.db, chatId);
      const self = this.selfIds(id);
      if (!chat || chat.source !== id || chat.chat_type !== "direct" || chat.chat_key !== verifiedConversation ||
          !self.length || self.includes(peer)) throw new SourcePluginError("invalid_peer", bt("b.integrations.sourcePlugins.pluginRegistry.3"));
      const target = chat.reply_target;
      if ((target.chat && target.chat !== "direct") || (target.conversationId && target.conversationId !== chat.chat_key) ||
          (target.openDingtalkId && target.openDingtalkId !== peer)) throw new SourcePluginError("peer_conflict", bt("b.integrations.sourcePlugins.pluginRegistry.4"));
      const changed = target.chat !== "direct" || target.openDingtalkId !== peer || target.conversationId !== chat.chat_key;
      if (changed) {
        this.db.sqlite.query("update inbox_chats set reply_target_json=?, updated_at=? where id=?").run(
          JSON.stringify({ ...target, chat: "direct", openDingtalkId: peer, conversationId: chat.chat_key }), new Date().toISOString(), chat.id
        );
      }
      this.audit(id, "direct_peer_verified", actor, { chat_id: chatId, changed, evidence: "dws.chat.conversation-info" });
      return { changed };
    }).immediate();
  }

  recordGapRetry(id: string, actor: string, chatId: number, start: string, end: string): void {
    const gap = parseGaps(this.requireRecord(id).gaps).find(item => item.start === start && item.end === end);
    if (gap) this.audit(id, "gap_retry_requested", actor, { chat_id: chatId, start, end, prior_attempts: gap.attempts ?? 0, prior_error: gap.error ?? "" });
  }

  /** 本人 ID 候选（只读建议）。 */
  selfIdCandidates(id: string): SelfIdCandidate[] {
    return listSelfIdCandidates(this.db, id);
  }

  saveCursor(id: string, cursor: string): void {
    updateSourcePlugin(this.db, id, { cursor });
  }

  private readonly healthCache = new Map<string, { fingerprint: string; writtenAt: number }>();

  saveHealth(id: string, health: Record<string, unknown>): void {
    const fingerprint = JSON.stringify({
      state: health.state ?? "",
      running: health.running ?? false,
      pid: health.pid ?? 0,
      last_error: health.last_error ?? "",
      reason: health.reason ?? ""
    });
    const now = Date.now();
    const prev = this.healthCache.get(id);
    if (prev && prev.fingerprint === fingerprint && now - prev.writtenAt < 60_000) return;
    this.healthCache.set(id, { fingerprint, writtenAt: now });
    updateSourcePlugin(this.db, id, { health });
  }

  /** TD-2 7.4 断档区间（gap_json）。 */
  saveGaps(id: string, gaps: unknown[]): void {
    updateSourcePlugin(this.db, id, { gaps });
  }

  /** 运行时动作（重启、登录发起）的审计，TD-2 9.2。 */
  recordAction(id: string, action: "restarted" | "login_started", actor?: string): void {
    this.audit(id, action, actor);
  }

  /** 依赖程序升级的审计（发起 / 成功 / 失败）。 */
  recordCliUpdate(id: string, action: string, payload: Record<string, unknown>): void {
    const { actor, ...rest } = payload;
    this.audit(id, action, typeof actor === "string" && actor ? actor : "user", rest);
  }

  private audit(id: string, action: string, actor = "user", payload: Record<string, unknown> = {}): void {
    createPiActionEvent(this.db, {
      action_id: `source-plugin:${id}:${crypto.randomUUID()}`,
      actor,
      event_type: `source_plugin.${action}`,
      payload_json: JSON.stringify({ plugin_instance_id: id, ...payload }),
      reason: `source plugin ${id} ${action}`
    });
  }

  private requirePlugin(pluginId: string): CatalogPlugin {
    const plugin = this.catalog.get(pluginId);
    if (!plugin) throw new SourcePluginError("unknown_plugin", `plugin ${pluginId} is not in the catalog`);
    return plugin;
  }

  private requireRecord(id: string): SourcePluginRecord {
    const record = this.get(id);
    if (!record) throw new SourcePluginError("not_installed", `plugin instance ${id} is not installed`);
    return record;
  }
}

async function runSetup(plugin: CatalogPlugin): Promise<void> {
  const setup = plugin.manifest.setup;
  if (!setup) return;
  const result = await runPluginCommand(plugin, setup.command, {
    env: hostBaseEnv(), timeoutMs: setup.timeout_ms ?? SETUP_DEFAULT_TIMEOUT_MS
  });
  if (result.status !== 0) {
    const detail = result.error ?? result.stderr.trim().split("\n").pop() ?? "";
    throw new SourcePluginError("setup_failed", `setup failed for ${plugin.id}: ${detail}`.trim());
  }
}
