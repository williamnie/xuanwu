import { eventStream } from "../../sse.ts";

/** 一个会话的一轮一个订阅组。共用节点回执查询，重连时重新取当前正文。 */
export function sessionPreviews() {
  interface Reader {
    current(): boolean;
    send(frame: string): void;
    close(): void;
    last?: string;
  }
  const groups = new Map<string, Set<Reader>>();
  function open(id: string, signal: AbortSignal, current: () => boolean, done: boolean) {
    return eventStream(signal, 15_000, (send, close) => {
      const readers = groups.get(id) ?? new Set<Reader>();
      const reader = { current, send, close };
      readers.add(reader);
      groups.set(id, readers);
      send(": 连接成功\n\n");
      if (done) changed(id, true);
      return () => {
        readers.delete(reader);
        if (!readers.size) groups.delete(id);
      };
    });
  }
  function changed(message_id: string, done: boolean, text?: string) {
    const readers = groups.get(message_id);
    if (!readers) return;
    const data = text === undefined ? { message_id, done } : { message_id, text };
    const frame = `event: session\ndata: ${JSON.stringify(data)}\n\n`;
    for (const reader of readers) {
      if (!reader.current()) { reader.close(); continue; }
      if (text !== undefined && text === reader.last) continue;
      reader.last = text;
      reader.send(frame);
      if (done) reader.close();
    }
  }
  function prune(all = false) {
    for (const group of groups.values()) for (const reader of group) if (all || !reader.current()) reader.close();
  }
  return { open, changed, watching: (id: string) => groups.has(id), prune };
}
