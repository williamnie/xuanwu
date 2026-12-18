/**
 * TD-2 / TD-5 第 4 节：来源插件设置接口（插件中心页面）。
 *
 * | GET  /api/source-plugins                    目录插件 + 已安装实例：版本、来源、健康、设置结构与非秘密值 |
 * | GET  /api/source-plugins/:id/checks         现场检测依赖与授权（auth.check 退出码 + 脱敏首行） |
 * | POST /api/source-plugins/:id/install        安装（检测 requires、跑 setup，默认不启用） |
 * | POST /api/source-plugins/:id/enable         启用并启动 |
 * | POST /api/source-plugins/:id/disable        停用并停止 |
 * | PUT  /api/source-plugins/:id/settings       改设置；secret 只写不回显（明文进 secret store，库里只存 secret:// 引用） |
 * | POST /api/source-plugins/:id/restart        重启已启用实例（改设置后生效） |
 * | POST /api/source-plugins/:id/login          发起 auth.login，返回脱敏后的首段输出（链接、设备码） |
 * | GET  /api/source-plugins/:id/login          登录进度 |
 * | POST/GET /api/source-plugins/:id/cli-upgrade  依赖程序升级与进度（sourcePluginCliUpgradeApi.ts） |
 * | POST/GET /api/source-plugins/:id/cli-install  一键安装依赖程序与进度（同上） |
 *
 * 响应里永远不出现 secret 的值或引用，只有 `secrets.<KEY>.configured`。
 * 写操作只接受用户：带 `x-xuanwu-managed-execution: 1` 的托管执行者一律 403。审计由 PluginRegistry 写 `pi_action_events`。
 */
import { registerInboxAttachmentRoutes } from "../pi/inboxAttachmentsApi.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { SourcePluginRecord } from "../../db/repositories/sourcePlugins.ts";
import { type CatalogPlugin, isListedPlugin } from "../../integrations/sourcePlugins/pluginCatalog.ts";
import { defaultWhich } from "../../integrations/sourcePlugins/cliUpgradeCommand.ts";
import { cliInstallSupport } from "../../integrations/sourcePlugins/pluginCliInstall.ts";
import { SourcePluginError } from "../../integrations/sourcePlugins/pluginRegistry.ts";
import { registerCliUpgradeRoutes } from "./sourcePluginCliUpgradeApi.ts";
import type { SourcePluginRuntime } from "../../integrations/sourcePlugins/sourcePluginRuntime.ts";
import { createDatabaseSecretService, type SecretService } from "../../security/secrets/service.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, type JsonObject } from "../../util/values.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { objectBody } from "../pi/piInboxTriageDebugValues.ts";
import { bt } from "../../i18n/text.ts";

export type SourcePluginsApiContext = {
  database: RunnerDatabase;
  runtime: SourcePluginRuntime;
  secrets?: () => SecretService;
};

const STDERR_TAIL_LIMIT = 4 * 1024;

