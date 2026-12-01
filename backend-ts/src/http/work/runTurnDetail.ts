import { hostname } from "node:os";
import { completedRunTurns } from "../../domain/work/runTurnSummaries.ts";
import type { RunDetail } from "../../db/repositories/runs.ts";
import { getRemoteNode } from "../../db/repositories/nodes.ts";
import { readNativeTurnDetail, unavailableTurn, TURN_DETAIL_VERSION, type NativeTurnDetail } from "../../providers/codex/nativeTurnDetail.ts";
import type { ReadApiContext } from "../readApiContext.ts";
import { HttpError } from "../errors.ts";
import { bt } from "../../i18n/text.ts";

const reasons = () => ({ unsupported: bt("b.http.work.runTurnDetail.1"), session_unavailable: bt("b.http.work.runTurnDetail.2"),
  turn_not_found: bt("b.http.work.runTurnDetail.3"), read_failed: bt("b.http.work.runTurnDetail.4"),
  node_offline: bt("b.http.work.runTurnDetail.5"), node_upgrade_required: bt("b.http.work.runTurnDetail.6") });
export async function runTurnDetail(context: ReadApiContext, run: RunDetail, turnId: string, sessionId?: string) {
  const matches = completedRunTurns(context.database, run).filter(turn => turn.turn_id === turnId && (!sessionId || turn.session_id === sessionId));
  if (!matches.length) throw new HttpError(404, bt("b.http.work.runTurnDetail.7"));
  if (matches.length !== 1) throw new HttpError(409, bt("b.http.work.runTurnDetail.8"));
  const turn = matches[0]!;
  const machine = turn.node_id ? getRemoteNode(context.database, turn.node_id)?.name || turn.node_id : hostname();
  let result: NativeTurnDetail;
  if (!turn.node_id) result = await readNativeTurnDetail((context.providersRegistry?.readyProviders() ?? context.providers)?.codex, turn.session_id, turn.turn_id);
  else if (!context.nodeHub?.isOnline(turn.node_id)) result = unavailableTurn("node_offline");
  else {
    try {
      const value = await context.nodeHub.request(turn.node_id, "sessions.turnDetail", { version: TURN_DETAIL_VERSION, session_id: turn.session_id, turn_id: turn.turn_id }, 30_000) as NativeTurnDetail & { version?: number };
      if (value?.version !== TURN_DETAIL_VERSION) result = unavailableTurn("node_upgrade_required");
      else if (value.available === true && Array.isArray(value.items)) result = { available: true, items: value.items };
      else if (value.available === false && value.reason in reasons()) result = unavailableTurn(value.reason);
      else result = unavailableTurn("read_failed");
    } catch (error) {
      result = unavailableTurn(error instanceof Error && /unknown method|unsupported.*version/i.test(error.message) ? "node_upgrade_required" : "read_failed");
    }
  }
  return { ...result, machine, session_id: turn.session_id, turn_id: turn.turn_id,
    ...(!result.available ? { message: bt("b.http.work.runTurnDetail.9", { machine, value: reasons()[result.reason] }) } : {}) };
}
