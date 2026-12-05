import { cleanString } from "../../util/values.ts";

export const PI_RUNTIME_PROMPT_PROFILES = [
  "chat",
  "acceptance",
  "memory_reflection",
  "recovery",
  "manager_cycle",
  "notification",
  "brief",
  // R5：收件箱审议（只读工具 + 固定 JSON 输出），见 pi/brain/inboxDeliberation.ts。
  "inbox_review",
  // R7：主动回合（只读工具 + 固定 JSON 输出），见 pi/brain/proactiveTurn.ts。
  "proactive",
  // v0.4.0：主 Pi 管事回合（Matter 工具），见 pi/matters/mainPi.ts。
  "main"
] as const;

export type PiRuntimePromptProfile = typeof PI_RUNTIME_PROMPT_PROFILES[number];

export type PiChatToolMode = "full" | "legacy_full" | "review";

export function resolvePiChatToolMode(
  review: boolean,
  env: Record<string, string | undefined> = process.env
): PiChatToolMode {
  if (review) return "review";
  return cleanString(env.XUANWU_PI_CHAT_TOOL_SURFACE).toLowerCase() === "legacy_full"
    ? "legacy_full"
    : "full";
}