export function registerSourcePluginRoutes(router: Router, context: SourcePluginsApiContext): void {
  let secrets: SecretService | undefined;
  const active = { ...context, secrets: context.secrets ?? (() => (secrets ??= createDatabaseSecretService(context.database))) };
  router.get("/api/source-plugins", () => json(listView(active.runtime)));
  // 消息附件由来源插件取（personal-agent-experience 10.4），和插件接口一起注册。
  registerInboxAttachmentRoutes(router, {
    database: context.database, stateDir: context.runtime.stateDir,
    fetch: (source, ref, outDir) => context.runtime.media(source, ref, outDir)
  });
  router.get("/api/source-plugins/:id/checks", async (request) => json(await active.runtime.checks(requireKnown(active.runtime, request))));
  router.post("/api/source-plugins/:id/install", (request) => install(active, request));
  router.post("/api/source-plugins/:id/enable", (request) => setEnabled(active, request, true));
  router.post("/api/source-plugins/:id/disable", (request) => setEnabled(active, request, false));
  router.put("/api/source-plugins/:id/settings", (request) => putSettings(active, request));
  router.post("/api/source-plugins/:id/restart", (request) => restart(active, request));
  router.post("/api/source-plugins/:id/login", (request) => startLogin(active, request));
  router.post("/api/source-plugins/:id/recover-direct-peer", async request => {
    const actor = requireUser(request);
    const record = requireInstalled(active.runtime, request);
    const body = await objectBody(request);
    if (!Number.isSafeInteger(body.chat_id) || typeof body.openDingtalkId !== "string") throw new HttpError(400, bt("b.http.settings.sourcePluginsApi.1"));
    return json(await guarded(() => active.runtime.registry.recoverDirectPeer(record.id, Number(body.chat_id), String(body.openDingtalkId), actor)));
  });
  router.post("/api/source-plugins/:id/retry-gap", async request => {
    const actor = requireUser(request);
    const record = requireInstalled(active.runtime, request);
    const body = await objectBody(request);
    const chatId = Number(body.chat_id);
    const { start, end } = body;
    if (record.plugin_id !== "dingtalk" || !Number.isSafeInteger(body.chat_id) || chatId <= 0 ||
        typeof start !== "string" || typeof end !== "string" || !Number.isFinite(Date.parse(start)) ||
        !Number.isFinite(Date.parse(end)) || Date.parse(start) > Date.parse(end)) throw new HttpError(400, bt("b.http.settings.sourcePluginsApi.2"));
    const supervisor = active.runtime.supervisor(record.id);
    if (!supervisor) throw new HttpError(409, bt("b.http.settings.sourcePluginsApi.3"));
    active.runtime.registry.recordGapRetry(record.id, actor, chatId, start, end);
    const report = await supervisor.retryGap(start, end, chatId);
    if (!report) throw new HttpError(409, bt("b.http.settings.sourcePluginsApi.4"));
    return json(report);
  });
  // 本人 ID 候选：从已收到的消息里按"出现在几个不同单聊"排序，供用户选，不自动写入。
  router.get("/api/source-plugins/:id/self-candidates", (request) => {
    const id = requireKnown(active.runtime, request);
    return json({ candidates: active.runtime.registry.selfIdCandidates(id), self_ids: active.runtime.registry.selfIds(id) });
  });
  registerCliUpgradeRoutes(router, active.runtime, { requireUser, requireKnown, requireInstalled, objectBody });
  router.get("/api/source-plugins/:id/login", (request) => json({ login: active.runtime.login.get(requireKnown(active.runtime, request)) }));
}

function listView(runtime: SourcePluginRuntime): JsonObject {
  const records = new Map(runtime.registry.list().map((record) => [record.id, record]));
  const health = new Map(runtime.health().map((item) => [item.id, item.health as JsonObject]));
  const plugins: JsonObject[] = runtime.catalog.list()
    .filter((plugin) => isListedPlugin(plugin, records.has(plugin.id)))
    .map((plugin) => pluginView(runtime, plugin, records.get(plugin.id), health.get(plugin.id)));
  for (const record of records.values()) {
    if (!runtime.catalog.get(record.plugin_id)) plugins.push(pluginView(runtime, undefined, record, health.get(record.id)));
  }
  return { plugins, diagnostics: runtime.catalog.diagnostics.map((item) => ({ reason: redactSensitiveText(item.reason) })) };
}

