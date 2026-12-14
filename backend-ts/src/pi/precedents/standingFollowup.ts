/**
 * 强设定自动开工前，先看同一会话里是不是已经有一件「同样的事」还没办完。
 *
 * 2026-12-14 孟浩：「修复重推了」和「还有主页…这两个麻烦上 dev」隔 34 秒，分拣成两次，
 * 自动开出两个并行的「部署到 Dev」（#1282、#1283），在同一个 app-dev 上撞了。
 * 同一个人对同一件事的补充，应该并进前一个任务；前一个已经在跑，就排在它后面接着做。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { updateIssue } from "../../db/repositories/issueUpdate.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { PRECEDENT_ASK_INTENT, precedentAskQuote, type PrecedentAsk } from "./precedentAskItem.ts";

export const STANDING_FOLLOWUP_EVENT = "issue.inbox_followup.v1";
/** 超过这个时间的旧任务不算「同一批」，照常另开。 */
const SAME_BATCH_MS = 6 * 60 * 60 * 1000;

export type OpenSameAction = { issue_id: number; started: boolean };

/** 同一会话、同一动作、同一项目，由确认卡或强设定开出、还没办完的最近一个任务。 */
export function openSameActionIssue(db: RunnerDatabase, askId: number, ask: PrecedentAsk, now: Date): OpenSameAction | null {
  const since = new Date(now.getTime() - SAME_BATCH_MS).toISOString();
  const row = db.sqlite.query<{ issue_id: number; status: string; attempt_count: number }, [string, number, number, string, string, string]>(`
    select i.id as issue_id, i.status, i.attempt_count
    from attention_inbox_items a
    join issues i on i.id = cast(json_extract(a.schema_item_json, '$.resolution.issue_id') as integer)
    where a.primary_intent = ? and a.id <> ? and a.status = 'actioned' and json_valid(a.schema_item_json)
      and cast(json_extract(a.schema_item_json, '$.inbox_chat_id') as integer) = ?
      and json_extract(a.schema_item_json, '$.action') = ?
      and i.project_id = ?
      and i.status in ('triage', 'todo', 'in_progress')
      and a.updated_at >= ?
    order by i.id desc limit 1
  `).get(PRECEDENT_ASK_INTENT, askId, ask.inbox_chat_id, ask.action, ask.project_id, since);
  if (!row) return null;
  return { issue_id: row.issue_id, started: row.status === "in_progress" || row.attempt_count > 0 };
}

/** 前一个任务还没开跑：把这次的原话和玄武的理解补进它的描述，不另开任务。 */
export function mergeIntoOpenIssue(db: RunnerDatabase, issueId: number, ask: PrecedentAsk): void {
  const quote = precedentAskQuote(db, ask).replace(/\n+/g, "\n> ");
  const understood = understoodText(ask);
  const lines = [`> ${quote}`, ...(understood ? ["", understood] : [])].join("\n");
  const issue = db.sqlite.query<{ description: string }, [number]>("select description from issues where id = ?").get(issueId);
  if (!issue) throw new Error(`issue ${issueId} not found`);
  updateIssue(db, issueId, {
    description: `${issue.description.trimEnd()}\n\n## ${bt("b.pi.inbox.triageIssueFollowup.heading")}\n\n${lines}`
  });
  recordIssueEvent(db, issueId, STANDING_FOLLOWUP_EVENT, { event_ids: ask.event_ids, body: lines, source: "standing", during_execution: false });
}

/** 写进新任务描述：分拣模型读了上下文后的理解，常常比单条原话完整（例如「这两个」指哪两个分支）。 */
export function understoodText(ask: Pick<PrecedentAsk, "decision">): string {
  if (ask.decision.conclusion !== "triage_issue") return "";
  const body = redactSensitiveText(ask.decision.issue?.body ?? "").trim();
  return body ? bt("b.pi.precedents.standing.understood", { body }) : "";
}
