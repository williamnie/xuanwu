import type { Store } from "../../db.ts";
import { readSourceOffset, recordFacts } from "../../matters/store.ts";

export type Coverage = { account: string; chat: string; generation: string; from: number; through: number | null };
const gapOf = (from: number, generation: string) => `聊天历史待补:${from}:${generation}`;

/** 来源名由 Host 绑定，账号和会话要有已接收的原件。开始和完成分别比较原游标，不能冒领其他来源的缺页。 */
export function chatCoverage(db: Store, source: string, input: Coverage): boolean {
  const { account: accountKey, chat: objectKey, from, through, generation } = input;
  if (!accountKey || !objectKey || !/^[a-zA-Z0-9_-]{1,80}$/.test(generation) || !Number.isSafeInteger(from) || from < 0 ||
      through !== null && (!Number.isSafeInteger(through) || through < from)) return false;
  const stream = { source, accountKey, objectKey };
  return db.tx(() => {
    if (!db.get(`select 1 from source_events where source=? and account_key=? and chat_key=?
      and kind='chat' and unavailable is null limit 1`, source, accountKey, objectKey)) return false;
    const previous = readSourceOffset(db, stream);
    const pending = previous?.gap && /^聊天历史待补:(\d+):([a-zA-Z0-9_-]+)$/.exec(previous.gap);
    if (previous?.gap && !pending) return false;
    if (through !== null && (!pending || pending[2] !== generation || from > Number(pending[1])
        || through < (previous?.coveredThrough ?? 0))) return false;
    const gap = through === null ? gapOf(pending ? Math.min(from, Number(pending[1])) : from, generation) : null;
    const next = { ...stream, gap, cursor: previous?.cursor ?? null, coveredThrough: through ?? previous?.coveredThrough ?? null };
    recordFacts(db, [], { offset: { previous, next } });
    return true;
  });
}

/** 升级前插件可能已清掉本地标记。只读取同账号、由聊天补采流程保存的缺口起点。 */
export function chatPendingFrom(db: Store, source: string, account: string) {
  const rows = db.all<{ gap: string }>("select gap from source_offsets where source=? and account_key=? and gap is not null", source, account);
  let earliest: number | undefined;
  for (const { gap } of rows) {
    const from = Number(/^聊天历史待补:(\d+):[a-zA-Z0-9_-]+$/.exec(gap)?.[1]);
    if (Number.isSafeInteger(from) && from > 0) earliest = Math.min(earliest ?? from, from);
  }
  return earliest;
}
