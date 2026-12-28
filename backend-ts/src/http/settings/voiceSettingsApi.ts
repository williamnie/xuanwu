import { dirname } from "node:path";
import type { RunnerConfig } from "../../config/env.ts";
import {
  localSettingsPath,
  readLocalSettingsFile,
  readLocalSettingsSync,
  updateLocalSettingsFile,
  type VoiceLocalSettings,
} from "../../config/localSettings.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createDatabaseSecretService } from "../../security/secrets/service.ts";
import { readVoiceConfigFromEnv, type VoiceProviderConfig } from "../app/appVoiceApi.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";

const ASR_SECRET_NAME = "integrations/voice/asr-api-key";
const TTS_SECRET_NAME = "integrations/voice/tts-api-key";
const TEST_TIMEOUT_MS = 20_000;

const ALLOWED_FIELDS = new Set([
  "asr_base_url",
  "asr_api_key",
  "clear_asr_api_key",
  "asr_model",
  "tts_base_url",
  "tts_api_key",
  "clear_tts_api_key",
  "tts_model",
  "tts_voice",
  "auto_speak",
]);

const STRING_FIELDS = [
  "asr_base_url",
  "asr_api_key",
  "asr_model",
  "tts_base_url",
  "tts_api_key",
  "tts_model",
  "tts_voice",
] as const;

type VoiceSettingsContext = {
  config?: RunnerConfig;
  database: RunnerDatabase;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
};

type VoiceSource = "settings" | "env" | "asr" | "none";

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function asrEndpoint(baseUrl: string): string {
  return baseUrl.endsWith("/audio/transcriptions") ? baseUrl : `${baseUrl}/audio/transcriptions`;
}

function ttsEndpoint(baseUrl: string): string {
  return baseUrl.endsWith("/audio/speech") ? baseUrl : `${baseUrl}/audio/speech`;
}

function validateOptionalUrl(raw: string, fieldName: string): void {
  if (!raw) return;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, `${fieldName} must be a valid HTTP(S) URL`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new HttpError(400, `${fieldName} must be an HTTP(S) URL without credentials`);
  }
}

function resolveWithDetails(
  local: VoiceLocalSettings,
  secrets: ReturnType<typeof createDatabaseSecretService>,
  env: Record<string, string | undefined> = process.env,
): { config: VoiceProviderConfig; asrSource: VoiceSource; ttsSource: VoiceSource } {
  const envCfg = readVoiceConfigFromEnv(env);
  const localAsrBase = trimSlash(local.asrBaseUrl ?? "");
  const localAsrKey = local.asrApiKeyRef ? (secrets.resolveOptional(local.asrApiKeyRef) ?? "").trim() : "";
  const localAsrModel = (local.asrModel ?? "").trim();

  const localTtsBase = trimSlash(local.ttsBaseUrl ?? "");
  const localTtsKey = local.ttsApiKeyRef ? (secrets.resolveOptional(local.ttsApiKeyRef) ?? "").trim() : "";
  const localTtsModel = (local.ttsModel ?? "").trim();
  const localTtsVoice = (local.ttsVoice ?? "").trim();

  const envTtsBaseExplicit = trimSlash(env.XUANWU_TTS_BASE_URL ?? "");
  const envTtsKeyExplicit = (env.XUANWU_TTS_API_KEY ?? "").trim();

  const asrBaseUrl = localAsrBase || envCfg.asrBaseUrl;
  const asrApiKey = localAsrKey || envCfg.asrApiKey;
  const asrModel = localAsrModel || envCfg.asrModel;

  const ttsBaseUrl = localTtsBase || envTtsBaseExplicit || localAsrBase || envCfg.ttsBaseUrl;
  const ttsApiKey = localTtsKey || envTtsKeyExplicit || localAsrKey || envCfg.ttsApiKey;
  const ttsModel = localTtsModel || envCfg.ttsModel;
  const ttsVoice = localTtsVoice || envCfg.ttsVoice;
  const autoSpeak = typeof local.autoSpeak === "boolean" ? local.autoSpeak : (envCfg.autoSpeak ?? true);

  const asrSource: VoiceSource = localAsrBase ? "settings" : asrBaseUrl ? "env" : "none";
  const ttsSource: VoiceSource = localTtsBase
    ? "settings"
    : envTtsBaseExplicit
      ? "env"
      : localAsrBase
        ? "asr"
        : ttsBaseUrl
          ? "env"
          : "none";

  return {
    config: { asrBaseUrl, asrApiKey, asrModel, ttsBaseUrl, ttsApiKey, ttsModel, ttsVoice, autoSpeak },
    asrSource,
    ttsSource,
  };
}

