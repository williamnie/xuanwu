import type { RunnerDatabase } from "../../db/database.ts";
import { listStoredHandoffs } from "../../db/repositories/handoffs.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import type { TriageContextMessage } from "./triageContext.ts";

type CleanText = (text: string) => string;
const HOUR = 3_600_000;
const cleanLine = (value: string) => redactSensitiveText(value).replace(/\s+/g, " ").trim();

export function relatedProjectIssues(
  db: RunnerDatabase, projectId: string, now: Date, neutralize: CleanText, chatId = 0
): string[] {
  const since = new Date(now.getTime() - 24 * HOUR).toISOString();
  const seen = new Set<number>();
  const issues: Array<{ id: number; title: string; status: string }> = [];
  if (chatId > 0) {
    // 本会话近 24h 通过分拣/matter 关联出的活跃工单（不依赖会话是否绑定 project_id），方便后续补充归到同一工单。
    const chatIssues = db.sqlite.query<{ id: number; title: string; status: string }, [number, string, string]>(`
      select distinct i.id, i.title, i.status
      from inbox_decisions d
      join matter_links lp on lp.entity_type = 'pi_action_proposal' and lp.entity_id = d.proposal_id
      join matter_links li on li.matter_id = lp.matter_id and li.entity_type = 'issue'
      join issues i on cast(i.id as text) = li.entity_id
      where d.inbox_chat_id = ? and d.proposal_id <> ''
        and i.status in ('triage', 'todo', 'in_progress')
        and i.updated_at between ? and ?
      order by i.updated_at desc, i.id desc limit 5
    `).all(chatId, since, now.toISOString());
    for (const issue of chatIssues) {
      if (seen.has(issue.id)) continue;
      seen.add(issue.id);
      issues.push(issue);
    }
  }
  if (projectId) {
    const projectIssues = db.sqlite.query<{ id: number; title: string; status: string }, [string, string, string]>(`
      select id, title, status from issues
      where project_id = ? and status in ('done', 'in_progress') and updated_at between ? and ?
      order by updated_at desc, id desc limit 5
    `).all(projectId, since, now.toISOString());
    for (const issue of projectIssues) {
      if (seen.has(issue.id)) continue;
      seen.add(issue.id);
      issues.push(issue);
    }
  }
  if (issues.length === 0) return [];
  let remaining = 300;
  return issues.slice(0, 6).flatMap((issue) => {
    const delivery = listStoredHandoffs(db, { work_id: `xw:work:issues:${issue.id}`, limit: 1 }).items[0]?.handoff.delivery;
    const refs = delivery && "branch_ref" in delivery ? [delivery.branch_ref, "commit_ref" in delivery ? delivery.commit_ref : ""].filter(Boolean) : [];
    const line = neutralize(`- #${issue.id} [${issue.status}] ${cleanLine(issue.title).slice(0, 76)} ${refs.join(" ")}`.trim());
    if (remaining < 35) return [];
    const bounded = line.length > remaining ? `${line.slice(0, remaining - 1)}…` : line;
    remaining -= bounded.length;
    return [bounded];
  });
}

export function relatedCrossChatReplies(
  db: RunnerDatabase, chat: InboxChatRecord, segment: TriageContextMessage[], now: Date, neutralize: CleanText
): string[] {
  if (!chat.project_id) return [];
  const pending = segment.filter((item) => item.to_triage && !item.is_self && item.sender_key);
  if (chat.chat_type !== "group" && !pending.some((item) => /[？?]|怎么|是否|能否|有没有|吗[。\s]*$/.test(item.text))) return [];
  const senders = [...new Set(pending.map((item) => item.sender_key))];
  if (!senders.length) return [];
  const since = new Date(now.getTime() - 2 * HOUR).toISOString();
  const placeholders = senders.map(() => "?").join(",");
  const rows = db.sqlite.query<{ id: number; label: string; actor: string; content: string; previous_actor: string; previous_content: string }, Array<string | number>>(`
    select answer.id, c.label, answer.actor, answer.content, question.actor previous_actor, question.content previous_content
    from external_events answer join inbox_chats c on c.id = answer.inbox_chat_id
    join external_events question on question.id = (
      select prev.id from external_events prev where prev.inbox_chat_id = answer.inbox_chat_id
        and prev.event_type = 'message' and prev.id < answer.id order by prev.id desc limit 1
    )
    where answer.source = ? and c.project_id = ? and c.chat_type = 'group' and c.id <> ?
      and answer.event_type = 'message' and answer.is_self = 0 and question.is_self = 0
      and answer.sender_key <> '' and answer.sender_key <> question.sender_key
      and question.sender_key in (${placeholders})
      and answer.occurred_at between ? and ? and question.occurred_at >= ?
      and julianday(answer.occurred_at) >= julianday(question.occurred_at)
      and julianday(answer.occurred_at) <= julianday(question.occurred_at, '+10 minutes')
    order by answer.occurred_at desc, answer.id desc limit 3
  `).all(chat.source, chat.project_id, chat.id, ...senders, since, now.toISOString(), since);
  return rows.map((row) => neutralize(`- external_event:${row.id} ${cleanLine(row.label).slice(0, 24)}：${cleanLine(row.previous_actor).slice(0, 20)}问「${cleanLine(row.previous_content).slice(0, 65)}」，${cleanLine(row.actor).slice(0, 20)}答「${cleanLine(row.content).slice(0, 90)}」`));
}
