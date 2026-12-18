/**
 * 上手对话底部的"对 Pi 说"：用户随时说一句（"我还用飞书""孟浩是做落地页的""时区不对"），
 * Pi 回一句话，并且只做三类事：跳到某一步、跳过某一步、把用户说的事实记下来（user_explicit，可撤销）。
 * 别的事 Pi 只回答，不动手；对外发消息、改权限这类不在这里做。
 */
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { rememberPiMemoryItem, type PiMemoryItem } from "../../db/repositories/pi.ts";
import { cleanString } from "../../util/values.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { memoryImportSecretReason } from "../memory/memoryImport.ts";
import { reusableMemoryRejection } from "../memory/memoryPolicy.ts";
import { modelJson, OnboardingError } from "./onboardingErrors.ts";
import { currentOnboardingStep, isOnboardingStep, ONBOARDING_STEPS, readOnboardingState, type OnboardingStep } from "./onboardingState.ts";
import { bt } from "../../i18n/text.ts";

export const SAY_SCHEMA_ID = "onboarding.say.v1";
const SAY_MAX = 500;

export const SAY_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "action", "step", "remember"],
  properties: {
    reply: { type: "string" },
    action: { type: "string", enum: ["none", "goto_step", "skip_step", "remember"] },
    step: { type: "string", enum: ["", ...ONBOARDING_STEPS] },
    remember: { type: "string" }
  }
};

const STEP_LABELS = (): Record<OnboardingStep, string> => ({
  tools: bt("b.pi.onboarding.onboardingSay.11"),
  know: bt("b.pi.onboarding.onboardingSay.1"),
  messages: bt("b.pi.onboarding.onboardingSay.2"),
  contact: bt("b.pi.onboarding.onboardingSay.3"),
  boundaries: bt("b.pi.onboarding.onboardingSay.4"),
  report: bt("b.pi.onboarding.onboardingSay.5")
});

export const SAY_SYSTEM_PROMPT = `你是用户的个人助理 Pi，正在带用户第一次上手玄武。说中文，口语、简短，一两句话。
上手有 ${ONBOARDING_STEPS.length} 步：
${ONBOARDING_STEPS.map((step) => `- ${STEP_LABELS()[step]}`).join("\n")}

根据用户这句话选一个 action：
- goto_step：用户想做或重做某一步（"帮我接一下飞书" → messages；"时区不对" → contact）。step 填那一步。
- skip_step：用户说这一步先不做。step 填那一步。
- remember：用户告诉你一个关于他自己、同事或项目的长期事实或偏好（"孟浩是做落地页的""回复别太长"）。
  remember 填一句要记下的话，用第三人称写清楚主语，不超过 60 字。
- none：其他情况，只在 reply 里回答。
你不能替用户发消息、改权限、花钱或删东西；被要求时在 reply 里说明要用户自己确认。
不用的字段填空字符串。
只输出一个 JSON 对象：{"reply":"…","action":"none","step":"","remember":""}。不要输出 JSON 以外的文字。`;

export type SayResult = { reply: string; action: "none" | "goto_step" | "skip_step" | "remember"; step: OnboardingStep | ""; memory: PiMemoryItem | null };

export async function onboardingSay(
  db: RunnerDatabase, input: { text: unknown; actor: string; model?: TriageModel; signal?: AbortSignal; now?: Date }
): Promise<SayResult> {
  const text = cleanString(input.text);
  if (!text) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingSay.6"));
  if (text.length > SAY_MAX) throw new OnboardingError(400, bt("b.pi.onboarding.onboardingSay.7", { SAY_MAX }));
  if (!input.model) throw new OnboardingError(409, bt("b.pi.onboarding.onboardingSay.8"));
  const state = readOnboardingState(db);
  const current = currentOnboardingStep(state);
  const progress = ONBOARDING_STEPS.map((step) => `${step}: ${state.steps[step].status}`).join(", ");
  const response = await input.model({
    systemPrompt: SAY_SYSTEM_PROMPT,
    userPrompt: `上手进度：${progress}；当前这一步：${current || "都做完了"}\n用户说：${text}`,
    schema: SAY_OUTPUT_SCHEMA, schemaId: SAY_SCHEMA_ID, attempt: 1, signal: input.signal ?? new AbortController().signal
  });
  const parsed = parseSayOutput(response.output);
  if (parsed.action !== "remember") return { ...parsed, memory: null };
  const now = input.now ?? new Date();
  const memory = rememberSaid(db, parsed.remember, text, cleanString(input.actor) || "operator", now);
  return { reply: parsed.reply, action: memory ? "remember" : "none", step: "", memory };
}

export function parseSayOutput(raw: unknown): { reply: string; action: SayResult["action"]; step: OnboardingStep | ""; remember: string } {
  const value = modelJson(raw);
  const action = ["goto_step", "skip_step", "remember"].includes(String(value.action)) ? value.action as SayResult["action"] : "none";
  const step = isOnboardingStep(cleanString(value.step)) ? cleanString(value.step) as OnboardingStep : "";
  const reply = cleanString(value.reply).slice(0, 400) || bt("b.pi.onboarding.onboardingSay.9");
  const remember = cleanString(value.remember).slice(0, 120);
  if ((action === "goto_step" || action === "skip_step") && !step) return { reply, action: "none", step: "", remember: "" };
  if (action === "remember" && !remember) return { reply, action: "none", step: "", remember: "" };
  return { reply, action, step, remember };
}

/** 用户亲口说的事实：直接记（user_explicit），回执里带撤销。像密钥的不记。 */
function rememberSaid(db: RunnerDatabase, line: string, said: string, actor: string, now: Date): PiMemoryItem | null {
  if (memoryImportSecretReason(line)) return null;
  const memoryKey = `onboarding.said.${createHash("sha256").update(line).digest("hex").slice(0, 12)}`;
  const rejection = reusableMemoryRejection({
    content: line, kind: "user_preference", memoryKey, scope: "global", confidence: "high",
    source: "manual_settings", userAuthorized: true, authority: "user_explicit"
  });
  if (rejection) return null;
  return rememberPiMemoryItem(db, {
    id: crypto.randomUUID(), scope: "global", scope_id: "", memory_key: memoryKey, kind: "user_preference", content: line,
    layer: "long_term", confidence: "high", authority: "user_explicit", authorized_by: actor, authorized_at: now.toISOString(),
    source_type: "onboarding", source_id: "say", citation_type: "onboarding", citation_id: "say",
    citation_label: bt("b.pi.onboarding.onboardingSay.10", { value: said.slice(0, 40) })
  });
}
