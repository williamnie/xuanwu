import type { RunnerDatabase } from "../../db/database.ts";
import { redactSensitiveText } from "../../util/redact.ts";

const HEADING = "## 原文";
const INTRO = `${HEADING}\n以下是这件事相关的原消息，未经改写。`;
const TRUNCATED = "（已截断，全文见玄武「消息」页）";
const TOTAL_LIMIT = 8000;
type SourceMessage = { actor: string; occurred_at: string; content: string };

/** 只列证据引用的消息；保留原始时区下的分钟，不改写正文。 */
export function issueSourceTextSection(db: RunnerDatabase, evidenceRefs: string[]): string {
  const ids = [...new Set(evidenceRefs
    .map(ref => /^external_event:(\d+)$/.exec(ref.trim())?.[1])
    .filter(Boolean).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return "";
  const rows = db.sqlite.query<SourceMessage, number[]>(
    `select actor, occurred_at, content from external_events
     where id in (${ids.map(() => "?").join(",")}) order by occurred_at asc, id asc`
  ).all(...ids).filter(row => row.content.trim() !== "");
  if (!rows.length) return "";
  let section = INTRO;
  for (const [index, row] of rows.entries()) {
    const chars = Array.from(redactSensitiveText(row.content));
    const content = chars.slice(0, 2000).join("") + (chars.length > 2000 ? TRUNCATED : "");
    const block = `\n\n**${row.actor}** · ${row.occurred_at.slice(0, 16).replace("T", " ")}\n`
      + content.split(/\r?\n/).map(line => `> ${line}`).join("\n");
    const remaining = rows.length - index - 1;
    const reserve = remaining ? omitted(remaining).length : 0;
    if (section.length + block.length + reserve > TOTAL_LIMIT) {
      return section + omitted(rows.length - index);
    }
    section += block;
  }
  return section;
}

function omitted(count: number): string {
  return `\n\n（另有 ${count} 条没列出）`;
}

/** 提案重试或已有原文时保持原描述。附件仍由原有逻辑追加。 */
export function withIssueSourceText<T extends Record<string, unknown>>(db: RunnerDatabase, payload: T, evidenceRefs: string[]): T {
  const description = String(payload.description ?? "");
  if (/^## 原文\s*$/m.test(description)) return payload;
  const section = issueSourceTextSection(db, evidenceRefs);
  return section ? { ...payload, description: `${description}\n\n${section}` } : payload;
}
