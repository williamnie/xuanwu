import type { RunnerDatabase } from "../../db/database.ts";
import { COLUMNS, EVENT_COLUMNS, mapPiAction, mapPiActionEvent } from "../../db/repositories/pi/actionsModel.ts";
import { HttpError } from "../errors.ts";

/** HTTP-only bounds; internal ledger readers retain their full-history behavior. */
export function piActionPage(db: RunnerDatabase, request: Request, events: boolean) {
  const params = new URL(request.url).searchParams;
  const raw = params.get("limit") ?? "200", limit = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit < 1) throw new HttpError(400, "limit must be a positive integer");
  const table = events ? "pi_action_events" : "pi_actions", where: string[] = [], args: Array<string | number> = [];
  const fields = events ? ["action_id", "conversation_id", "delegation_id", "event_type", "issue_id", "project_id"]
    : ["conversation_id", "issue_id", "project_id", "status"];
  for (const field of fields) {
    const value = params.get(field)?.trim();
    if (!value) continue;
    if (field === "issue_id") {
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id < 1) continue; // Retain existing filter handling.
      args.push(id);
    } else args.push(value);
    where.push(`${field}=?`);
  }
  const before = params.get("before_id")?.trim();
  if (before) {
    if (events) {
      const id = Number(before);
      if (!/^\d+$/.test(before) || !Number.isSafeInteger(id) || id < 1) throw new HttpError(400, "before_id must be a positive integer");
      where.push("id<?"); args.push(id);
    } else {
      where.push("(created_at,id)<(select created_at,id from pi_actions where id=?)"); args.push(before);
    }
  }
  args.push(Math.min(1000, limit));
  // Select the latest bounded page, then retain the existing ascending JSON order.
  const condition = where.length ? `where ${where.join(" and ")}` : "";
  const rows = db.sqlite.query<Record<string, unknown>, Array<string | number>>(events
    ? `select ${EVENT_COLUMNS} from ${table} ${condition} order by id desc limit ?`
    : `select ${COLUMNS} from ${table} where id in (
        select id from ${table} ${condition} order by created_at desc,id desc limit ?
      ) order by created_at desc,id desc`).all(...args).reverse();
  return events ? rows.map(mapPiActionEvent) : rows.map(mapPiAction);
}
