/**
 * ADR-XW-0104：等主人批准的动作有了结果，要回到发起它的那段会话。
 *
 * 工具提交待批动作后立即返回，回合随之结束，不在原地等。之后动作完成、失败、被拒、要求修改或过期，都由这里从动作记录里
 * 取出来，每条只送回一次。按数据库状态推导，不依赖进程内的事件：重启、超时清理、批量清理都不会漏。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction, type PiAction } from "../../db/repositories/pi/actions.ts";

const RETURN_WINDOW_MS = 3 * 86_400_000;
const RESULT_MAX_CHARS = 12_000;
/** 执行中断（比如执行到一半服务重启）的动作不会再有人写结果。命令最长跑 30 分钟，过了一小时还停在执行中就当作中断。 */
const INTERRUPTED_AFTER_MS = 3_600_000;
const interruptedBefore = (now: Date) => new Date(now.getTime() - INTERRUPTED_AFTER_MS).toISOString();

export type ActionOutcome = "completed" | "failed" | "declined_by_owner" | "expired_without_answer" | "no_longer_applicable" | "owner_requested_changes" | "interrupted";

/** 有结果但还没送回会话的动作，按得到结果的先后。 */
export function unreturnedActions(db: RunnerDatabase, options: { conversationId?: string; now?: Date } = {}): PiAction[] {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - RETURN_WINDOW_MS).toISOString();
  return db.sqlite.query<{ id: string }, [string, string, string, string]>(`
    select a.id from pi_actions a left join pi_action_returns r on r.action_id = a.id
    where r.action_id is null and a.updated_at >= ? and a.conversation_id <> '' and (? = '' or a.conversation_id = ?)
      and a.gate_decision in ('ask', 'snooze')
      and (a.status in ('completed', 'failed', 'rejected', 'changes_requested') or a.status in ('approved', 'executing') and a.updated_at < ?)
    order by a.updated_at, a.id
  `).all(since, options.conversationId ?? "", options.conversationId ?? "", interruptedBefore(now))
    .map((row) => getPiAction(db, row.id)).filter((action): action is PiAction => action !== null);
}

/** 认领一条结果；已经被别处送回时返回 false。 */
export function claimActionReturn(db: RunnerDatabase, action: Pick<PiAction, "id" | "conversation_id">, now = new Date()): boolean {
  return db.sqlite.run("insert or ignore into pi_action_returns (action_id, conversation_id, returned_at) values (?, ?, ?)",
    [action.id, action.conversation_id, now.toISOString()]).changes > 0;
}

/** 这段会话里还在等主人、或正在执行的动作。 */
export function openActions(db: RunnerDatabase, conversationId: string, since = ""): string[] {
  return db.sqlite.query<{ id: string }, [string, string, string]>(`
    select id from pi_actions where conversation_id = ? and created_at >= ? and gate_decision in ('ask', 'snooze')
      and (status in ('pending', 'snoozed') or status in ('approved', 'executing') and updated_at >= ?)
    order by created_at, id
  `).all(conversationId, since, interruptedBefore(new Date())).map((row) => row.id);
}

export function actionOutcome(action: Pick<PiAction, "status" | "decided_by">): ActionOutcome {
  if (action.status === "completed" || action.status === "failed") return action.status;
  if (action.status === "changes_requested") return "owner_requested_changes";
  if (action.status === "approved" || action.status === "executing") return "interrupted";
  if (action.decided_by === "system:approval_ttl") return "expired_without_answer";
  return action.decided_by.startsWith("system:") ? "no_longer_applicable" : "declined_by_owner";
}

/** 给模型看的结果：当初要做什么、结果如何、输出。输出是数据，调用方要按不可信内容包装。 */
export function actionReturnFacts(action: PiAction): Record<string, unknown> {
  const outcome = actionOutcome(action);
  const result = action.result_json;
  return {
    action_id: action.id, action_type: action.action_type, asked_for: action.rationale.slice(0, 600), outcome,
    ...(action.requested_changes ? { requested_changes: action.requested_changes } : {}),
    ...(outcome === "completed" || outcome === "failed"
      ? { result: result.length > RESULT_MAX_CHARS ? `${result.slice(0, RESULT_MAX_CHARS)}…(truncated)` : result } : {})
  };
}