/** 一个插件的页面视图；secret 只给是否已配置。 */
export function pluginView(
  runtime: SourcePluginRuntime, plugin: CatalogPlugin | undefined, record: SourcePluginRecord | undefined, health: JsonObject | undefined
): JsonObject {
  const manifest = plugin?.manifest;
  const settings = manifest?.settings ?? [];
  const id = record?.id ?? plugin!.id;
  const setupMissing = record ? missingRequiredSettings(settings, record) : [];
  return {
    id,
    plugin_id: record?.plugin_id ?? plugin!.id,
    name: manifest?.name ?? id,
    description: manifest?.description ?? "",
    version: plugin?.version ?? record?.version ?? "",
    installed_version: record?.version ?? "",
    origin: plugin?.origin ?? record?.origin ?? "catalog",
    plugin_missing: !plugin,
    installed: Boolean(record),
    enabled: record?.enabled ?? false,
    running: runtime.isRunning(id),
    host: record?.host ?? "local",
    mode: manifest?.source.mode ?? "",
    capabilities: { history: Boolean(manifest?.source.history), send: Boolean(manifest?.source.send) },
    catch_up: manifest?.source.catch_up ?? "none",
    default_tier: manifest?.source.default_tier ?? {},
    requires: (manifest?.requires ?? []).map((item) => ({
      bin: item.bin, install_doc: item.install_doc ?? "", install: cliInstallSupport(item), installed: defaultWhich(item.bin) !== null,
      update: record && item.update ? runtime.cliUpdates.status(item.bin) ?? null : null
    })),
    auth: { check: Boolean(manifest?.auth?.check), login: Boolean(manifest?.auth?.login) },
    settings: settings.map((setting) => ({
      key: setting.key, label: setting.label, type: setting.type, description: setting.description ?? "",
      required: setting.required === true, options: setting.options ?? [], role: setting.role ?? "",
      ...(setting.type === "secret" ? {} : { default: setting.default ?? null })
    })),
    values: record ? { ...record.settings } : {},
    secrets: Object.fromEntries(settings.filter((setting) => setting.type === "secret")
      .map((setting) => [setting.key, { configured: Boolean(record?.secret_refs[setting.key]) }])),
    setup_missing: setupMissing.map((setting) => setting.key),
    health: withSetupHealth(healthView(record, health), record, setupMissing),
    gaps: record?.gaps ?? []
  };
}

type ManifestSetting = NonNullable<CatalogPlugin["manifest"]["settings"]>[number];

/** 必填但没填的设置（secret 看是否配置了引用）。 */
export function missingRequiredSettings(settings: readonly ManifestSetting[], record: SourcePluginRecord): ManifestSetting[] {
  return settings.filter((setting) => {
    if (setting.required !== true) return false;
    if (setting.type === "secret") return !record.secret_refs[setting.key];
    const value = record.settings[setting.key] ?? setting.default;
    if (Array.isArray(value)) return value.every((item) => String(item).trim() === "");
    return value === undefined || value === null || String(value).trim() === "";
  });
}

/**
 * 插件进程本身正常，但必填设置没填时也不算健康：没填本人 ID，用户自己发的消息会被当成别人发的去分拣。
 * 只在进程层面是 healthy 时覆盖成 degraded，真正的故障原因优先。
 */
function withSetupHealth(view: JsonObject, record: SourcePluginRecord | undefined, missing: ManifestSetting[]): JsonObject {
  if (!record?.enabled || missing.length === 0 || view.state !== "healthy") return view;
  const selfMissing = missing.some((setting) => setting.role === "self_id");
  return { ...view, state: "degraded", reason: selfMissing ? "self_id_missing" : "settings_missing" };
}

function healthView(record: SourcePluginRecord | undefined, health: JsonObject | undefined): JsonObject {
  if (!record) return { state: "disabled", reason: "not_installed", last_error: "", stderr_tail: "", checked_at: "" };
  const source = health ?? {};
  return {
    state: cleanString(source.state) || (record.enabled ? "disconnected" : "disabled"),
    reason: cleanString(source.reason),
    last_error: redactSensitiveText(cleanString(source.last_error)),
    stderr_tail: redactSensitiveText(String(source.stderr_tail ?? "")).slice(-STDERR_TAIL_LIMIT),
    checked_at: cleanString(source.checked_at),
    last_success_at: cleanString(source.last_success_at),
    next_restart_at: cleanString(source.next_restart_at),
    last_exit: source.last_exit ?? null,
    issues: source.issues ?? {}
  };
}

async function install(context: Required<SourcePluginsApiContext>, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const id = routeId(request);
  await guarded(() => context.runtime.registry.install(id, { actor }));
  return json(currentView(context.runtime, id));
}

async function setEnabled(context: Required<SourcePluginsApiContext>, request: Request, enabled: boolean): Promise<Response> {
  const actor = requireUser(request);
  const id = requireInstalled(context.runtime, request).id;
  await guarded(() => enabled ? context.runtime.enable(id, actor) : context.runtime.disable(id, actor));
  return json(currentView(context.runtime, id));
}

