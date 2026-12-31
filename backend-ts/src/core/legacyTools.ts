import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { JsonlSplitter } from "../integrations/sourcePlugins/pluginLines.ts";
import { objectValue } from "../util/values.ts";
import type { Core } from "./core.ts";

interface Result { result: string; status: "success" | "failed" | "unknown"; durationMs?: number; images?: number }
interface Call { id: number; name: string; at: number; args: string; missing: number }
interface Group { at: number; end: number; calls: Call[] }
type Matches = Map<string, Array<[number, Result]>>;
const drift = 2_000;
const maxFile = 128 * 1024 * 1024;

/** 信号来自程序的来信编号，不从消息内容里猜。一个回合有多条调用时，已存的也参与校对顺序。 */
function candidates(core: Core) {
  const { store } = core;
  const groups = new Map<string, Group>();
  if (!store.get("select 1 from journal j left join tool_results r on j.id=r.call_id where j.kind='call' and r.call_id is null limit 1")) return groups;
  const turns = new Map<number, Group>();
  const used = new Set<number>(), repeated = new Set<number>();
  for (const row of store.all(`select j.turn,j.at,j.text,c.last from journal j left join
    (select turn,max(at) last from conversation where held=0 and how in ('reply','proactive') group by turn) c on c.turn=j.turn
    where j.kind='turn' order by j.id desc`)) {
    const cause = /^((?:#[1-9]\d* )+)\S/.exec(row.text);
    if (!cause) continue;
    const ids = cause[1].trim().split(" ").map(ref => Number(ref.slice(1)));
    for (const id of ids) {
      if (used.has(id)) repeated.add(id);
      used.add(id);
    }
    if (!row.last || turns.size >= 500) continue;
    const group = { at: row.at, end: row.last, calls: [] };
    turns.set(row.turn, group);
    groups.set(ids.join(","), group);
  }
  if (!turns.size) return groups;
  const calls = store.sqlite.query<Call & { turn: number }, [string]>(`select j.turn,j.id,j.status name,j.at,j.text args,r.call_id is null missing
    from journal j left join tool_results r on r.call_id=j.id
    where j.kind='call' and j.turn in (select value from json_each(?)) order by j.turn desc,j.id desc`);
  let size = 0;
  for (const call of calls.iterate(JSON.stringify([...turns.keys()]))) {
    size += call.args.length;
    if (size > 16 * 1024 * 1024) {
      // 不拿半个回合补写。
      turns.get(call.turn)!.calls = [];
      break;
    }
    turns.get(call.turn)?.calls.push(call);
  }
  for (const [ids, group] of groups) {
    if (ids.split(",").some(n => repeated.has(Number(n))) || !group.calls.some(c => c.missing)) groups.delete(ids);
    else group.calls.reverse();
  }
  return groups;
}

/** 旧版有些插件把 ok:false 变成普通文字。只认明确的拒绝和有确定返回约定的工具。 */
function outcome(name: string, message: Record<string, unknown>): Result | undefined {
  if (!Array.isArray(message.content) || typeof message.isError !== "boolean") return;
  let images = 0;
  const texts: string[] = [];
  for (const part of message.content) {
    if (part.type === "image") images++;
    else if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
    else return;
  }
  const result = texts.join("\n"), ms = message.durationMs;
  const query = ["look_history", "look_letters", "check_issue_reports"].includes(name);
  const failed = message.isError || query && result.startsWith("没做：") ||
    name === "move_issue" && (result.startsWith("没做：") || result === "这件事没有通过程序验收，不能挪到完成");
  const certain = query
    && !/^(这一回合已经作废|这一回合用工具的次数到上限|断开之前已经做过了)/.test(result);
  return { result, status: failed ? "failed" : certain ? "success" : "unknown",
    ...(typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0 ? { durationMs: ms } : {}),
    ...(images ? { images } : {}) };
}

/** 只读最近的主脑会话。整个 letter 的调用和结果一一对上后才可以回填，分支、重放、残缺都跳过。 */
function decoder(groups: Map<string, Group>, cwd: string, file: string) {
  const recovered: Matches = new Map();
  const seen = new Set<string>();
  let header = false, parent: string | null = null;
  let key = "", group: Group | undefined, ended = false;
  let records: Array<[number, Result]> = [], queue: string[] = [];
  function finish() {
    if (group && ended && records.length === group.calls.length && queue.length === records.length)
      recovered.set(key, records.filter((_, i) => group!.calls[i].missing));
  }
  function line(text: string) {
    const row = JSON.parse(text);
    if (!header) {
      if (row.type !== "session" || row.version !== 3 || row.parentSession || row.cwd !== cwd ||
        row.timestamp.replace(/[:.]/g, "-") + "_" + row.id + ".jsonl" !== file) throw Error("会话来源对不上");
      header = true;
      return;
    }
    if (row.type === "session" || row.parentId !== parent || typeof row.id !== "string") throw Error("不是原来的会话分支");
    parent = row.id;
    const at = Date.parse(row.timestamp);
    if (row.type === "custom_message" && row.customType === "letter") {
      finish();
      group = undefined;
      const ids = row.details?.mails;
      if (!Array.isArray(ids) || !ids.length || !ids.every(Number.isSafeInteger)) return;
      key = ids.join(",");
      if (!groups.has(key)) return;
      if (seen.has(key)) { recovered.delete(key); return; }
      seen.add(key);
      const expected = groups.get(key)!;
      if (!(at >= expected.at - drift && at <= expected.calls[0].at + drift)) return;
      group = expected;
      records = []; queue = []; ended = false;
      return;
    }
    if (!group || row.type !== "message") return;
    const msg = objectValue(row.message);
    if (msg.role === "system") return;
    if (!(at >= group.at - drift && at <= group.end + drift)) { group = undefined; return; }
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      if (queue.length !== records.length) { group = undefined; return; }
      ended = msg.stopReason === "stop";
      for (const part of msg.content) {
        if (part.type !== "toolCall") continue;
        const call = group.calls[queue.length];
        if (!call || at > call.at + drift || !part.id || typeof part.id !== "string" || queue.includes(part.id) ||
            call.name !== part.name || !isDeepStrictEqual(JSON.parse(call.args), part.arguments)) { group = undefined; return; }
        queue.push(part.id);
      }
      return;
    }
    const call = group.calls[records.length];
    if (msg.role !== "toolResult" || !call || queue[records.length] !== msg.toolCallId ||
        call.name !== msg.toolName || at < call.at - drift) { group = undefined; return; }
    const value = outcome(call.name, msg);
    if (!value) { group = undefined; return; }
    records.push([call.id, value]);
  }
  return { line, oversize() { throw Error("旧会话单行过大"); }, finish() { finish(); return recovered; } };
}

export async function recoverTools(core: Core, save: (id: number, value: Result) => void): Promise<void> {
  if (core.dead) return;
  const groups = candidates(core);
  if (!groups.size) return;
  let matches: Matches;
  try {
    const cwd = resolve(core.options.dir), dir = join(await realpath(cwd), "sessions");
    if (await realpath(dir) !== dir) return;
    const name = (await readdir(dir)).filter(one => /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_[\da-f-]{36}\.jsonl$/i.test(one)).sort().at(-1);
    if (!name || core.dead) return;
    const path = join(dir, name);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat();
      if (!before.isFile() || before.nlink !== 1 || before.size > maxFile || process.getuid && before.uid !== process.getuid()) return;
      const scan = decoder(groups, cwd, name);
      const split = new JsonlSplitter(scan, 8 * 1024 * 1024);
      const buffer = Buffer.allocUnsafe(256 * 1024);
      for (let offset = 0; offset < before.size;) {
        if (core.dead) return;
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
        if (!bytesRead) return;
        split.push(buffer.subarray(0, bytesRead));
        offset += bytesRead;
      }
      split.end();
      const after = await lstat(path);
      if (core.dead || after.ino !== before.ino || after.dev !== before.dev || after.mtimeMs !== before.mtimeMs ||
          after.size !== before.size || await realpath(path) !== path) return;
      matches = scan.finish();
    } finally { await file.close(); }
  } catch { return; } // 历史已轮换、读取期间被替换或格式不明确，下次再核对。
  // 旧会话可能有很多长结果，不在启动时占用一个大事务。
  let count = 0, size = 0;
  for (const rows of matches.values()) for (const [id, value] of rows) {
    if (core.dead) return;
    if (core.store.get("select 1 from tool_results where call_id=?", id)) continue;
    save(id, value);
    size += value.result.length;
    if (++count >= 32 || size >= 256 * 1024) {
      await Bun.sleep(0);
      count = size = 0;
    }
  }
  if (!core.dead && matches.size) core.changed?.();
}
