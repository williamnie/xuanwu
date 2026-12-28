import { Refused } from "../../turn.ts";
import type { Book, Issue } from "./book.ts";
import { issueNumber } from "./number.ts";

/** 每栏单独往前翻。同一批的时间可能一样，再按编号断开。 */
export function archived(book: Book, status: "done" | "cancelled", bindings: (project: number) => number[] | undefined, params = new URLSearchParams()): { rows: Issue[]; more: boolean } {
  const q = params.get("q")?.trim() ?? "", conditions = ["status=?"], values: Array<string | number> = [status];
  const project = params.get("project");
  if (project === "other") conditions.push("bind is null");
  else if (project) {
    if (!/^[1-9]\d*$/.test(project) || !Number.isSafeInteger(Number(project))) throw new Refused("项目编号不对");
    const ids = bindings(Number(project)) ?? [Number(project)];
    conditions.push("bind in (select value from json_each(?))");
    values.push(JSON.stringify(ids));
  }
  if (params.has("at") || params.has("id")) {
    const at = Number(params.get("at")), id = Number(params.get("id"));
    if (!params.has("at") || !Number.isSafeInteger(at) || !Number.isSafeInteger(id) || id <= 0) throw new Refused("翻页位置不对");
    conditions.push("(updated_at,id) < (?,?)");
    values.push(at, id);
  }
  if (q) {
    const id = issueNumber(q);
    conditions.push(id === undefined ? "instr(lower(title),lower(?))>0" : "id=?");
    values.push(id ?? q);
  }
  const rows = book.where(`${conditions.join(" and ")} order by updated_at desc, id desc limit 21`, ...values);
  return { rows: rows.slice(0, 20), more: rows.length > 20 };
}
