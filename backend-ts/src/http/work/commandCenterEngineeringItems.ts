import { isManualWork } from "../../domain/work/manualWork.ts";
/**
 * 待我处理里的"工程活"卡片（docs/design/personal-agent-experience.md 5.1）：Pi 从消息里认出的工程活已经建成
 * triage issue（还没排队），卡片讲清楚来源（谁、哪个会话、原话）→ Pi 做到了哪一步 → 为什么是这个项目，
 * 用户点"开始"才进执行队列。
 *
 * 数据只读：issue 的 `source_turn_id = inbox_chat:<id>`、`source_excerpt` 首行 `proposal:<id>`（由
 * piActionProposalExecution 的 issueCreatePayload 写入），其余行是被覆盖的原消息 `external_event:<id>`。
 */
import { bt } from "../../i18n/text.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxChatMessagesByIds } from "../../db/repositories/inbox/inboxEvents.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { profileSummaryLine } from "../../pi/projectProfile/profileFields.ts";
import { cleanString } from "../../util/values.ts";
import type { InboxItem } from "./commandCenterInbox.ts";

const QUOTE_LIMIT = 400;
const PLAN_LIMIT = 600;

type IssueRow = { id: number; project_id: string; title: string; description: string; source_turn_id: string; source_excerpt: string; created_at: string };

export function readEngineeringItems(db: RunnerDatabase): InboxItem[] {
  const rows = db.sqlite.query<IssueRow, []>(
    `select id, project_id, title, description, source_turn_id, source_excerpt, created_at from issues
      where status='triage' and source_turn_id like 'inbox_chat:%' order by created_at desc, id desc`
  ).all();
  return rows.map((row) => engineeringItem(db, row));
}

function engineeringItem(db: RunnerDatabase, row: IssueRow): InboxItem {
  const chatId = Number(/^inbox_chat:(\d+)$/.exec(row.source_turn_id)?.[1] ?? 0);
  const chat = chatId > 0 ? getInboxChat(db, chatId) : null;
  const refs = row.source_excerpt.split("\n").map((line) => line.trim());
  const proposalId = refs.find((line) => line.startsWith("proposal:"))?.slice("proposal:".length) ?? "";
  const eventIds = refs.map((line) => Number(/^external_event:(\d+)$/.exec(line)?.[1] ?? 0)).filter((id) => id > 0);
  const messages = chat ? getInboxChatMessagesByIds(db, chat.id, eventIds).filter((message) => !message.is_self) : [];
  const sender = messages.at(-1);
  const person = sender && chat ? findInboxPerson(db, chat.source, sender.sender_key) : null;
  const proposal = proposalId ? getActionProposal(db, proposalId) : null;
  const action = proposal?.actions[0];
  const project = getProject(db, row.project_id);
  const quote = messages.map((message) => cleanString(message.content)).filter(Boolean).join("\n");
  return {
    key: `inbox:engineering:${row.id}`,
    source: "inbox",
    actionable: true,
    occurred_at: row.created_at,
    work_id: `xw:work:issues:${row.id}`,
    attention_id: null,
    project_id: row.project_id || null,
    inbox: {
      kind: "engineering",
      ...(isManualWork(row) ? { manual_execution_only: true } : {}),
      issue_id: row.id,
      proposal_id: proposalId,
      title: row.title,
      plan: clip(planText(row.description), PLAN_LIMIT),
      project_id: row.project_id,
      project_name: project?.name || row.project_id,
      project_summary: profileSummaryLine(getProjectProfile(db, row.project_id)?.fields),
      project_confidence: Number(action?.payload?.project_confidence ?? 0) || 0,
      reason: cleanString(action?.rationale),
      sender: person?.display_name || cleanString(sender?.actor) || "",
      sent_at: sender?.occurred_at || "",
      chat: chat ? { id: chat.id, label: chat.label || chat.chat_key, source: chat.source } : null,
      quote: clip(quote, QUOTE_LIMIT)
    }
  };
}

/** issue 正文里"## 来源"之前是最终目的、做法和限制；给执行者的那句说明不用给用户看。 */
function planText(description: string): string {
  return cleanString(description.split(/\n## (?:来源|Source)/)[0]!
    .replace(bt("b.pi.inbox.issueGoal.note"), "").replace(`${bt("b.pi.inbox.issueGoal.work")}\n`, "")
    .replace(/^## (最终目的|限制)\n/gm, "$1：").replace(/^## (Goal|Limits)\n/gm, "$1: "));
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
