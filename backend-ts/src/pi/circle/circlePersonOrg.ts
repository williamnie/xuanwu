/**
 * 圈子 · 人的详情（docs/design/personal-agent-experience.md 10.5）：组织关系、最近在聊、这周联系了多少、
 * 和他的单聊里还开着几件事，以及页面左栏的分组。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { openChatItems } from "../inbox/replyClose.ts";
import { readDirectory, relationTo, RELATION_LABELS, SELF_KEY, type Relation } from "./personDirectory.ts";
import { readPersonTopics, type PersonTopic } from "./personTopics.ts";

export type PersonGroup = "frequent" | "team" | "other_department" | "other";
export type PersonOrg = {
  title: string;
  departments: string[];
  relation: Relation;
  relation_label: string;
  week_messages: number;
  direct_chat_id: number;
  open_items: number;
  topics: PersonTopic[];
  topics_at: string;
  group: PersonGroup;
};

/** 这周发了 3 条以上算"常找你"。 */
const FREQUENT_WEEK_MESSAGES = 3;

export function personOrg(db: RunnerDatabase, source: string, key: string, now = new Date()): PersonOrg {
  const self = readDirectory(db, source, SELF_KEY);
  const entry = readDirectory(db, source, key);
  const relation = relationTo(self, entry);
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const week = db.sqlite.query<{ n: number }, [string, string, string]>(
    "select count(*) as n from external_events where source=? and sender_key=? and is_self=0 and occurred_at>?"
  ).get(source, key, since)?.n ?? 0;
  const direct = db.sqlite.query<{ id: number }, [string, string]>(`
    select c.id from inbox_chats c join external_events e on e.inbox_chat_id=c.id
    where c.chat_type='direct' and e.source=? and e.sender_key=? order by e.occurred_at desc limit 1`).get(source, key)?.id ?? 0;
  const { topics, generated_at } = readPersonTopics(db, source, key);
  return {
    title: entry?.title ?? "",
    departments: (entry?.departments ?? []).map((item) => item.name).filter(Boolean),
    relation,
    relation_label: relation ? RELATION_LABELS()[relation] : "",
    week_messages: Number(week),
    direct_chat_id: direct,
    open_items: direct ? openChatItems(db, direct).length : 0,
    topics,
    topics_at: generated_at,
    group: Number(week) >= FREQUENT_WEEK_MESSAGES ? "frequent"
      : relation === "same_department" || relation === "reports_to_you" || relation === "your_manager" ? "team"
        : relation === "other_department" ? "other_department" : "other"
  };
}
