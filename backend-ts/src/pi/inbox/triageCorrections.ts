/**
 * 分拣上下文的「用户纠正」块：用户对本会话先前判断的明确纠正，让分拣越用越准。
 *
 * - 分拣调试 / 关提案时写的标注里，期望结论和玄武判断不同的（判为 X → 用户纠正为 Y，带用户备注）；
 * - 本会话被用户本人驳回的提案（带驳回原因）。系统驳回、「我已经处理了」「改了再建」不算，见 inboxRejectedProposals.ts；
 * - 同一次分拣既有标注又有驳回时只留标注（标注信息更全）；
 * - 合并后新到旧，最多 CORRECTION_LIMIT 条，有独立预算；没有纠正时整块不渲染（不改变没有纠正的会话的上下文）。
 * 用户与第三方文本一律经 neutralize；不放原始消息正文，只放结论的 purpose（数据块外不放外部原文）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listInboxChatUserRejectedProposals } from "../../db/repositories/inbox/inboxRejectedProposals.ts";
import { listInboxChatAnnotationCorrections } from "../../db/repositories/inbox/inboxTriageAnnotations.ts";
import type { BlockParts, TriageContextBlockName } from "./triageContext.ts";
import { localDateTime, neutralize } from "./triageContext.ts";
import { fitBlock } from "./triageContextParts.ts";
import { notRelatedLinkCorrections } from "../ownSessions/ownSessionLinkItem.ts";
import { bt } from "../../i18n/text.ts";

export const CORRECTION_LIMIT = 8;
const TEXT_MAX_CHARS = 80;

/** 关提案时的原因代码（proposalCloseReason.ts 的 `user_<code>`）换成用户看到的说法。 */
const CLOSE_REASON_LABELS = (): Record<string, string> => ({ user_ignore: bt("b.pi.inbox.triageCorrections.1"), user_todo: bt("b.pi.inbox.triageCorrections.2"), user_other: bt("b.pi.inbox.triageCorrections.3") });

export function correctionParts(db: RunnerDatabase, chatId: number, timeZone: string): BlockParts {
  const annotations = listInboxChatAnnotationCorrections(db, chatId, CORRECTION_LIMIT);
  const annotatedRuns = new Set(annotations.map((item) => item.triage_run_id));
  const entries = [
    ...annotations.map((item) => {
      const detail = clip(item.detail);
      const project = item.expected_project ? bt("b.pi.inbox.triageCorrections.4", { clip: clip(item.expected_project) }) : "";
      const note = clip(item.note);
      const correction = item.expected_conclusion === item.predicted_conclusion
        ? bt("b.pi.inbox.triageCorrections.6", { value: clip(item.predicted_project) || bt("b.pi.inbox.triageCorrections.5"), clip: clip(item.expected_project) })
        : bt("b.pi.inbox.triageCorrections.8", { value: item.predicted_conclusion || bt("b.pi.inbox.triageCorrections.7"), expected_conclusion: item.expected_conclusion, project });
      return {
        at: item.updated_at,
        line: `- ${localDateTime(item.updated_at, timeZone)} ${correction}` +
          `${detail ? bt("b.pi.inbox.triageCorrections.9", { detail }) : ""}${note ? bt("b.pi.inbox.triageCorrections.10", { note }) : ""}`
      };
    }),
    ...listInboxChatUserRejectedProposals(db, chatId, CORRECTION_LIMIT).filter((row) => !annotatedRuns.has(row.triage_run_id)).map((row) => {
      const detail = clip(row.purpose || row.reason || row.summary);
      const why = rejectionReason(row.decision_reason);
      return {
        at: row.rejected_at,
        line: bt("b.pi.inbox.triageCorrections.12", { localDateTime: localDateTime(row.rejected_at, timeZone), conclusion: row.conclusion, value: detail ? bt("b.pi.inbox.triageCorrections.9", { detail }) : "", value2: why ? bt("b.pi.inbox.triageCorrections.11", { why }) : "" })
      };
    }),
    // ADR-XW-0102：关联到用户自己的会话，被用户说"不是这个"。
    ...notRelatedLinkCorrections(db, chatId, CORRECTION_LIMIT).map((row) => ({
      at: row.at, line: `- ${localDateTime(row.at, timeZone)} ${row.line}`
    }))
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, CORRECTION_LIMIT);
  return {
    heading: bt("b.pi.inbox.triageCorrections.13", { CORRECTION_LIMIT }),
    lines: entries.map((entry) => neutralize(entry.line)),
    empty: ""
  };
}

/** 有纠正时按块预算裁剪；没有时返回空串（整块不渲染）。 */
export function correctionsText(
  db: RunnerDatabase, chatId: number, timeZone: string, budget: number, truncated: TriageContextBlockName[]
): string {
  const parts = correctionParts(db, chatId, timeZone);
  return parts.lines.length === 0 ? "" : fitBlock(parts, budget, "corrections", truncated);
}

function rejectionReason(raw: string): string {
  const match = /^(user_[a-z]+)(?::\s*(.*))?$/s.exec(raw.trim());
  if (match && CLOSE_REASON_LABELS()[match[1]!]) {
    const note = clip(match[2] ?? "");
    return match[1] === "user_other" && note ? note : `${CLOSE_REASON_LABELS()[match[1]!]}${note ? bt("b.pi.inbox.triageCorrections.14", { note }) : ""}`;
  }
  return clip(raw);
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > TEXT_MAX_CHARS ? `${flat.slice(0, TEXT_MAX_CHARS)}…` : flat;
}
