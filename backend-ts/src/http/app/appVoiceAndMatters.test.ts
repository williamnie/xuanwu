import { describe, expect, test } from "bun:test";
import { EventBus } from "../../events/bus.ts";
import { createMatter } from "../../pi/matters/matterStore.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createRouter } from "../router.ts";
import { registerPiMattersRoutes } from "../pi/piMattersApi.ts";
import { registerAppVoiceRoutes } from "./appVoiceApi.ts";

const open = useTestDatabase("app-voice-matters-");

describe("appVoiceApi & /api/app/matters", () => {
  test("voice status reflects env config and proxies transcribe + speak", async () => {
    const router = createRouter();
    const calls: Array<{ url: string; method: string; auth?: string }> = [];
    registerAppVoiceRoutes(router, {
      config: () => ({
        asrBaseUrl: "https://voice.example/v1",
        asrApiKey: "sk-asr-test",
        asrModel: "whisper-large-v3",
        ttsBaseUrl: "https://voice.example/v1",
        ttsApiKey: "sk-tts-test",
        ttsModel: "tts-1",
        ttsVoice: "nova",
      }),
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url, method: init?.method ?? "GET", auth: headers.Authorization });
        if (url.endsWith("/audio/transcriptions")) {
          return new Response(JSON.stringify({ text: "把客厅鱼缸灯关了" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/audio/speech")) {
          return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x03]), {
            status: 200,
            headers: { "content-type": "audio/mpeg" },
          });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
    });

    const statusRes = await router.handle(new Request("http://localhost/api/app/voice/status"));
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({
      asr_enabled: true,
      tts_enabled: true,
      asr_model: "whisper-large-v3",
      tts_model: "tts-1",
      tts_voice: "nova",
      auto_speak: true,
    });

    const form = new FormData();
    form.append("file", new File([new Uint8Array([1, 2, 3, 4])], "clip.m4a", { type: "audio/mp4" }));
    const asrRes = await router.handle(
      new Request("http://localhost/api/app/voice/transcribe", {
        method: "POST",
        headers: { "x-xuanwu-user": "owner" },
        body: form,
      }),
    );
    expect(asrRes.status).toBe(200);
    expect(await asrRes.json()).toEqual({ text: "把客厅鱼缸灯关了" });

    const ttsRes = await router.handle(
      new Request("http://localhost/api/app/voice/speak", {
        method: "POST",
        headers: { "content-type": "application/json", "x-xuanwu-user": "owner" },
        body: JSON.stringify({ text: "好的，鱼缸灯已关闭" }),
      }),
    );
    expect(ttsRes.status).toBe(200);
    expect(ttsRes.headers.get("content-type")).toContain("audio/mpeg");
    expect(new Uint8Array(await ttsRes.arrayBuffer())).toEqual(new Uint8Array([0x49, 0x44, 0x33, 0x03]));

    expect(calls[0]).toEqual({
      url: "https://voice.example/v1/audio/transcriptions",
      method: "POST",
      auth: "Bearer sk-asr-test",
    });
    expect(calls[1]).toEqual({
      url: "https://voice.example/v1/audio/speech",
      method: "POST",
      auth: "Bearer sk-tts-test",
    });
  });

  test("voice endpoints return 503 when not configured", async () => {
    const router = createRouter();
    registerAppVoiceRoutes(router, {
      config: () => ({
        asrBaseUrl: "",
        asrApiKey: "",
        asrModel: "whisper-1",
        ttsBaseUrl: "",
        ttsApiKey: "",
        ttsModel: "tts-1",
        ttsVoice: "alloy",
      }),
    });
    const statusRes = await router.handle(new Request("http://localhost/api/app/voice/status"));
    expect(await statusRes.json()).toEqual({
      asr_enabled: false,
      tts_enabled: false,
      asr_model: "",
      tts_model: "",
      tts_voice: "",
      auto_speak: true,
    });
    const ttsRes = await router.handle(
      new Request("http://localhost/api/app/voice/speak", {
        method: "POST",
        headers: { "content-type": "application/json", "x-xuanwu-user": "owner" },
        body: JSON.stringify({ text: "hello" }),
      }),
    );
    expect(ttsRes.status).toBe(503);
  });

  test("/api/app/matters exposes matter list, detail, amend and status", async () => {
    const db = await open();
    const bus = new EventBus();
    const router = createRouter();
    registerPiMattersRoutes(router, { database: db, bus }, "/api/app/matters");

    const created = createMatter(db, {
      title: "MacBook Pro 比价",
      originKind: "owner_message",
      originRef: "app:msg:1",
    });

    const listRes = await router.handle(new Request("http://localhost/api/app/matters?all=1"));
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { matters: Array<{ id: number; title: string }> };
    expect(listData.matters.some((m) => m.id === created.id)).toBe(true);

    const amendRes = await router.handle(
      new Request(`http://localhost/api/app/matters/${created.id}/amend`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-xuanwu-user": "owner" },
        body: JSON.stringify({ text: "优先看有国补的渠道" }),
      }),
    );
    expect(amendRes.status).toBe(200);

    const detailRes = await router.handle(new Request(`http://localhost/api/app/matters/${created.id}`));
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { matter: { intents: Array<{ raw_quote: string }> } };
    expect(detail.matter.intents.some((i) => i.raw_quote.includes("国补"))).toBe(true);
  });
});
