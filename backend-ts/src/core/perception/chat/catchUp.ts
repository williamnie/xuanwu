import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import { DAY, MINUTE, stamp, type Clock } from "../../clock.ts";
import type { Target, plugged } from "../../packages/plugged.ts";

type Chat = Omit<Target, "target"> & { id: number; ref: string; target: string | null };
type Options<C extends Chat> = {
  clock: Clock; plugin: string; name: string; retry: number | undefined;
  history: ReturnType<typeof plugged>["history"];
  targetOf(chat: C): Target;
  covered(id: number, through: number): boolean | undefined;
  account?: string; current(): boolean; take(line: SourceEventLine, from: "gap", since: number): void;
  meta(key: string): string | undefined; setMeta(key: string, value: string | undefined): void;
  list(from: number): C[]; known(): number[]; lost(id: number, value: number): void;
  tell(body: string, key: string): void; self(): Promise<string | undefined>;
};

const PAGE = 100;
export async function catchUp<C extends Chat>(o: Options<C>) {
  const from = Number(o.meta("gap")), to = o.clock.now(), { account, current } = o;
  if (!from || !current()) return;
  if (!o.meta("self")) {
    const self = await o.self();
    if (!current()) return;
    if (self) o.setMeta("self", self);
  }
  // 已核实账号的历史必须由原账号读取，并明确报告完整。过大的窗口按时间拆小；旧插件沿用原翻页方式。
  const older = async (chat: C) => {
    const windows = [[from - MINUTE, to + MINUTE]];
    for (let page = 0; windows.length && page < 16 && current(); page++) {
      const [start, end] = windows.pop()!;
      const got = await o.history(o.targetOf(chat), start, end, PAGE, account ? { account, signal: new AbortController().signal } : undefined)
        .catch(() => undefined);
      if (!current() || !got || got.error || got.lines.some(line => line.chat.key !== chat.key)) return false;
      if (account && (!got.complete || got.lines.some(line => line.truncated || line.hints.truncated || line.sender.key.startsWith("name:")))) {
        if (end - start <= 2 * MINUTE) return false;
        const mid = Math.floor((start + end) / 2);
        windows.push([mid, end], [start, mid]);
        continue;
      }
      for (const line of got.lines) {
        const at = Date.parse(line.occurred_at);
        if (!account || at >= start && at < end) o.take(line, "gap", from - MINUTE);
      }
      if (!account && got.lines.length >= PAGE * 0.8) {
        const next = Date.parse(got.lines[0].occurred_at) + 1;
        if (next < end) windows.push([start, next]);
      }
    }
    return !windows.length;
  };
  let left = o.list(from - 7 * DAY);
  const tried = left;
  for (let round = 0; left.length && round < 3; round++) {
    if (round) await Bun.sleep(o.retry ?? 30_000 * round);
    const failed: C[] = [];
    for (const chat of left) {
      if (!current()) return;
      if (!await older(chat)) failed.push(chat);
      else if (account && current() && o.covered(chat.id, to) === false) failed.push(chat);
    }
    left = failed;
  }
  if (!current()) return;
  const known = new Set(o.known());
  for (const chat of tried) o.lost(chat.id, left.includes(chat) ? 1 : 0);
  const news = left.filter(chat => !known.has(chat.id));
  if (news.length) o.tell(`${o.name}断过一阵，${stamp(from)} 到 ${stamp(to)} 之间，这几个会话的消息没补全：${news.map(chat => chat.ref + " " + (chat.label || "还不知道名字")).join("、")}`, `${o.plugin}:gap:${from}`);
  if (!left.length) o.setMeta("gap", undefined);
}