/** 供 /api/app/voice/* 实时读取：优先本地设置（含加密密钥），回退环境变量。 */
export function resolveVoiceProviderConfig(context: {
  config?: RunnerConfig;
  database: RunnerDatabase;
  env?: Record<string, string | undefined>;
}): VoiceProviderConfig {
  const stateDir = context.config?.stateDir || dirname(context.database.path);
  const local = readLocalSettingsSync(stateDir).integrations?.voice ?? {};
  const secrets = createDatabaseSecretService(context.database, { stateDir });
  return resolveWithDetails(local, secrets, context.env ?? process.env).config;
}

/** 供 /api/app/voice/preferences 更新自动朗读开关并持久化到本地设置。 */
export async function updateVoiceAutoSpeak(
  context: { config?: RunnerConfig; database: RunnerDatabase },
  autoSpeak: boolean,
): Promise<boolean> {
  const stateDir = context.config?.stateDir || dirname(context.database.path);
  const path = localSettingsPath(stateDir);
  await updateLocalSettingsFile(path, (current) => ({
    ...current,
    integrations: {
      ...current.integrations,
      voice: { ...current.integrations?.voice, autoSpeak },
    },
  }));
  return autoSpeak;
}

/** 构造 0.1s 8kHz 单声道 16-bit PCM 静音 WAV，用于验证 ASR 接口连通性。 */
function buildSilentWav(): Uint8Array<ArrayBuffer> {
  const sampleRate = 8000;
  const numSamples = 800; // 0.1s
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  return new Uint8Array(buffer);
}

