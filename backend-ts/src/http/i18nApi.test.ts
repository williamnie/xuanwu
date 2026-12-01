import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../db/database.ts";
import { buildPiRuntimeSystemPrompt } from "./pi/piRuntimePrompt.ts";
import { createDefaultRouter } from "./server.ts";
import { inferAppLanguageFromText } from "../i18n/language.ts";
import { conversationOutputLanguage } from "./pi/piConversationApi.ts";
import { useDatabaseCleanup } from "../testing/harness.ts";

const trackDatabase = useDatabaseCleanup();

const BASE_URL = "http://127.0.0.1:3008";

describe("i18n API", () => {
  test("persists the selected application language and injects it into the PI prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-i18n-"));
    const database = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
    try {
      const router = createDefaultRouter({ database });
      const initial = await router.handle(new Request(`${BASE_URL}/api/i18n`));
      expect(await initial.json()).toEqual({
        time_zone: expect.any(String),
        time_zone_source: "system",
        language: "zh-CN",
        language_source: "default",
        supported_languages: ["zh-CN", "en-US"],
        chat_language_mode: "system",
        supported_chat_language_modes: ["system", "follow_user"]
      });

      const saved = await router.handle(new Request(`${BASE_URL}/api/i18n`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ language: "en-US" })
      }));
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ language: "en-US", language_source: "user" });

      // 时区是用户设置：保存后成为整个玄武的本地时间口径，非法值 400。
      const zoned = await router.handle(new Request(`${BASE_URL}/api/i18n`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ time_zone: "America/Los_Angeles" })
      }));
      expect(await zoned.json()).toMatchObject({ time_zone: "America/Los_Angeles", time_zone_source: "user" });
      const badZone = await router.handle(new Request(`${BASE_URL}/api/i18n`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ time_zone: "Mars/Base" })
      }));
      expect(badZone.status).toBe(400);

      const summary = await router.handle(new Request(`${BASE_URL}/api/pi/supervisor/runtime-prompt`));
      expect(await summary.json()).toMatchObject({
        runtime_prompt_summary: {
          language: "en-US",
          model_output_language: "English"
        }
      });

      const prompt = buildPiRuntimeSystemPrompt({
        agent: agentRecord(),
        conversationID: "i18n-prompt",
        promptProfile: "chat",
      }, database);
      expect(prompt).toContain("current system language is English (en-US)");
      expect(prompt).toContain("must be in English");
      expect(prompt).not.toContain("same language as the user's latest message");

      const overridden = buildPiRuntimeSystemPrompt({
        agent: agentRecord(),
        conversationID: "i18n-conversation-override",
        outputLanguage: "zh-CN",
        promptProfile: "chat"
      }, database);
      expect(overridden).toContain("当前系统语言为简体中文");
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("infers a supported language for follow-user conversation turns", () => {
    expect(inferAppLanguageFromText("帮我 fix login bug", "en-US")).toBe("zh-CN");
    expect(inferAppLanguageFromText("Please fix login", "zh-CN")).toBe("en-US");
    expect(inferAppLanguageFromText("#123", "zh-CN")).toBe("zh-CN");
  });

  test("lets a chat turn override the global language without changing internal profiles", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-conversation-language-"));
    const database = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
    try {
      const router = createDefaultRouter({ database });
      await router.handle(new Request(`${BASE_URL}/api/i18n`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ language: "en-US" })
      }));
      // TD-7：由系统设置 chat.language_mode 决定，默认跟随系统语言。
      expect(conversationOutputLanguage(database, undefined, "帮我看看这个任务")).toBeUndefined();
      const mode = await router.handle(new Request(`${BASE_URL}/api/i18n`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_language_mode: "follow_user" })
      }));
      expect(await mode.json()).toMatchObject({ language: "en-US", chat_language_mode: "follow_user" });
      const chatPrompt = buildPiRuntimeSystemPrompt({ agent: agentRecord(), conversationID: "follow-user", promptProfile: "chat" }, database);
      expect(chatPrompt).toContain("For final Chat prose only, follow the language of the current user message.");

      expect(conversationOutputLanguage(database, undefined, "帮我看看这个任务")).toBe("zh-CN");
      expect(conversationOutputLanguage(database, "en-US", "帮我看看这个任务")).toBe("en-US");
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test("rejects unsupported languages without changing the preference", async () => {
    const root = await mkdtemp(join(tmpdir(), "xuanwu-i18n-invalid-"));
    const database = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
    try {
      const router = createDefaultRouter({ database });
      const response = await router.handle(new Request(`${BASE_URL}/api/i18n`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ language: "fr-FR" })
      }));
      expect(response.status).toBe(400);
      const badMode = await router.handle(new Request(`${BASE_URL}/api/i18n`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ language: "en-US", chat_language_mode: "always_english" })
      }));
      expect(badMode.status).toBe(400);
      const current = await router.handle(new Request(`${BASE_URL}/api/i18n`));
      expect(await current.json()).toMatchObject({ language: "zh-CN", chat_language_mode: "system" });
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

function agentRecord() {
  return {
    id: "runner-default", name: "Xuanwu Supervisor", enabled: 1, provider: "openai-codex", model_provider: "openai-codex",
    model_id: "gpt-5.1-codex-mini", thinking_level: "low", cwd_policy: "project", tools_json: "[]", instructions: "", max_concurrent_runs: 1,
    status: "idle", created_at: "2026-07-27T00:00:00.000Z", updated_at: "2026-07-27T00:00:00.000Z"
  };
}
