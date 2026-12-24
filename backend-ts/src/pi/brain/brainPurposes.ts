/**
 * R1：直接调模型（不开 Pi 会话）的每一种用途，以及它用 `pi.model_policy` 的哪一档模型。
 * v0.4.0 M2.8 起只有两档：chat（大脑）和 triage（便宜档：初筛、抽取、摘要、记忆整理）。
 * 清单见 docs/pi-brain-call-inventory.md 表 1.2。新增用途在这里登记；不要借用别的用途的名字。
 */
import type { ModelPurpose } from "../runtime/modelPolicy.ts";

export const BRAIN_PURPOSES = {
  completion_reply: "chat",
  inbox_triage: "triage",
  self_reply_review: "triage",
  reply_shadow_judge: "triage",
  person_topics: "triage",
  project_profile: "triage",
  card_revision: "triage",
  connection_test: "triage",
  onboarding_know: "triage",
  onboarding_say: "triage",
  tell: "triage",
  rule_learn: "triage",
  memory_extract: "triage",
  memory_consolidate: "triage",
  memory_digest: "triage",
  // ADR-XW-0103 §8.5：把导入的笔记提炼成项目须知；任务开工前从中挑几条。
  project_notes: "triage",
  project_note_pick: "triage",
  // ADR-XW-0102：用户自开会话的"这件事干了啥"，会话停下来后整理一次。
  own_session_summary: "triage",
  // ADR-XW-0102：把外部消息转进已有会话续聊前，先读该会话上下文再合成贴合语境的续聊提示词。
  own_session_continuation: "triage",
  // ADR-XW-0103：消息处理完以后，归纳用户最后做了什么，记成先例。
  handling_case: "triage",
  // ADR-XW-0101：每 2 天把反复处理的事总结成候选技能（要写可执行的清单，用对话模型）。
  skill_discovery: "chat",
  // ADR-XW-0103 §6.2：早报提「做到一半停下的」之前，核对是不是其实已经做完了。
  stalled_check: "triage",
  // ADR-XW-0103 §7.6：放开自动的技能，动手前核对这次满不满足它的自动条件。
  skill_auto_check: "triage",
  // ADR-XW-0104 §7：汇报发出前看是不是少问了主人一句；主人回话后看他是不是答应了要去做一件事。
  matter_delivery_check: "chat",
  owner_promise: "chat",
  // ADR-XW-0104 §8：手上有活时，主人的话是不是叫停其中一件；回话之前核对，先停下再说停了。
  owner_stop_check: "chat",
  // 会话标题一直用对话模型（Pi Supervisor 的模型），不是分拣模型。
  session_title: "chat"
} as const satisfies Record<string, ModelPurpose>;

export type BrainPurpose = keyof typeof BRAIN_PURPOSES;
