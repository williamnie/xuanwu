import { mkdtempSync, rmSync } from "node:fs";
import { connect as dial, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Log } from "../package.ts";

/** 替隔离环境调模型。凭据在这里才补上，里面拿不到。 */
export interface ModelDoor { answer(path: string, request: Request): Promise<Response> }
export interface GatewayOptions { model: ModelDoor; /** 放行的主机名，要一字不差。 */ hosts: string[]; log?: Log; connect?: (host: string, port: number) => Socket }

const MODEL_PATHS = new Set(["/responses", "/responses/compact", "/models"]);
export const MODEL_PORT = 3127;
export const WEB_PORT = 3128;

/**
 * 隔离环境没有网，只有这个目录里的两个口子：一个只能调模型，一个只转登记过的地址，都由程序在外面把着、记着。
 * 关上以后，正连着的也马上断。
 */
export function openGateway({ model, hosts, log, connect = (host, port) => dial(port, host) }: GatewayOptions): { dir: string; close(): void } {
  const dir = mkdtempSync(join(tmpdir(), "xw-net-"));
  const cut = new AbortController();
  const models = Bun.serve({
    unix: join(dir, "model.sock"), maxRequestBodySize: 128 * 1024 * 1024,
    async fetch(request, server) {
      server.timeout(request, 0); // 模型想得久的时候好一阵子没有动静
      const { pathname } = new URL(request.url);
      const path = pathname.startsWith("/model/") ? pathname.slice("/model".length) : "";
      if (cut.signal.aborted || !MODEL_PATHS.has(path)) return new Response("这里只能调模型", { status: 403 });
      try { return await model.answer(path, new Request(request, { signal: AbortSignal.any([request.signal, cut.signal]) })); } catch (error) { return Response.json({ error: { message: error instanceof Error ? error.message : String(error) } }, { status: 502 }); }
    },
  });

  const open = new Set<Socket>();
  const told = new Set<string>();
  /** 同一个地址一个活里只记一次，装依赖时会连上百回。 */
  const note = (status: string, url: string, more: Record<string, unknown> = {}) => { if (!told.has(status + url) && told.size < 500) { told.add(status + url); log?.("web", status, { url, ...more }); } };
  const keep = (socket: Socket) => { open.add(socket); socket.on("error", () => socket.destroy()); socket.on("close", () => open.delete(socket)); return socket; };
  const web = createServer(client => {
    keep(client);
    let head = Buffer.alloc(0);
    const read = (data: Buffer) => {
      head = Buffer.concat([head, data]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) { if (head.length > 16_384) client.destroy(); return; }
      client.off("data", read);
      client.pause();
      const [method, target] = head.subarray(0, end).toString("latin1").split(/\s+/, 2);
      const [, host, port] = /^([^:]+):(\d+)$/.exec(target ?? "") ?? [];
      if (method !== "CONNECT" || port !== "443" || !hosts.includes(host.toLowerCase())) {
        note("denied", (target ?? "").slice(0, 300), { why: "没登记过的地址" });
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n这个地址没登记，连不了\n");
        return;
      }
      note("read", `https://${host.toLowerCase()}`);
      const far = keep(connect(host, 443));
      far.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > end + 4) far.write(head.subarray(end + 4));
        client.pipe(far);
        far.pipe(client);
        client.resume();
      });
      client.on("close", () => far.destroy());
      far.on("close", () => client.end());
    };
    client.on("data", read);
  });
  web.listen(join(dir, "web.sock"));
  return { dir, close() {
    cut.abort();
    void models.stop(true);
    web.close();
    for (const socket of open) socket.destroy();
    rmSync(dir, { recursive: true, force: true });
  } };
}

/** 在隔离环境里先跑起来的那一小段：把两个口子接到里面的本机端口上，再开工。 */
export const FORWARD = `const net=require("node:net"),{spawn}=require("node:child_process");
const link=(port,name)=>new Promise(yes=>net.createServer(near=>{const far=net.connect("/run/xw/net/"+name);near.pipe(far);far.pipe(near);near.on("error",()=>far.destroy());far.on("error",()=>near.destroy());near.on("close",()=>far.destroy());}).listen(port,"127.0.0.1",yes));
Promise.all([link(${MODEL_PORT},"model.sock"),link(${WEB_PORT},"web.sock")]).then(()=>{const [cmd,...rest]=process.argv.slice(2);const child=spawn(cmd,rest,{stdio:["ignore","inherit","inherit"]});child.on("error",error=>{console.error(String(error));process.exit(127)});child.on("exit",code=>process.exit(code??1));});
`;
