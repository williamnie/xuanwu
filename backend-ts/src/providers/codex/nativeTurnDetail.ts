import type { ExecutorProvider } from "../types.ts";
export const TURN_DETAIL_VERSION = 1;
export type NativeTurnDetail = { available: true; items: Record<string, unknown>[] } |
  { available: false; reason: "unsupported" | "session_unavailable" | "turn_not_found" | "read_failed" | "node_offline" | "node_upgrade_required"; items: [] };
export const unavailableTurn = (reason: Extract<NativeTurnDetail, { available: false }>["reason"]): NativeTurnDetail => ({ available: false, reason, items: [] });

/** Read only; never resume a thread or persist its process items in Core. */
export async function readNativeTurnDetail(provider: Pick<ExecutorProvider, "listSessionTurns"> | undefined, sessionId: string, turnId: string): Promise<NativeTurnDetail> {
  if (!provider?.listSessionTurns) return unavailableTurn("unsupported");
  const cursors = new Set<string>();
  let cursor: string | undefined;
  try {
    do {
      const page = await provider.listSessionTurns(sessionId, { itemsView: "full", limit: 50, sortDirection: "desc", ...(cursor ? { cursor } : {}) });
      const turn = page.data.find(turn => turn.id === turnId);
      if (turn) return Array.isArray(turn.items) && turn.items.every(item => item && typeof item === "object" && !Array.isArray(item))
        ? { available: true, items: turn.items } : unavailableTurn("read_failed");
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) return unavailableTurn("read_failed");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return unavailableTurn("turn_not_found");
  } catch (error) {
    return unavailableTurn(error instanceof Error && /not found|no such file|ENOENT|missing thread/i.test(error.message) ? "session_unavailable" : "read_failed");
  }
}
