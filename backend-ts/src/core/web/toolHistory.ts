import type { Row, Store } from "../db.ts";
import type { ToolDetail, ToolStatus, ToolSummary } from "../toolLog.ts";
import { toolArgs, toolText } from "../toolPrivacy.ts";

const select = `select j.id,j.at,j.turn,j.status name,r.status,r.duration_ms,r.job,g.state,g.id grant_id`;
const from = `from journal j left join tool_results r on r.call_id=j.id left join grants g on g.id=r.action_id
  where j.kind='call'`;
// 还没到汇报时间的消息不能借同回合另一句可见的回话提前泄露。
const visible = `not exists (select 1 from conversation c where c.turn=j.turn and c.held<>0)`;

function status(row: Row): ToolStatus {
  if (!row.status) return "unknown";
  if (row.status === "skipped" || row.status === "cancelled") return row.status;
  switch (row.state) {
    case "card": case "counting": case "waiting": case "agreed": return "pending";
    case "started": return "running";
    case "done": case "on": return "success";
    case "failed": return "failed";
    case "unclear": return "unknown";
    case "void": case "late": return "cancelled";
    default: return row.status;
  }
}

function summary(row: Row): ToolSummary {
  return { id: row.id, name: row.name || "tool", at: row.at, status: status(row),
    ...(row.duration_ms != null ? { durationMs: row.duration_ms } : {}),
    ...(!row.status ? { legacy: true } : {}), ...(row.job ? { job: row.job } : {}) };
}

/** 页面快照只取轻量字段，一次读齐当前页，不依赖 did 列表。 */
export function toolsByTurn(store: Store, lines: Row[]) {
  const turns = [...new Set(lines.filter(line => (line.how === "reply" || line.how === "proactive") && line.turn != null).map(line => line.turn))];
  const map = new Map<number, ToolSummary[]>();
  if (!turns.length) return map;
  for (const row of store.all(`${select}, ${visible} visible ${from} and j.turn in (select value from json_each(?)) order by j.id`, JSON.stringify(turns))) {
    let list = map.get(row.turn);
    if (!list) map.set(row.turn, list = []);
    if (row.visible) list.push(summary(row));
  }
  return map;
}

/** 主人点开的某句话必须真实可见，并且这一条调用确实属于同一回合。 */
export function toolDetail(store: Store, line: number, call: number, end: number): ToolDetail | undefined {
  const row = store.get(`${select},j.text args,r.result,r.images ${from} and j.id=? and ${visible}
    and exists (select 1 from conversation c where c.id=? and c.turn=j.turn and c.held=0 and c.at<? and c.how in ('reply','proactive'))`, call, line, end);
  if (!row) return;
  let args: unknown;
  try { args = toolArgs(row.name, JSON.parse(row.args)); }
  catch { args = "[redacted]"; }
  const detail: ToolDetail = { ...summary(row), args };
  if (row.result != null) detail.result = toolText(row.name, row.result);
  if (row.images) detail.images = row.images;
  if (row.grant_id) {
    const receipt = store.get(`select text from journal where action=? and kind in ('receipt','unclear')
      order by (status='done') desc, id desc limit 1`, row.grant_id);
    if (receipt) {
      const text = toolText(row.name, receipt.text);
      if (text !== detail.result) detail.receipt = text;
    }
  }
  return detail;
}
