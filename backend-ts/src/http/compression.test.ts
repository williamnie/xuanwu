import { describe, expect, test } from "bun:test";
import { withCompression } from "./compression.ts";
import { json } from "./errors.ts";

const gzipRequest = (init: RequestInit = {}) => new Request("http://x/api/works", { headers: { "accept-encoding": "gzip, br" }, ...init });
const big = { items: Array.from({ length: 200 }, (_, id) => ({ id, title: "同一个标题重复很多次" })) };

describe("withCompression", () => {
  test("gzips large JSON when the client accepts it", async () => {
    const response = await withCompression(gzipRequest(), json(big, { headers: { vary: "Origin" } }));
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toBe("Origin, Accept-Encoding");
    const body = new Uint8Array(await response.arrayBuffer());
    expect(response.headers.get("content-length")).toBe(String(body.byteLength));
    expect(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(body)))).toEqual(big);
    expect(body.byteLength).toBeLessThan(JSON.stringify(big).length / 4);
  });

  test("leaves the body alone without gzip support, for small bodies, and for errors", async () => {
    const plain = await withCompression(new Request("http://x/api/works"), json(big));
    expect(plain.headers.has("content-encoding")).toBe(false);
    const refused = await withCompression(new Request("http://x/", { headers: { "accept-encoding": "gzip;q=0, identity" } }), json(big));
    expect(refused.headers.has("content-encoding")).toBe(false);
    const small = await withCompression(gzipRequest(), json({ ok: true }));
    expect(small.headers.has("content-encoding")).toBe(false);
    expect(await small.json()).toEqual({ ok: true });
    const failed = await withCompression(gzipRequest(), json(big, { status: 500 }));
    expect(failed.headers.has("content-encoding")).toBe(false);
  });

  test("never buffers event streams or re-encodes encoded and binary responses", async () => {
    const stream = new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    expect(await withCompression(gzipRequest(), stream)).toBe(stream);
    const encoded = new Response("x".repeat(4096), { headers: { "content-type": "text/plain", "content-encoding": "br" } });
    expect(await withCompression(gzipRequest(), encoded)).toBe(encoded);
    const image = new Response(new Uint8Array(4096), { headers: { "content-type": "image/png" } });
    expect(await withCompression(gzipRequest(), image)).toBe(image);
    const head = new Response(null, { headers: { "content-type": "text/css" } });
    expect(await withCompression(gzipRequest({ method: "HEAD" }), head)).toBe(head);
  });
});
