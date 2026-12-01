/**
 * TD-7 第 6 节：从 persona 一次性迁移到 Soul（纯函数，迁移脚本与测试共用）。
 *
 * | persona 字段            | 去向 |
 * | `personality`           | “它是谁 · 性格” |
 * | `communication_style`   | “它是谁 · 口吻” |
 * | `verbosity`             | “口吻”后追加一句 |
 * | `language_mode`         | 不进 Soul，转为 `chat.language_mode` |
 * | `enabled = 0`           | 用默认模板，不写入 persona 字段 |
 * | supervisor 显示名       | “它是谁 · 名字” |
 */
import type { ChatLanguageMode } from "../../i18n/chatLanguageMode.ts";
import { DEFAULT_SOUL, SOUL_DEFAULT_NAME } from "./soul.ts";
import { bt } from "../../i18n/text.ts";

export type LegacyPersonaFields = {
  enabled: number;
  personality: string;
  communication_style: string;
  verbosity: string;
  language_mode: string;
};

/** 默认 supervisor 名称（`ensureDefaultPiAgent`）不算用户设置的显示名。 */
const DEFAULT_SUPERVISOR_NAMES = new Set(["", "Xuanwu Supervisor"]);

const VERBOSITY_SENTENCE = (): Record<string, string> => ({
  concise: bt("b.pi.soul.soulFromPersona.1"),
  detailed: bt("b.pi.soul.soulFromPersona.2")
});

export function soulFromPersona(persona: LegacyPersonaFields | null, supervisorName: string): string {
  const name = DEFAULT_SUPERVISOR_NAMES.has(supervisorName.trim()) ? SOUL_DEFAULT_NAME() : inline(supervisorName);
  let soul = replaceField(DEFAULT_SOUL(), bt("b.pi.soul.soulFromPersona.3"), name);
  if (persona?.enabled !== 1) return soul;
  const personality = inline(persona.personality);
  if (personality !== "") soul = replaceField(soul, bt("b.pi.soul.soulFromPersona.4"), personality);
  const tone = inline(persona.communication_style) || currentField(soul, bt("b.pi.soul.soulFromPersona.5"));
  const extra = VERBOSITY_SENTENCE()[persona.verbosity] ?? "";
  soul = replaceField(soul, bt("b.pi.soul.soulFromPersona.5"), extra === "" ? tone : joinSentences([tone, extra]));
  return soul;
}

/** 只有启用了 persona 且选择跟随用户时才是 `follow_user`，与迁移前 `conversationOutputLanguage` 的行为一致。 */
export function chatLanguageModeFromPersona(persona: LegacyPersonaFields | null): ChatLanguageMode {
  return persona?.enabled === 1 && persona.language_mode === "follow_user" ? "follow_user" : "system";
}

function fieldPattern(field: string): RegExp {
  return new RegExp(`^- ${field}：.*$`, "m");
}

function replaceField(soul: string, field: string, value: string): string {
  return soul.replace(fieldPattern(field), () => bt("b.pi.soul.soulFromPersona.6", { field, value }));
}

function currentField(soul: string, field: string): string {
  return fieldPattern(field).exec(soul)?.[0].replace(`- ${field}：`, "") ?? "";
}

/** 多行文本合成一行列表项：去掉行首列表符号，句末无标点时补“；”。 */
function inline(value: string): string {
  return joinSentences(value.split(/\r?\n/).map((line) => line.replace(/^\s*[-*]\s+/, "").trim()));
}

function joinSentences(parts: string[]): string {
  return parts.filter(Boolean).reduce((joined, part) => {
    if (joined === "") return part;
    return /[。！？.!?；;，,]$/.test(joined) ? `${joined}${part}` : bt("b.pi.soul.soulFromPersona.7", { joined, part });
  }, "");
}
