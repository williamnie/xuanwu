/**
 * Antigravity（agy）会话的补采：玄武重启会断掉正在跑的 agy，用户常在自己的终端里接着做完。
 * 会话历史读得到，但没有原生轮次状态，所以只认一种情况：玄武最后一次收到输出之后，会话又往前走了，
 * 停下来了，并且最后一轮以文字回复收尾。补成和正常跑完一样的事件，是否合格仍由验收判断。
 */
import type { RunnerDatabase } from "../db/database.ts";
import type { IssueRun } from "../db/repositories/issues.ts";
import { agyCompletedEvent, agySession, agyToolCompletedEvent } from "../providers/antigravity/events.ts";
import type { ExecutorProvider, ProviderEvent } from "../providers/types.ts";
import { cleanString, objectValue } from "../util/values.ts";

export type AgyTurnObservation =
  | { status: "unsupported" | "active" | "interrupted" }
  | { status: "completed"; turnId: string; turns: number; events: ProviderEvent[] };

type Turn = { id: string; items: Array<Record<string, unknown>> };

/** 会话时间比最后一条执行日志晚这么多，才算玄武断开之后有人接着做。 */
const TOUCHED_AFTER_MS = 60_000;
/** 以文字收尾的，停这么久算说完了；没收尾的可能在跑长命令，多等一会儿。 */
const SETTLED_MS = 2 * 60_000;
const UNFINISHED_IDLE_MS = 30 * 60_000;
const READ_TIMEOUT_MS = 60_000;

export async function observeAgySession(
  db: RunnerDatabase, provider: Pick<ExecutorProvider, "readSession">, run: IssueRun, now = new Date()
): Promise<AgyTurnObservation> {
  if (!provider.readSession) return { status: "unsupported" };
  try {
    const summary = await withTimeout(provider.readSession(run.provider_session_id, { includeTurns: false }));
    if (summary.isRunning === true) return { status: "active" };
    const updatedAt = Number(summary.updatedAt) * 1000;
    if (!Number.isFinite(updatedAt) || updatedAt <= lastHeardAt(db, run) + TOUCHED_AFTER_MS) return { status: "interrupted" };
    const idle = now.getTime() - updatedAt;
    if (idle < SETTLED_MS) return { status: "active" };
    const detail = await withTimeout(provider.readSession(run.provider_session_id));
    const turns = (Array.isArray(detail.turns) ? detail.turns : []) as Turn[];
    const last = turns.at(-1);
    if (!last || !finished(last)) return { status: idle < UNFINISHED_IDLE_MS ? "active" : "interrupted" };
    const missed = turns.slice(firstMissedTurn(db, run, turns));
    const turnId = run.provider_turn_id || last.id;
    const session = agySession(run.provider_session_id, turnId);
    const events = missed.flatMap((turn) => turn.items.flatMap((item): ProviderEvent[] => {
      if (item.type === "agentMessage") {
        // 整条消息才会进执行日志；增量只给实时界面看，不落库。
        return cleanString(item.text) ? [{ ...agyToolCompletedEvent(item, session), type: "provider.message", text: cleanString(item.text) }] : [];
      }
      return item.type === "commandExecution" || item.type === "fileChange" ? [agyToolCompletedEvent(item, session)] : [];
    }));
    return { status: "completed", turnId, turns: missed.length, events: [...events, agyCompletedEvent(session, undefined, "end_turn")] };
  } catch {
    // 读不到就沿用原来的恢复判断。
    return { status: "unsupported" };
  }
}

function finished(turn: Turn): boolean {
  const item = turn.items.at(-1);
  return item?.type === "agentMessage" && cleanString(item.text) !== "";
}

/** 玄武已经记过日志的那一轮之后开始算；一条都对不上时从第二轮开始（第一轮是玄武派的任务）。 */
function firstMissedTurn(db: RunnerDatabase, run: IssueRun, turns: Turn[]): number {
  const logged = new Set(db.sqlite.query<{ id: string | null }, [number, string]>(
    `select coalesce(json_extract(payload,'$.payload.item_id'), json_extract(payload,'$.payload.id')) as id from issue_events
     where issue_id=? and type='issue.log' and json_valid(payload) and julianday(created_at)>=julianday(?)`
  ).all(run.issue_id, run.started_at).map((row) => row.id));
  const known = turns.reduce((found, turn, index) => turn.items.some((item) => logged.has(cleanString(item.id))) ? index : found, -1);
  return Math.min(Math.max(known, 0) + 1, turns.length - 1);
}

function lastHeardAt(db: RunnerDatabase, run: IssueRun): number {
  const at = db.sqlite.query<{ at: string | null }, [number, string]>(
    "select max(created_at) as at from issue_events where issue_id=? and type='issue.log' and julianday(created_at)>=julianday(?)"
  ).get(run.issue_id, run.started_at)?.at;
  return Date.parse(at || run.started_at);
}

async function withTimeout(read: Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return objectValue(await Promise.race([
      read, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("agy session read timeout")), READ_TIMEOUT_MS); })
    ]));
  } finally {
    if (timer) clearTimeout(timer);
  }
}
