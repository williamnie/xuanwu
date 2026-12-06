/**
 * 手机端语音代理接口（OpenAI 兼容 ASR / TTS）：
 * - API Key 与 Base URL 仅保留在服务端本地设置或环境变量，不落手机端。
 *
 * | GET  | /api/app/voice/status     | 检查服务端是否已配置 ASR / TTS |
 * | POST | /api/app/voice/transcribe | 音频转文字（转发至 OpenAI 兼容 /audio/transcriptions） |
 * | POST | /api/app/voice/speak      | 文字转语音（转发至 OpenAI 兼容 /audio/speech） |
 */
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_TTS_CHARS = 4000;
const UPSTREAM_TIMEOUT_MS = 45_000;

export type VoiceProviderConfig = {
  asrBaseUrl: string;
  asrApiKey: string;
  asrModel: string;
  ttsBaseUrl: string;
  ttsApiKey: string;
  ttsModel: string;
  ttsVoice: string;
  autoSpeak?: boolean;
};

export type AppVoiceRouteOptions = {
  config?: () => VoiceProviderConfig;
  saveAutoSpeak?: (autoSpeak: boolean) => Promise<boolean> | boolean;
  fetchImpl?: typeof fetch;
};

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function readVoiceConfigFromEnv(env: Record<string, string | undefined> = process.env): VoiceProviderConfig {
  const defaultBase = trimSlash(env.OPENAI_BASE_URL ?? "");
  const defaultKey = (env.OPENAI_API_KEY ?? "").trim();
  const asrBaseUrl = trimSlash(env.XUANWU_ASR_BASE_URL ?? defaultBase);
  const asrApiKey = (env.XUANWU_ASR_API_KEY ?? defaultKey).trim();
  const asrModel = (env.XUANWU_ASR_MODEL ?? "whisper-1").trim() || "whisper-1";
  const ttsBaseUrl = trimSlash(env.XUANWU_TTS_BASE_URL ?? asrBaseUrl);
  const ttsApiKey = (env.XUANWU_TTS_API_KEY ?? asrApiKey).trim();
  const ttsModel = (env.XUANWU_TTS_MODEL ?? "tts-1").trim() || "tts-1";
  const ttsVoice = (env.XUANWU_TTS_VOICE ?? "alloy").trim() || "alloy";
  const rawAutoSpeak = (env.XUANWU_TTS_AUTO_SPEAK ?? "").trim().toLowerCase();
  const autoSpeak = rawAutoSpeak === "false" || rawAutoSpeak === "0" ? false : true;
  return { asrBaseUrl, asrApiKey, asrModel, ttsBaseUrl, ttsApiKey, ttsModel, ttsVoice, autoSpeak };
}

function asrEndpoint(baseUrl: string): string {
  return baseUrl.endsWith("/audio/transcriptions") ? baseUrl : `${baseUrl}/audio/transcriptions`;
}

function ttsEndpoint(baseUrl: string): string {
  return baseUrl.endsWith("/audio/speech") ? baseUrl : `${baseUrl}/audio/speech`;
}