export function registerVoiceSettingsRoutes(router: Router, context: VoiceSettingsContext): void {
  const stateDir = context.config?.stateDir || dirname(context.database.path);
  const path = localSettingsPath(stateDir);
  const secrets = createDatabaseSecretService(context.database, { stateDir });
  const env = context.env ?? process.env;
  const doFetch = context.fetchImpl ?? fetch;

  const readLocal = async (): Promise<VoiceLocalSettings> => (await readLocalSettingsFile(path)).integrations?.voice ?? {};

  const publicSettings = (local: VoiceLocalSettings) => {
    const { config: resolved, asrSource, ttsSource } = resolveWithDetails(local, secrets, env);
    return {
      asr_base_url: local.asrBaseUrl ?? "",
      asr_model: local.asrModel ?? "",
      asr_api_key_configured: Boolean(local.asrApiKeyRef && secrets.describe(local.asrApiKeyRef)?.status === "active"),
      tts_base_url: local.ttsBaseUrl ?? "",
      tts_model: local.ttsModel ?? "",
      tts_voice: local.ttsVoice ?? "",
      tts_api_key_configured: Boolean(local.ttsApiKeyRef && secrets.describe(local.ttsApiKeyRef)?.status === "active"),
      auto_speak: resolved.autoSpeak ?? true,
      effective: {
        asr_enabled: Boolean(resolved.asrBaseUrl),
        asr_model: resolved.asrBaseUrl ? resolved.asrModel : "",
        asr_source: asrSource,
        tts_enabled: Boolean(resolved.ttsBaseUrl),
        tts_model: resolved.ttsBaseUrl ? resolved.ttsModel : "",
        tts_voice: resolved.ttsBaseUrl ? resolved.ttsVoice : "",
        tts_source: ttsSource,
      },
    };
  };

  router.get("/api/settings/voice", async () => json(publicSettings(await readLocal())));

  router.put("/api/settings/voice", async (request) => {
    const body = await parseJsonBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "settings must be an object");
    }
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some((key) => !ALLOWED_FIELDS.has(key))) {
      throw new HttpError(400, "unsupported settings field");
    }
    for (const key of STRING_FIELDS) {
      if (input[key] !== undefined && typeof input[key] !== "string") {
        throw new HttpError(400, `${key} must be a string`);
      }
    }
    for (const key of ["clear_asr_api_key", "clear_tts_api_key", "auto_speak"] as const) {
      if (input[key] !== undefined && typeof input[key] !== "boolean") {
        throw new HttpError(400, `${key} must be a boolean`);
      }
    }

    const nextAsrBaseUrl = input.asr_base_url !== undefined ? trimSlash(input.asr_base_url as string) : undefined;
    const nextTtsBaseUrl = input.tts_base_url !== undefined ? trimSlash(input.tts_base_url as string) : undefined;
    if (nextAsrBaseUrl !== undefined) validateOptionalUrl(nextAsrBaseUrl, "asr_base_url");
    if (nextTtsBaseUrl !== undefined) validateOptionalUrl(nextTtsBaseUrl, "tts_base_url");

    const saved = await updateLocalSettingsFile(path, (current) => {
      const next: VoiceLocalSettings = { ...current.integrations?.voice };
      if (nextAsrBaseUrl !== undefined) {
        if (nextAsrBaseUrl) next.asrBaseUrl = nextAsrBaseUrl;
        else delete next.asrBaseUrl;
      }
      if (input.asr_model !== undefined) {
        const value = (input.asr_model as string).trim();
        if (value) next.asrModel = value;
        else delete next.asrModel;
      }
      if (input.clear_asr_api_key === true) {
        delete next.asrApiKeyRef;
      }
      const asrKey = (input.asr_api_key as string | undefined)?.trim();
      if (asrKey) {
        next.asrApiKeyRef = secrets.putOrRotate(ASR_SECRET_NAME, asrKey, "user", "updated voice ASR API key").ref;
      }

      if (nextTtsBaseUrl !== undefined) {
        if (nextTtsBaseUrl) next.ttsBaseUrl = nextTtsBaseUrl;
        else delete next.ttsBaseUrl;
      }
      if (input.tts_model !== undefined) {
        const value = (input.tts_model as string).trim();
        if (value) next.ttsModel = value;
        else delete next.ttsModel;
      }
      if (input.tts_voice !== undefined) {
        const value = (input.tts_voice as string).trim();
        if (value) next.ttsVoice = value;
        else delete next.ttsVoice;
      }
      if (input.clear_tts_api_key === true) {
        delete next.ttsApiKeyRef;
      }
      const ttsKey = (input.tts_api_key as string | undefined)?.trim();
      if (ttsKey) {
        next.ttsApiKeyRef = secrets.putOrRotate(TTS_SECRET_NAME, ttsKey, "user", "updated voice TTS API key").ref;
      }
      if (typeof input.auto_speak === "boolean") {
        next.autoSpeak = input.auto_speak;
      }

      const nextIntegrations = { ...current.integrations };
      if (Object.keys(next).length > 0) nextIntegrations.voice = next;
      else delete nextIntegrations.voice;
      return { ...current, integrations: nextIntegrations };
    });

    return json(publicSettings(saved.integrations?.voice ?? {}));
  });

  router.post("/api/settings/voice/test", async (request) => {
    const body = (await parseJsonBody(request).catch(() => null)) as { target?: unknown } | null;
    const target = body?.target === "asr" ? "asr" : body?.target === "tts" ? "tts" : "";
    if (!target) {
      throw new HttpError(400, "target must be 'asr' or 'tts'");
    }
    const local = await readLocal();
    const { config: cfg } = resolveWithDetails(local, secrets, env);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
    try {
      if (target === "asr") {
        if (!cfg.asrBaseUrl) {
          throw new HttpError(400, "ASR 接口尚未配置");
        }
        const form = new FormData();
        form.append("file", new File([buildSilentWav()], "ping.wav", { type: "audio/wav" }));
        form.append("model", cfg.asrModel);
        const headers: Record<string, string> = {};
        if (cfg.asrApiKey) headers.Authorization = `Bearer ${cfg.asrApiKey}`;
        const response = await doFetch(asrEndpoint(cfg.asrBaseUrl), {
          method: "POST",
          headers,
          body: form,
          signal: controller.signal,
        });
        if (!response.ok) {
          const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
          return json(
            { error: detail ? `HTTP ${response.status}: ${detail}` : `ASR 上游返回 HTTP ${response.status}` },
            { status: 502 },
          );
        }
        return json({ ok: true, target: "asr", model: cfg.asrModel });
      }

      if (!cfg.ttsBaseUrl) {
        throw new HttpError(400, "TTS 接口尚未配置");
      }
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (cfg.ttsApiKey) headers.Authorization = `Bearer ${cfg.ttsApiKey}`;
      const response = await doFetch(ttsEndpoint(cfg.ttsBaseUrl), {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cfg.ttsModel,
          voice: cfg.ttsVoice,
          input: "测试",
          response_format: "mp3",
          speed: 1.0,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
        return json(
          { error: detail ? `HTTP ${response.status}: ${detail}` : `TTS 上游返回 HTTP ${response.status}` },
          { status: 502 },
        );
      }
      const bytes = (await response.arrayBuffer()).byteLength;
      return json({ ok: true, target: "tts", bytes, model: cfg.ttsModel, voice: cfg.ttsVoice });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
    } finally {
      clearTimeout(timer);
    }
  });
}
