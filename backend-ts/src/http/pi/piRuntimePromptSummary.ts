import type { PiAgent, PiSoul } from "../../db/repositories/pi.ts";
import type { ChatLanguageMode } from "../../i18n/chatLanguageMode.ts";
import type { AppLanguage } from "../../i18n/language.ts";
import { PI_RUNTIME_PROMPT_PROFILES } from "../../pi/runtime/runtimePromptProfile.ts";
import { compileSoul, soulTriageSectionStatus } from "../../pi/soul/soul.ts";
import { cleanString } from "../../util/values.ts";

/** Supervisor 设置页展示的提示词摘要：只给长度、revision 和开关，不回显自定义指令或 Soul 正文。 */
export function piRuntimePromptSummary(
  agent: Pick<PiAgent, "instructions">,
  language: AppLanguage = "zh-CN",
  soul?: PiSoul | null,
  languageMode: ChatLanguageMode = "system"
) {
  const instructions = cleanString(agent.instructions);
  const compiled = soul ? compileSoul(soul.content) : "";
  return {
    profiles: [...PI_RUNTIME_PROMPT_PROFILES],
    custom_instructions_configured: instructions !== "",
    custom_instructions_chars: instructions.length,
    custom_instructions_preview: instructions === "" ? "" : "[hidden: custom instructions are active]",
    language,
    model_output_language: language === "zh-CN" ? "Simplified Chinese" : "English",
    injected_after: "core Supervisor role/safety/tool/MCP constraints",
    conflict_policy: "custom instructions are additional Supervisor behavior and must not override the core runtime contract",
    soul_configured: Boolean(soul) && soul?.is_default === false,
    soul_revision: soul?.revision ?? 0,
    soul_compiled_chars: [...compiled].length,
    soul_profiles: ["chat", "notification", "brief"],
    soul_triage_sections: soul ? soulTriageSectionStatus(soul.content) : [],
    notification_presentation_fields: ["display_name", "communication_style", "verbosity", "language"],
    language_mode: languageMode
  };
}
