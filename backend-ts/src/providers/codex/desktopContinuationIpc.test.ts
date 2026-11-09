import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDesktopContinuation } from "./desktopContinuationIpc.ts";

const sessionId = randomUUID();
const messageId = randomUUID();
const turnId = randomUUID();
const owner = randomUUID();
const client = randomUUID();
const input = { sessionId, messageId, cwd: "/work", prompt: "原会话里续聊" };
type Request = { type: string; method: string; version: number; sourceClientId: string; requestId: string; targetClientId?: string; params: Record<string, unknown> };

function reply(socket: Socket, request: Request, fields: Record<string, unknown>) {
  const data = Buffer.from(JSON.stringify({ type: "response", requestId: request.requestId, method: request.method, resultType: "success", ...fields }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  socket.write(length.subarray(0, 2));
  socket.write(Buffer.concat([length.subarray(2), data]));
}

async function mockDesktop<T>(
  handle: (socket: Socket, request: Request) => void,
  run: (codexHome: string, requests: Request[]) => Promise<T>,
) {
  const codexHome = await mkdtemp(join(tmpdir(), "xw-i-"));
  const dir = join(codexHome, "ipc");
  await mkdir(dir, { mode: 0o700 });
  const path = join(dir, "ipc.sock");
  const requests: Request[] = [];
  const server = createServer(socket => {
    let bytes = Buffer.alloc(0);
    socket.on("data", chunk => {
      bytes = Buffer.concat([bytes, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      while (bytes.length >= 4 && bytes.length >= 4 + bytes.readUInt32LE(0)) {
        const end = bytes.readUInt32LE(0) + 4;
        const request: Request = JSON.parse(bytes.toString("utf8", 4, end));
        bytes = bytes.subarray(end);
        requests.push(request);
        if (request.method === "initialize") reply(socket, request, { result: { clientId: client }, handledByClientId: client });
        else handle(socket, request);
      }
    });
  });
  try {
    server.listen(path);
    await once(server, "listening");
    await chmod(path, 0o600);
    return await run(codexHome, requests);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(codexHome, { recursive: true, force: true });
  }
}

const discovery = "thread-owner-discovery";
const startTurn = "thread-follower-start-turn";
function discover(socket: Socket, req: Request) {
  reply(socket, req, { result: { supportsUntrustedAppInput: true }, handledByClientId: owner });
}

test("only the discovered local desktop owner receives the prompt and original message id", async () => {
  let monitorReady = false;
  await mockDesktop((socket, req) => {
    if (req.method === discovery) return discover(socket, req);
    if (req.method === startTurn) {
      expect(monitorReady).toBe(true);
      reply(socket, req, { handledByClientId: owner, result: { result: { turn: { id: turnId } } } });
    }
  }, async (codexHome, requests) => {
    const result = await startDesktopContinuation({ ...input, codexHome, beforeSend: async () => { monitorReady = true; } });
    expect(result).toEqual({ turn_id: turnId });
    expect(requests.map(r => [r.method, r.version])).toEqual([["initialize", 0], [discovery, 1], [startTurn, 2]]);
    expect(requests[1]?.params).toEqual({ hostId: "local", conversationId: sessionId });
    expect(requests[2]).toMatchObject({ targetClientId: owner, sourceClientId: client });
    expect(requests[2]?.params).toEqual({
      conversationId: sessionId, turnStart: {
        request: { threadId: sessionId, clientUserMessageId: messageId, input: [{ type: "text", text: input.prompt, text_elements: [] }] },
        context: { inheritThreadSettings: true },
      },
    });
  });
});

test("missing desktop owner permits native resume without submitting input", async () => {
  await mockDesktop((socket, req) => reply(socket, req, { resultType: "error", error: "no-client-found" }), async (codexHome, requests) => {
    expect(await startDesktopContinuation({ ...input, codexHome, beforeSend: async () => { throw new Error("unexpected"); } })).toBeNull();
    expect(requests.map(r => r.method)).toEqual(["initialize", discovery]);
  });
});

test("refuses an unsafe socket before transmitting even the thread id", async () => {
  await mockDesktop(() => {}, async (codexHome, requests) => {
    await chmod(join(codexHome, "ipc"), 0o777);
    await expect(startDesktopContinuation({ ...input, codexHome })).rejects.toMatchObject({ possibleInput: false });
    expect(requests).toHaveLength(0);
  });
});

test("failed local preflight leaves no turn on the desktop", async () => {
  await mockDesktop(discover, async (codexHome, requests) => {
    const busy = new Error("return to queue before sending");
    await expect(startDesktopContinuation({ ...input, codexHome, beforeSend: async () => { throw busy; } })).rejects.toBe(busy);
    expect(requests.map(r => r.method)).toEqual(["initialize", discovery]);
  });
});

test("known router rejections identify unsent input, without any reroute", async () => {
  await mockDesktop((socket, req) => {
    if (req.method === discovery) return discover(socket, req);
    reply(socket, req, { resultType: "error", error: "request-version-mismatch" });
  }, async (codexHome, requests) => {
    await expect(startDesktopContinuation({ ...input, codexHome })).rejects.toMatchObject({ possibleInput: false, message: expect.stringContaining("更新") });
    expect(requests.filter(r => r.method === startTurn)).toHaveLength(1);
  });
});

for (const failure of ["dropped", "wrong-owner", "missing-turn"] as const) {
  test(`lost or invalid receipt (${failure}) after submission is never retried or treated as unsent`, async () => {
    await mockDesktop((socket, req) => {
      if (req.method === discovery) return discover(socket, req);
      if (failure === "dropped") { socket.destroy(); return; }
      reply(socket, req, { handledByClientId: failure === "wrong-owner" ? randomUUID() : owner, result: { result: { turn: { id: failure === "missing-turn" ? undefined : turnId } } } });
    }, async (codexHome, requests) => {
      await expect(startDesktopContinuation({ ...input, codexHome })).rejects.toMatchObject({ possibleInput: true });
      expect(requests.filter(r => r.method === startTurn)).toHaveLength(1);
    });
  });
}
