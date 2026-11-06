/**
 * TD-1 3.2 档位解析与 5.1 本人校验。纯函数，不碰数据库。
 */
import type { InboxChatType, InboxTier, InboxTierOverride } from "../../db/repositories/inbox/inboxTypes.ts";

/** 插件建议的默认档位（TD-2 manifest `source.default_tier`），按 chat_type 给。 */
export type PluginDefaultTiers = Partial<Record<InboxChatType, InboxTier>>;

export type TierInputs = {
  chatType: InboxChatType;
  /** 1. 会话上的显式设置 */
  chatOverride?: InboxTierOverride;
  /** 2. 人上的显式设置：单聊时是对方，群里是该条消息的发送方 */
  personOverride?: InboxTierOverride;
  /** 3. 单聊对方是系统号（钉钉电话等，personal-agent-experience 10.3）：默认不看 */
  systemAccount?: boolean;
  /** 4. 插件默认 */
  pluginDefaults?: PluginDefaultTiers;
};

export type TierResolution = { tier: InboxTier; from: "chat" | "person" | "system_account" | "plugin" | "system" };

/** 5. 系统默认：单聊 triage，其余（群、邮件线程、other）context_only。 */
export function systemDefaultTier(chatType: InboxChatType): InboxTier {
  return chatType === "direct" ? "triage" : "context_only";
}

export function resolveInboxTier(inputs: TierInputs): TierResolution {
  if (inputs.chatOverride) return { tier: inputs.chatOverride, from: "chat" };
  if (inputs.personOverride) return { tier: inputs.personOverride, from: "person" };
  if (inputs.systemAccount) return { tier: "excluded", from: "system_account" };
  const plugin = inputs.pluginDefaults?.[inputs.chatType];
  if (plugin) return { tier: plugin, from: "plugin" };
  return { tier: systemDefaultTier(inputs.chatType), from: "system" };
}

export type SelfVerification = { isSelf: boolean; corrected: boolean };

/**
 * 宿主校验 is_self：插件值 OR sender_key ∈ 本人 ID 列表。
 * 只能把假改成真；插件说是本人时宿主不会推翻（本人 ID 列表可能不全）。
 */
export function verifyIsSelf(pluginIsSelf: boolean, senderKey: string, selfIds: Iterable<string>): SelfVerification {
  if (pluginIsSelf) return { isSelf: true, corrected: false };
  const key = senderKey.trim();
  if (key === "") return { isSelf: false, corrected: false };
  for (const id of selfIds) {
    if (id.trim() === key) return { isSelf: true, corrected: true };
  }
  return { isSelf: false, corrected: false };
}
