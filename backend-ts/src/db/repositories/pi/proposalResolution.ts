/**
 * ADR-XW-0103 第 4 节：提案最后是怎么了结的。
 *
 * `status = rejected` 混了很多种情况（自己先回了、已经处理了、草稿没用上、系统关掉），其中只有用户明确说判断不对才是否定信号。
 * 学习、分拣纠正和统计一律看这里得出的 `resolution`，不看 `status`。写入和历史回填用同一个函数，免得两套口径。
 * 空串：还没决定，或用户关掉时没说原因——不知道为什么，就不从中学。
 */
export const PROPOSAL_RESOLUTIONS = ["", "approved", "handled_by_user", "draft_unused", "edited", "corrected", "expired"] as const;
export type ProposalResolution = typeof PROPOSAL_RESOLUTIONS[number];

/** 网页「丢弃草稿」写的固定原因（frontend/src/api/inboxItems.js）。 */
const DISCARDED_DRAFT = new Set(["", "discard", "user discarded inbox reply draft"]);
const SYSTEM_ACTORS = new Set(["", "system", "inbox_autonomy", "skill_candidates"]);
/** 看到用户已经自己回了 / 自己做了而替他关掉的身份。 */
const USER_DID_IT_ACTORS = new Set(["inbox_self_reply", "own_session"]);

export function proposalResolution(input: {
  status: string; decidedBy: string; reason: string; actionTypes: string[];
}): ProposalResolution {
  if (input.status === "approved") return "approved";
  if (input.status !== "rejected") return "";
  if (USER_DID_IT_ACTORS.has(input.decidedBy)) return "handled_by_user";
  if (SYSTEM_ACTORS.has(input.decidedBy)) return "expired";
  const reason = input.reason.trim();
  const code = /^(?:user_)?(handled|replied|edited|ignore|todo|other)(?::|$)/.exec(reason)?.[1];
  if (code === "handled" || code === "replied") return "handled_by_user";
  if (code === "edited") return "edited";
  if (code) return "corrected";
  if (input.actionTypes.length === 1 && input.actionTypes[0] === "message.reply_draft" && DISCARDED_DRAFT.has(reason)) return "draft_unused";
  return reason === "" ? "" : "corrected";
}