export function registerAppVoiceRoutes(router: Router, options: AppVoiceRouteOptions = {}): void {
  const readConfig = options.config ?? (() => readVoiceConfigFromEnv());
  const doFetch = options.fetchImpl ?? fetch;

  router.get("/api/app/voice/status", () => {
    const cfg = readConfig();
    return json({
      asr_enabled: Boolean(cfg.asrBaseUrl),
      tts_enabled: Boolean(cfg.ttsBaseUrl),
      asr_model: cfg.asrBaseUrl ? cfg.asrModel : "",
      tts_model: cfg.ttsBaseUrl ? cfg.ttsModel : "",
      tts_voice: cfg.ttsBaseUrl ? cfg.ttsVoice : "",
      auto_speak: cfg.autoSpeak ?? true,
    });
  });

  router.post("/api/app/voice/preferences", async (request) => {
    requireAutonomyUser(request);
    const body = (await parseJsonBody(request)) as { auto_speak?: unknown } | null;
    if (!body || typeof body.auto_speak !== "boolean") {
      throw new HttpError(400, "auto_speak must be a boolean");
    }
    const saved = options.saveAutoSpeak ? await options.saveAutoSpeak(body.auto_speak) : body.auto_speak;
    return json({ ok: true, auto_speak: saved });
  });

  router.post("/api/app/voice/transcribe", async (request) => {
    requireAutonomyUser(request);
    const cfg = readConfig();
    if (!cfg.asrBaseUrl) {
      throw new HttpError(503, "服务端尚未配置语音识别接口（可在 Web「设置 → AI 连接」或环境变量 XUANWU_ASR_BASE_URL 中配置）");
    }
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) {
      throw new HttpError(400, "缺少音频文件字段 file");
    }
    if (file.size <= 0) {
      throw new HttpError(400, "音频文件为空");
    }
    if (file.size > MAX_AUDIO_BYTES) {
      throw new HttpError(400, "音频文件过大（上限 25MB）");
    }
    const language = typeof form?.get("language") === "string" ? String(form.get("language")).trim() : "";

    const upstreamForm = new FormData();
    upstreamForm.append("file", file, file.name || "voice.m4a");
    upstreamForm.append("model", cfg.asrModel);
    if (language) upstreamForm.append("language", language);

    const headers: Record<string, string> = {};
    if (cfg.asrApiKey) headers.Authorization = `Bearer ${cfg.asrApiKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const response = await doFetch(asrEndpoint(cfg.asrBaseUrl), {
        method: "POST",
        headers,
        body: upstreamForm,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new HttpError(502, `语音识别上游返回错误（HTTP ${response.status}）`);
      }
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      let text = "";
      if (contentType.includes("application/json")) {
        const data = (await response.json()) as { text?: unknown };
        text = typeof data?.text === "string" ? data.text.trim() : "";
      } else {
        text = (await response.text()).trim();
      }
      return json({ text });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "语音识别请求失败，请检查服务端 ASR 配置");
    } finally {
      clearTimeout(timer);
    }
  });

  router.post("/api/app/voice/speak", async (request) => {
    requireAutonomyUser(request);
    const cfg = readConfig();
    if (!cfg.ttsBaseUrl) {
      throw new HttpError(503, "服务端尚未配置语音合成接口（可在 Web「设置 → AI 连接」或环境变量 XUANWU_TTS_BASE_URL 中配置）");
    }
    const body = (await parseJsonBody(request)) as { text?: unknown; voice?: unknown; speed?: unknown } | null;
    const rawText = typeof body?.text === "string" ? body.text.trim() : "";
    if (!rawText) {
      throw new HttpError(400, "朗读内容不能为空");
    }
    const input = rawText.length > MAX_TTS_CHARS ? rawText.slice(0, MAX_TTS_CHARS) : rawText;
    const voice = typeof body?.voice === "string" && body.voice.trim() ? body.voice.trim() : cfg.ttsVoice;
    const speed = typeof body?.speed === "number" && Number.isFinite(body.speed)
      ? Math.min(2, Math.max(0.5, body.speed))
      : 1.0;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.ttsApiKey) headers.Authorization = `Bearer ${cfg.ttsApiKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const response = await doFetch(ttsEndpoint(cfg.ttsBaseUrl), {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cfg.ttsModel,
          voice,
          input,
          response_format: "mp3",
          speed,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new HttpError(502, `语音合成上游返回错误（HTTP ${response.status}）`);
      }
      const bytes = await response.arrayBuffer();
      const contentType = response.headers.get("content-type") || "audio/mpeg";
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": contentType,
          "cache-control": "no-store",
        },
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "语音合成请求失败，请检查服务端 TTS 配置");
    } finally {
      clearTimeout(timer);
    }
  });
}
