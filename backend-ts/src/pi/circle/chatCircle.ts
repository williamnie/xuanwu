/**
 * 消息页右侧"Pi 认识的 X"与结论行（docs/design/personal-agent-experience.md 5.4）：
 * - 单聊：对方是谁（圈子 · 人）；会话绑了项目：项目介绍（圈子 · 项目）；
 * - 每条结论做到了哪一步：提案等你 / 已做 / 你没要 / 你自己回过了；建好的 issue 现在什么状态；待办还开着没。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { latestCounterpartSenderKey } from "../../db/repositories/inbox/inboxEvents.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { SELF_REPLY_ACTOR } from "../inbox/selfReplySupersede.ts";
import { circlePerson, circleProjects, type CirclePerson, type CircleProject } from "./circleView.ts";

export type DecisionOutcome = {
  decision_id: number;
  /** waiting：等你点头；done：已做；declined：你没要；replied：你自己回过了；open / closed：待办 */
  state: "waiting" | "done" | "declined" | "replied" | "open" | "closed" | "";
  issue?: { id: number; status: string };
};

export type ChatCircle = { person: CirclePerson | null; project: CircleProject | null; outcomes: DecisionOutcome[] };

export function chatCircle(db: RunnerDatabase, chatId: number): ChatCircle | null {
  const chat = getInboxChat(db, chatId);
  if (!chat) return null;
  const key = chat.chat_type === "direct" ? latestCounterpartSenderKey(db, chat.id) : "";
  const rows = db.sqlite.query<{ id: number; proposal_id: string; attention_item_id: number }, [number]>(
    "select id, proposal_id, attention_item_id from inbox_decisions where inbox_chat_id=? order by id desc limit 200"
  ).all(chat.id);
  return {
    person: key ? circlePerson(db, chat.source, key) : null,
    project: chat.project_id ? circleProjects(db).find((project) => project.project_id === chat.project_id) ?? null : null,
    outcomes: rows.map((row) => outcome(db, row))
  };
}

function outcome(db: RunnerDatabase, row: { id: number; proposal_id: string; attention_item_id: number }): DecisionOutcome {
  if (row.proposal_id) {
    const proposal = getActionProposal(db, row.proposal_id);
    // source_excerpt 首行是 proposal:<id>，其后每行一个 external_event（issueCreatePayload）
    const issue = db.sqlite.query<{ id: number; status: string }, [string, string]>(
      "select id, status from issues where source_excerpt=?1 or substr(source_excerpt, 1, length(?2))=?2 order by id desc limit 1"
    ).get(`proposal:${row.proposal_id}`, `proposal:${row.proposal_id}\n`);
    if (issue) return { decision_id: row.id, state: "done", issue };
    if (!proposal) return { decision_id: row.id, state: "" };
    if (proposal.status === "proposed") return { decision_id: row.id, state: "waiting" };
    if (proposal.status === "rejected") return { decision_id: row.id, state: proposal.decided_by === SELF_REPLY_ACTOR ? "replied" : "declined" };
    return { decision_id: row.id, state: "done" };
  }
  if (row.attention_item_id > 0) {
    const status = db.sqlite.query<{ status: string }, [number]>("select status from attention_inbox_items where id=?").get(row.attention_item_id)?.status;
    return { decision_id: row.id, state: status === "new" ? "open" : status ? "closed" : "" };
  }
  return { decision_id: row.id, state: "" };
}
