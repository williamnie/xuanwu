import { describe, expect, test } from "bun:test";
import { JsonlSplitter, LineRateLimiter, TailBuffer } from "./pluginLines.ts";

function collect(maxBytes?: number) {
  const lines: string[] = [];
  const oversize: number[] = [];
  const splitter = new JsonlSplitter({ line: (text) => lines.push(text), oversize: (bytes) => oversize.push(bytes) }, maxBytes);
  return { splitter, lines, oversize };
}

describe("JsonlSplitter", () => {
  test("joins lines split across chunks, strips CRLF, skips blanks and flushes a trailing line", () => {
    const { splitter, lines } = collect();
    splitter.push(Buffer.from('{"a":1}\n{"b"'));
    splitter.push(Buffer.from(':2}\r\n\n  \n{"c":"字'));
    splitter.push(Buffer.from('"}'));
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
    splitter.end();
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":"字"}']);
  });

  test("keeps multi-byte characters split between chunks intact", () => {
    const { splitter, lines } = collect();
    const bytes = Buffer.from("张三\n");
    splitter.push(bytes.subarray(0, 2));
    splitter.push(bytes.subarray(2));
    expect(lines).toEqual(["张三"]);
  });

  test("drops an oversized line without buffering it and recovers on the next line", () => {
    const { splitter, lines, oversize } = collect(16);
    splitter.push(Buffer.from("0123456789"));
    splitter.push(Buffer.from("0123456789"));
    splitter.push(Buffer.from("0123456789\nok\n"));
    expect(lines).toEqual(["ok"]);
    expect(oversize).toEqual([30]);
    splitter.push(Buffer.from("x".repeat(40)));
    splitter.end();
    expect(oversize).toEqual([30, 40]);
  });
});

describe("LineRateLimiter", () => {
  test("allows N lines per one-second window", () => {
    let now = 1_000;
    const limiter = new LineRateLimiter(3, () => now);
    expect([1, 2, 3, 4].map(() => limiter.allow())).toEqual([true, true, true, false]);
    now += 999;
    expect(limiter.allow()).toBe(false);
    now += 1;
    expect(limiter.allow()).toBe(true);
  });
});

describe("TailBuffer", () => {
  test("keeps only the last bytes", () => {
    const tail = new TailBuffer(8);
    tail.push(Buffer.from("hello "));
    tail.push(Buffer.from("world!"));
    expect(tail.text()).toBe("o world!");
  });
});
