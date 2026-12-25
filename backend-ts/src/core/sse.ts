/** 一条一直开着的事件流。send 写一段，断了就调 left。 */
export function eventStream(signal: AbortSignal, beat: number, opened: (send: (text: string) => void, close: () => void) => () => void): Response {
  let finish = () => undefined as void;
  return new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      const encoder = new TextEncoder();
      let over = false;
      let left: (() => void) | undefined;
      finish = () => {
        if (over) return;
        over = true;
        clearInterval(timer);
        left?.();
        try { stream.close(); } catch { /* 对面先断了 */ }
      };
      const send = (text: string) => { if (!over) try { stream.enqueue(encoder.encode(text)); } catch { finish(); } };
      const timer = setInterval(() => send(": 在\n\n"), beat);
      signal.addEventListener("abort", finish);
      left = opened(send, finish);
      if (over) left();
    },
    cancel: () => finish(),
  }), { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}
