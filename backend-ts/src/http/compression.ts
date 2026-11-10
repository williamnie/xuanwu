// 只压缩一次性返回的文本类响应；SSE 等流式响应必须逐块下发，不在白名单内。
const COMPRESSIBLE_TYPES = new Set([
  "application/json",
  "image/svg+xml",
  "text/css",
  "text/html",
  "text/javascript",
  "text/markdown",
  "text/plain"
]);
// 小响应压缩后省不了一个 TCP 包，不值得花 CPU。
const MIN_COMPRESS_BYTES = 1024;

export async function withCompression(request: Request, response: Response): Promise<Response> {
  if (!shouldCompress(request, response)) return response;
  const body = new Uint8Array(await response.arrayBuffer());
  const headers = new Headers(response.headers);
  appendVary(headers);
  if (body.byteLength < MIN_COMPRESS_BYTES) {
    return new Response(body, { headers, status: response.status, statusText: response.statusText });
  }
  const compressed = Bun.gzipSync(body);
  headers.set("content-encoding", "gzip");
  headers.set("content-length", String(compressed.byteLength));
  return new Response(compressed, { headers, status: response.status, statusText: response.statusText });
}

function shouldCompress(request: Request, response: Response): boolean {
  if (request.method === "HEAD" || response.body === null) return false;
  if (response.status !== 200 || response.headers.has("content-encoding")) return false;
  if (!acceptsGzip(request.headers.get("accept-encoding") ?? "")) return false;
  const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  return COMPRESSIBLE_TYPES.has(type);
}

function acceptsGzip(header: string): boolean {
  return header.split(",").some((part) => {
    const [coding, ...params] = part.trim().toLowerCase().split(";");
    if (coding !== "gzip" && coding !== "*") return false;
    const quality = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
    return quality === undefined || Number(quality.slice(2)) > 0;
  });
}

function appendVary(headers: Headers): void {
  const current = headers.get("vary") ?? "";
  if (current.toLowerCase().split(",").some((value) => value.trim() === "accept-encoding")) return;
  headers.set("vary", current === "" ? "Accept-Encoding" : `${current}, Accept-Encoding`);
}
