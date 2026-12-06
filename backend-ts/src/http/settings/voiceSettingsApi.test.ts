import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildConfig } from "../../config/env.ts";
import { openDatabase } from "../../db/database.ts";
import { createSecretService } from "../../security/secrets/service.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { createDefaultRouter } from "../server.ts";

const track = useDatabaseCleanup();
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const stateDir = await mkdtemp(join(tmpdir(), "voice-settings-"));
  roots.push(stateDir);
  const database = track(await openDatabase({ stateDir }));
  const router = createDefaultRouter({ database, config: buildConfig({ stateDir, dbPath: database.path }) });
  const request = (method: string, body?: unknown, suffix = "") =>
    router.handle(
      new Request(`http://localhost/api/settings/voice${suffix}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      }),
    );
  const appStatus = () => router.handle(new Request("http://localhost/api/app/voice/status"));
  const appPrefs = (body: unknown) =>
    router.handle(
      new Request("http://localhost/api/app/voice/preferences", {
        method: "POST",
        headers: { "content-type": "application/json", "x-xuanwu-user": "owner" },
        body: JSON.stringify(body),
      }),
    );
  return { stateDir, request, appStatus, appPrefs };
}

test("voice settings store API keys in vault, mask responses, and feed /api/app/voice/status", async () => {
  const f = await fixture();
  const putRes = await f.request("PUT", {
    asr_base_url: "https://voice.example/v1/",
    asr_api_key: "sk-asr-secret",
    asr_model: "whisper-large-v3",
    tts_base_url: "https://tts.example/v1",
    tts_api_key: "sk-tts-secret",
    tts_model: "tts-1-hd",
    tts_voice: "nova",
    auto_speak: false,
  });
  expect(putRes.status).toBe(200);

  // 留空保存不应覆盖已存密钥
  expect((await f.request("PUT", { asr_api_key: "", tts_api_key: "" })).status).toBe(200);

  const getRes = await f.request("GET");
  expect(getRes.status).toBe(200);
  const text = await getRes.text();
  expect(text).not.toContain("sk-asr-secret");
  expect(text).not.toContain("sk-tts-secret");

  const data = JSON.parse(text);
  expect(data).toMatchObject({
    asr_base_url: "https://voice.example/v1",
    asr_model: "whisper-large-v3",
    asr_api_key_configured: true,
    tts_base_url: "https://tts.example/v1",
    tts_model: "tts-1-hd",
    tts_voice: "nova",
    tts_api_key_configured: true,
    auto_speak: false,
    effective: {
      asr_enabled: true,
      asr_model: "whisper-large-v3",
      asr_source: "settings",
      tts_enabled: true,
      tts_model: "tts-1-hd",
      tts_voice: "nova",
      tts_source: "settings",
    },
  });

  const rawFile = await readFile(join(f.stateDir, "runner-settings.local.json"), "utf8");
  expect(rawFile).not.toContain("sk-asr-secret");
  expect(rawFile).not.toContain("sk-tts-secret");
  const parsed = JSON.parse(rawFile).integrations.voice;
  expect(parsed.asrApiKeyRef).toBe("secret://integrations/voice/asr-api-key");
  expect(parsed.ttsApiKeyRef).toBe("secret://integrations/voice/tts-api-key");
  const secrets = createSecretService({ stateDir: f.stateDir });
  expect(secrets.resolve(parsed.asrApiKeyRef)).toBe("sk-asr-secret");
  expect(secrets.resolve(parsed.ttsApiKeyRef)).toBe("sk-tts-secret");

  // /api/app/voice/status 实时生效
  const statusRes = await f.appStatus();
  expect(statusRes.status).toBe(200);
  expect(await statusRes.json()).toEqual({
    asr_enabled: true,
    tts_enabled: true,
    asr_model: "whisper-large-v3",
    tts_model: "tts-1-hd",
    tts_voice: "nova",
    auto_speak: false,
  });

  // 手机 App 可通过 /api/app/voice/preferences 切换自动朗读并同步到设置页
  const prefRes = await f.appPrefs({ auto_speak: true });
  expect(prefRes.status).toBe(200);
  expect(await prefRes.json()).toEqual({ ok: true, auto_speak: true });
  expect(await (await f.appStatus()).json()).toMatchObject({ auto_speak: true });
  expect(await (await f.request("GET")).json()).toMatchObject({ auto_speak: true });

  // 清除密钥后不再标记为已配置
  const clearRes = await f.request("PUT", { clear_asr_api_key: true, clear_tts_api_key: true });
  expect(clearRes.status).toBe(200);
  expect(await clearRes.json()).toMatchObject({
    asr_api_key_configured: false,
    tts_api_key_configured: false,
  });
});

test("voice settings test endpoint verifies ASR and TTS connectivity", async () => {
  const f = await fixture();
  let failTts = false;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/audio/transcriptions")) {
        expect(req.headers.get("authorization")).toBe("Bearer sk-asr");
        return Response.json({ text: "" });
      }
      if (path.endsWith("/audio/speech")) {
        expect(req.headers.get("authorization")).toBe("Bearer sk-asr");
        if (failTts) return new Response("tts upstream error", { status: 429 });
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { "content-type": "audio/mpeg" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  try {
    // 仅配置 ASR Base URL 和 Key 时，TTS 自动复用 ASR 端点和 Key
    expect(
      (await f.request("PUT", { asr_base_url: `${server.url.href}v1`, asr_api_key: "sk-asr" })).status,
    ).toBe(200);

    const asrTest = await f.request("POST", { target: "asr" }, "/test");
    expect(asrTest.status).toBe(200);
    expect(await asrTest.json()).toMatchObject({ ok: true, target: "asr" });

    const ttsTest = await f.request("POST", { target: "tts" }, "/test");
    expect(ttsTest.status).toBe(200);
    expect(await ttsTest.json()).toMatchObject({ ok: true, target: "tts", bytes: 4 });

    failTts = true;
    const failedTest = await f.request("POST", { target: "tts" }, "/test");
    expect(failedTest.status).toBe(502);
    expect(await failedTest.json()).toEqual({ error: "HTTP 429: tts upstream error" });
  } finally {
    server.stop(true);
  }
});

test("voice settings reject invalid URLs and unsupported fields", async () => {
  const f = await fixture();
  expect((await f.request("PUT", { asr_base_url: "file:///etc/passwd" })).status).toBe(400);
  expect((await f.request("PUT", { tts_base_url: "https://user:pass@example.com/v1" })).status).toBe(400);
  expect((await f.request("PUT", { unknown_field: "x" })).status).toBe(400);
  expect((await f.request("POST", { target: "other" }, "/test")).status).toBe(400);
});
