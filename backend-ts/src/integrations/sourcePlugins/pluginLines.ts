/**
 * TD-2 5.2 / 7.2 的输出边界：按字节切 JSONL，单行 ≤ 256KB，每插件每秒 ≤ 50 条。
 * 超长行在读到下一个换行前一直丢弃，不会把整行攒进内存。
 */
export const MAX_LINE_BYTES = 256 * 1024;
export const DEFAULT_LINES_PER_SECOND = 50;

export type LineSink = {
  line(text: string): void;
  /** 一条超长行被丢弃（只报告一次） */
  oversize(bytes: number): void;
};

export class JsonlSplitter {
  private chunks: Buffer[] = [];
  private size = 0;
  private dropping = false;
  private droppedBytes = 0;

  constructor(private readonly sink: LineSink, private readonly maxBytes = MAX_LINE_BYTES) {}

  push(chunk: Buffer): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline === -1 ? chunk.length : newline;
      this.append(chunk.subarray(start, end));
      if (newline === -1) return;
      this.flushLine();
      start = newline + 1;
    }
  }

  /** 进程结束时调用：最后一行没有换行也算一行。 */
  end(): void {
    if (this.size > 0 || this.dropping) this.flushLine();
  }

  private append(part: Buffer): void {
    if (part.length === 0) return;
    if (this.dropping) {
      this.droppedBytes += part.length;
      return;
    }
    if (this.size + part.length > this.maxBytes) {
      this.dropping = true;
      this.droppedBytes = this.size + part.length;
      this.chunks = [];
      this.size = 0;
      return;
    }
    this.chunks.push(Buffer.from(part));
    this.size += part.length;
  }

  private flushLine(): void {
    if (this.dropping) {
      const bytes = this.droppedBytes;
      this.dropping = false;
      this.droppedBytes = 0;
      this.sink.oversize(bytes);
      return;
    }
    const text = Buffer.concat(this.chunks, this.size).toString("utf8").replace(/\r$/, "");
    this.chunks = [];
    this.size = 0;
    if (text.trim() !== "") this.sink.line(text);
  }
}

/** 固定一秒窗口的计数限流；用于防插件失控，不是业务限流。 */
export class LineRateLimiter {
  private windowStart = -Infinity;
  private count = 0;

  constructor(private readonly perSecond = DEFAULT_LINES_PER_SECOND, private readonly clock: () => number = Date.now) {}

  allow(): boolean {
    const now = this.clock();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.count = 0;
    }
    if (this.count >= this.perSecond) return false;
    this.count += 1;
    return true;
  }
}

/** stderr 一直读走，只保留最后 N 字节。 */
export class TailBuffer {
  private buffer = Buffer.alloc(0);

  constructor(private readonly maxBytes = 4096) {}

  push(chunk: Buffer): void {
    const joined = Buffer.concat([this.buffer, chunk]);
    this.buffer = joined.length > this.maxBytes ? joined.subarray(joined.length - this.maxBytes) : joined;
  }

  text(): string {
    return this.buffer.toString("utf8").replace(/^�+/, "");
  }

  clear(): void {
    this.buffer = Buffer.alloc(0);
  }
}
