import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import type { Session } from "../../packages/sessions.ts";
import { classifyLine, eventFor, type Event, type History } from "./bridge.ts";

type Line = { at: number; owner: boolean; text: string };
type Cursor = { identity: string; offset: number; boundary: string; gap: boolean; turn: number; events: Event[] };
const limit = 512 * 1024;
const stamp = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** 只推进到完整换行。换文件、截断或重写边界时重新取尾部，超出窗口的部分明确标为缺口。 */
export function sessionObserver(parse: (text: string, agent: string) => Line[]) {
  const cursors = new Map<string, Cursor>();
  return (one: Session): History | undefined => {
    const { agent, id, file } = one;
    if (!file || file.endsWith(".zst")) return;
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return;
      const key = agent + ":" + id, identity = JSON.stringify([file, stat.dev, stat.ino, one.cwd]);
      function bytes(start: number, length: number) {
        const data = Buffer.alloc(length);
        return data.subarray(0, readSync(fd, data, 0, length, start));
      }
      const boundary = (offset: number) => stamp(bytes(Math.max(0, offset - 128), Math.min(128, offset)));
      const old = cursors.get(key);
      const resume = old && old.identity === identity && old.offset <= stat.size && old.boundary === boundary(old.offset);
      const start = resume ? old.offset : 0, from = Math.max(start, stat.size - limit);
      const buffer = bytes(from, stat.size - from);
      const end = buffer.lastIndexOf(10) + 1;
      const lost = from > start;
      const cursor: Cursor = resume && !lost ? { ...old, events: old.events.slice() }
        : { identity, offset: 0, boundary: "", gap: lost || !!old, turn: 0, events: [] };
      const text = buffer.toString("utf8", lost ? buffer.indexOf(10) + 1 : 0, end);
      for (const raw of text.split("\n")) {
        if (!raw.trim()) continue;
        let lines: Line[];
        try { lines = parse(raw, agent); } catch { cursor.gap = true; continue; }
        for (const row of lines) {
          if (!row.at) continue;
          const kind = classifyLine(row.owner, row.text, !cursor.turn);
          if (row.owner) cursor.turn = row.at;
          if (!cursor.turn) { cursor.gap = true; continue; }
          cursor.events.push(eventFor(kind, row.at, cursor.turn));
          if (cursor.events.length > 32) { cursor.events.shift(); cursor.gap = true; }
        }
      }
      cursor.offset = from + end;
      cursor.boundary = boundary(cursor.offset);
      if (cursors.size >= 200 && !old) cursors.delete(cursors.keys().next().value!);
      cursors.set(key, cursor);
      return { events: cursor.events, gap: cursor.gap || cursor.offset !== stat.size };
    } finally { closeSync(fd); }
  };
}