async function putSettings(context: Required<SourcePluginsApiContext>, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const record = requireInstalled(context.runtime, request);
  const body = await objectBody(request);
  const values = optionalObject(body.values, "values");
  const secretInput = optionalObject(body.secrets, "secrets");
  const plugin = context.runtime.registry.plugin(record);
  if (!plugin) throw new HttpError(409, `plugin ${record.plugin_id} is no longer in the catalog`);
  const secretKeys = new Set((plugin.manifest.settings ?? []).filter((setting) => setting.type === "secret").map((setting) => setting.key));
  const secretValues: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(secretInput)) {
    if (!secretKeys.has(key)) throw new HttpError(400, `${key} is not a secret setting`);
    if (typeof value !== "string") throw new HttpError(400, `${key} must be a string`);
    // 留空表示保留当前凭据（与 API Key 字段的现有交互一致）。
    if (value.trim() !== "") secretValues.push([key, value]);
  }
  // 先校验非秘密设置，避免设置无效时已写入 secret store。
  if (Object.keys(values).length > 0 || secretValues.length === 0) {
    await guarded(async () => context.runtime.registry.updateSettings(record.id, { values }, actor));
  }
  if (secretValues.length > 0) {
    const secretRefs: Record<string, string> = {};
    for (const [key, value] of secretValues) {
      const metadata = context.secrets().putOrRotate(`source-plugins/${record.id}/${key}`, value, actor, `source plugin ${record.id} setting ${key}`);
      secretRefs[key] = metadata.ref;
    }
    await guarded(async () => context.runtime.registry.updateSettings(record.id, { secretRefs }, actor));
  }
  const running = context.runtime.isRunning(record.id);
  return json({ plugin: currentView(context.runtime, record.id), restart_required: running });
}

async function restart(context: Required<SourcePluginsApiContext>, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const record = requireInstalled(context.runtime, request);
  if (!record.enabled) throw new HttpError(409, bt("b.http.settings.sourcePluginsApi.5"));
  await context.runtime.restart(record.id, actor);
  return json(currentView(context.runtime, record.id));
}

async function startLogin(context: Required<SourcePluginsApiContext>, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const id = requireKnown(context.runtime, request);
  const plugin = context.runtime.catalog.get(context.runtime.registry.get(id)?.plugin_id ?? id);
  if (!plugin?.manifest.auth?.login) throw new HttpError(400, bt("b.http.settings.sourcePluginsApi.6"));
  return json({ login: await context.runtime.startLogin(id, actor) });
}

function currentView(runtime: SourcePluginRuntime, id: string): JsonObject {
  const record = runtime.registry.get(id) ?? undefined;
  const plugin = runtime.catalog.get(record?.plugin_id ?? id);
  const health = runtime.health().find((item) => item.id === id)?.health as JsonObject | undefined;
  return pluginView(runtime, plugin, record, health);
}

async function guarded<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SourcePluginError) {
      const status = error.code === "not_installed" || error.code === "unknown_plugin" ? 404
        : error.code === "already_installed" ? 409 : 400;
      throw new HttpError(status, redactSensitiveText(error.message));
    }
    throw error;
  }
}

function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, bt("b.http.settings.sourcePluginsApi.7"));
  }
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

function routeId(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = decodeURIComponent(parts[parts.indexOf("source-plugins") + 1] ?? "");
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(raw)) throw new HttpError(400, bt("b.http.settings.sourcePluginsApi.8"));
  return raw;
}

function requireKnown(runtime: SourcePluginRuntime, request: Request): string {
  const id = routeId(request);
  if (!runtime.registry.get(id) && !runtime.catalog.get(id)) throw new HttpError(404, `plugin ${id} not found`);
  return id;
}

function requireInstalled(runtime: SourcePluginRuntime, request: Request): SourcePluginRecord {
  const record = runtime.registry.get(routeId(request));
  if (!record) throw new HttpError(404, bt("b.http.settings.sourcePluginsApi.9"));
  return record;
}

function optionalObject(value: unknown, name: string): JsonObject {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, bt("b.http.settings.sourcePluginsApi.10", { name }));
  return value as JsonObject;
}
