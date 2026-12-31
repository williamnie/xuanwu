import { type Attached, filesOf } from "../attachments.ts";
import { atHour, dayKey } from "../clock.ts";
import type { Core, How } from "../core.ts";
import type { Store } from "../db.ts";
import type { ToolSummary } from "../toolLog.ts";
import { toolDetail, toolsByTurn } from "./toolHistory.ts";
import { toolText } from "../toolPrivacy.ts";
export type { ToolDetail, ToolSummary } from "../toolLog.ts";

export interface Line {
  id: number; at: number; how: How; from: string; text: string; did: string[];
  files: Array<Pick<Attached, "id" | "kind" | "name" | "size">>;
  attention?: boolean;
  tools?: ToolSummary[];
}
export interface TalkDay { day: string; count: number }
export interface Hit { id: number; at: number; day: string; text: string }

function lines(store: Store, start: number, end: number, limit = -1): Line[] {
  // 动作和说明可能先后写进库，按同一回合认，不靠说明里有没有写卡号。
  const turns = new Set(store.all("select json_extract(cause, '$.turn') as turn from grants where state in ('card','counting','unclear','failed')").map(row => row.turn));
  const questions = new Set(store.all("select id from todos where state='open' and next_kind='ask_owner'").map(row => row.id));
  const rows = store.all(`select id, at, how, channel, text, turn, did, files from conversation
    where held=0 and at>=? and at<? order by at desc, id desc limit ?`, start, end, limit).reverse();
  const calls = toolsByTurn(store, rows);
  return rows.map(row => {
    const did: string[] = JSON.parse(row.did);
    const tools = row.how === "reply" || row.how === "proactive" ? calls.get(row.turn) : undefined;
    const attention = (row.turn != null && turns.has(row.turn))
      || did.some(item => questions.has(Number(/^(?:(?:记下|更新)待办|(?:Saved|Updated) to-do) T(\d+) /.exec(item)?.[1])));
    return {
      id: row.id, at: row.at, how: row.how, from: row.channel, text: row.text, attention: attention || undefined,
      did: tools ? [] : did.map(text => toolText("", text)), tools: tools?.length ? tools : undefined,
      files: filesOf(row).map(({ id, kind, name, size }) => ({ id, kind, name, size })),
    };
  });
}

/** pressed 是正摆在按钮上面的几句，点完了才回到对话里。 */
export function todayTalk(store: Store, now: number, pressed = new Set<string>()) {
  const start = atHour(now, 0), end = atHour(now, 0, 1);
  const all = lines(store, start, end, 60);
  const talkCount = all.length < 60 ? all.length : store.get<{ n: number }>("select count(*) n from conversation where held=0 and at>=? and at<?", start, end)!.n;
  const talk = all.filter(line => line.how !== "proactive" || !pressed.has(line.text));
  // 正摆在操作卡上的话也属于对话。只取角标需要的编号，跨天保留，100 条即可显示 99+。
  const chatMarks = incomingMarks(store, end, 100);
  return { today: dayKey(now), chatMarks, talkCount: talkCount - (all.length - talk.length), talk };
}

function incomingMarks(store: Store, end: number, limit: number) {
  return store.all<{ at: number; id: number }>(`select at,id from conversation
    where held=0 and at<? and how in ('reply','proactive','reminder') order by at desc,id desc limit ?`, end, limit)
    .map(({ at, id }): [number, number] => [at, id]);
}

function midnight(day: string) {
  const at = Date.parse(day + "T00:00:00");
  return dayKey(at) === day ? at : NaN;
}

/** 历史只在网页主动要时读。日期按玄武本地时间分，没到汇报时间的连条数也不透露。 */
export function historyOf({ store, clock, t, profileId }: Core, params: URLSearchParams): Response {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const day = params.get("day"), before = params.get("before"), query = params.get("q")?.trim();
  const tomorrow = atHour(clock.now(), 0, 1);
  if (params.has("line") || params.has("call")) {
    const id = (key: string) => {
      const value = params.get(key) ?? "";
      return params.getAll(key).length === 1 && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0;
    };
    const line = id("line"), call = id("call");
    if (!line || !call) return json({ error: "invalid_id" }, 400);
    const detail = toolDetail(store, line, call, tomorrow);
    return detail ? json(detail) : json({ error: "not_found" }, 404);
  }
  if (params.get("latest") === "1") return json({ instanceId: profileId, chatMarks: incomingMarks(store, tomorrow, 1) });
  if (day !== null) {
    const start = midnight(day);
    if (!(start < tomorrow)) return json({ error: t("日期不对") }, 400);
    return json({ talk: lines(store, start, atHour(start, 0, 1)) });
  }
  if (params.has("q")) {
    if (!query) return json({ error: t("先写要找的话") }, 400);
    const edge = before ? store.get("select at, id from conversation where held=0 and id=?", before) : { at: tomorrow, id: 0 };
    if (!edge || (before && edge.at >= tomorrow)) return json({ error: t("找不到这句话") }, 400);
    const rows = store.all(`select id, at, text from conversation where held=0 and (at,id)<(?,?)
      and instr(lower(text),lower(?))>0 order by at desc, id desc limit 31`, edge.at, edge.id, query);
    const hits = rows.slice(0, 30).map(({ id, at, text }): Hit => {
      const start = Math.max(0, text.toLowerCase().indexOf(query.toLowerCase()) - 24);
      return { id, at, day: dayKey(at), text: (start ? "…" : "") + text.slice(start, start + 100) };
    });
    return json({ hits, more: rows.length > hits.length });
  }
  const end = before ? midnight(before) : atHour(clock.now(), 0);
  if (!(end < tomorrow)) return json({ error: t("日期不对") }, 400);
  const rows = store.all<TalkDay>(`select date(at/1000,'unixepoch','localtime') day, count(*) count from conversation
    where held=0 and at<? group by day order by day desc limit 15`, end);
  return json({ days: rows.slice(0, 14), more: rows.length > 14 });
}
