import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { objectValue } from "../../util/values.ts";
import { textInput, localImageInput, turnStartParams } from "./threadLifecycle.ts";
import { bt } from "../../i18n/text.ts";

const discovery = "thread-owner-discovery";
const startTurn = "thread-follower-start-turn";
const unavailable = () => (bt("b.providers.codex.desktopContinuationIpc.1"));
const unknownOutcome = () => (bt("b.providers.codex.desktopContinuationIpc.2"));
const incompatible = () => (bt("b.providers.codex.desktopContinuationIpc.3"));

export class DesktopContinuationError extends Error {
  constructor(message: string, readonly possibleInput: boolean) {
    super(message);
  }
}

type Input = {
  sessionId: string;
  cwd: string;
  prompt: string;
  images?: string[];
  model?: string;
  reasoningEffort?: string;
  serviceTier?: string;
  messageId: string;
  codexHome?: string;
  beforeSend?: () => Promise<void>;
};

function frame(message: Record<string, unknown>): Buffer {
  const data = Buffer.from(JSON.stringify(message));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  return Buffer.concat([length, data]);
}

// 桌面 IPC 是同用户私有协议。只接受该安装的受保护 socket，不跟随 ipc 目录或 socket 的符号链接。
async function socketPath(codexHome?: string): Promise<string | null> {
  if (!process.getuid) return null;
  const dir = join(codexHome || process.env.CODEX_HOME || join(homedir(), ".codex"), "ipc");
  const path = join(dir, "ipc.sock");
  try {
    const [parent, socket] = await Promise.all([lstat(dir), lstat(path)]);
    const uid = process.getuid();
    if (!parent.isDirectory() || !socket.isSocket() || parent.uid !== uid || socket.uid !== uid ||
        (parent.mode & 0o022) !== 0 || (socket.mode & 0o022) !== 0) {
      throw new DesktopContinuationError(bt("b.providers.codex.desktopContinuationIpc.4"), false);
    }
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
}

async function* messages(socket: Socket) {
  const header = Buffer.alloc(4);
  let headerBytes = 0;
  let remaining = 0;
  let body: Buffer | undefined;
  for await (const chunk of socket) {
    let offset = 0;
    while (offset < chunk.length) {
      if (remaining === 0) {
        const take = Math.min(4 - headerBytes, chunk.length - offset);
        chunk.copy(header, headerBytes, offset, offset + take);
        headerBytes += take;
        offset += take;
        if (headerBytes < 4) break;
        remaining = header.readUInt32LE();
        headerBytes = 0;
        if (!remaining || remaining > 256 * 1024 * 1024) throw new Error("invalid desktop IPC frame length");
        // 大型桌面广播不参与发送回执；按字节跳过，不把整个会话快照缓存在玄武里。
        body = remaining <= 8 * 1024 * 1024 ? Buffer.allocUnsafe(remaining) : undefined;
      }
      const take = Math.min(remaining, chunk.length - offset);
      body?.set(chunk.subarray(offset, offset + take), body.length - remaining);
      offset += take;
      remaining -= take;
      if (!remaining && body) yield objectValue(JSON.parse(body.toString("utf8")));
    }
  }
}

// 此连接严格串行，一次只等一个 requestId。广播和其它客户端发来的 owner 查询不应被误作回执。
class DesktopClient {
  private readonly incoming;
  clientId = "initializing-client";
  constructor(private readonly socket: Socket) { this.incoming = messages(socket); }

  async request(method: string, version: number, params: Record<string, unknown>, timeoutMs: number, targetClientId?: string) {
    const requestId = randomUUID();
    const timer = setTimeout(() => this.socket.destroy(new Error("desktop IPC timeout")), timeoutMs);
    try {
      this.socket.write(frame({ type: "request", method, version, requestId, sourceClientId: this.clientId, params, targetClientId, timeoutMs }));
      while (true) {
        const { value, done } = await this.incoming.next();
        if (done) throw new Error("desktop IPC disconnected");
        if (value.type === "response" && value.requestId === requestId) return value;
        if (value.type === "client-discovery-request") {
          this.socket.write(frame({ type: "client-discovery-response", requestId: value.requestId, response: { canHandle: false } }));
        }
      }
    } finally { clearTimeout(timer); }
  }
}

function rejected(error: unknown): DesktopContinuationError {
  // 这些错误来自路由器尚未转交请求、或 owner 在启动 turn 前的检查。其它错误保守视为结果未知。
  if (error === "request-version-mismatch" || error === "no-handler-for-request") return new DesktopContinuationError(incompatible(), false);
  if (error === "no-client-found") return new DesktopContinuationError(bt("b.providers.codex.desktopContinuationIpc.5"), false);
  if (error === "An earlier turn submission is not yet confirmed") return new DesktopContinuationError(bt("b.providers.codex.desktopContinuationIpc.6"), false);
  return new DesktopContinuationError(unknownOutcome(), true);
}

/** 只读查询：桌面 Codex 有没有窗口认领这段会话（能否经 App 自己续上，不碰写锁）。查不了一律当作否。 */
export async function desktopOwnsConversation(sessionId: string, codexHome?: string): Promise<boolean> {
  let socket: Socket | undefined;
  try {
    const path = await socketPath(codexHome);
    if (!path) return false;
    socket = createConnection(path);
    socket.on("error", () => {});
    const connecting = setTimeout(() => socket?.destroy(new Error("desktop IPC connect timeout")), 3_000);
    try { await once(socket, "connect"); } finally { clearTimeout(connecting); }
    const client = new DesktopClient(socket);
    const init = await client.request("initialize", 0, { clientType: "xuanwu" }, 3_000);
    const id = objectValue(init.result).clientId;
    if (init.resultType !== "success" || typeof id !== "string" || !id) return false;
    client.clientId = id;
    const found = await client.request(discovery, 1, { hostId: "local", conversationId: sessionId }, 5_000);
    return found.resultType === "success" && typeof found.handledByClientId === "string" && found.handledByClientId !== id;
  } catch { return false; } finally { socket?.destroy(); }
}

/** 只读诊断（scripts/codex-desktop-probe.ts）：逐步报告 socket、握手和 owner 查询的原始结果，不发任何消息。 */
export async function diagnoseDesktop(sessionId: string, codexHome?: string): Promise<Record<string, unknown>> {
  const report: Record<string, unknown> = {};
  let socket: Socket | undefined;
  try {
    const path = await socketPath(codexHome);
    report.socket = path ?? "missing";
    if (!path) return report;
    socket = createConnection(path);
    socket.on("error", () => {});
    await once(socket, "connect");
    const client = new DesktopClient(socket);
    const init = await client.request("initialize", 0, { clientType: "xuanwu" }, 3_000);
    report.initialize = { resultType: init.resultType, error: init.error };
    const id = objectValue(init.result).clientId;
    if (typeof id !== "string") return report;
    client.clientId = id;
    const found = await client.request(discovery, 1, { hostId: "local", conversationId: sessionId }, 12_000);
    report.discovery = { resultType: found.resultType, error: found.error, handledByClientId: found.handledByClientId, self: id };
  } catch (error) { report.error = error instanceof Error ? error.message : String(error); }
  finally { socket?.destroy(); }
  return report;
}

/** 返回 null 仅表示未发现可用的桌面 owner。发出 start-turn 后绝不转为其它投递方式。 */
export async function startDesktopContinuation(input: Input): Promise<{ turn_id: string } | null> {
  let submitted = false;
  let preflightFailed = false;
  let socket: Socket | undefined;
  try {
    const path = await socketPath(input.codexHome);
    if (!path) return null;
    socket = createConnection(path);
    // 在 beforeSend 阶段也可能收到异步 socket 错误。
    socket.on("error", () => {});
    const connecting = setTimeout(() => socket?.destroy(new Error("desktop IPC connect timeout")), 3_000);
    try {
      await once(socket, "connect");
    } catch (error) {
      if (["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException)?.code ?? "")) return null;
      throw error;
    } finally { clearTimeout(connecting); }

    const client = new DesktopClient(socket);
    const init = await client.request("initialize", 0, { clientType: "xuanwu" }, 3_000);
    const id = objectValue(init.result).clientId;
    if (init.resultType !== "success" || init.method !== "initialize" || typeof id !== "string" || !id || init.handledByClientId !== id) {
      throw new DesktopContinuationError(incompatible(), false);
    }
    client.clientId = id;
    const found = await client.request(discovery, 1, { hostId: "local", conversationId: input.sessionId }, 12_000);
    if (found.resultType === "error" && found.error === "no-client-found") return null;
    const owner = found.handledByClientId;
    if (found.resultType !== "success" || found.method !== discovery || typeof owner !== "string" || !owner || owner === id) {
      throw new DesktopContinuationError(incompatible(), false);
    }
    try {
      await input.beforeSend?.();
    } catch (error) {
      // 执行器根据原错误区分重新排队与终止；此时尚未向桌面发送消息。
      preflightFailed = true;
      throw error;
    }
    if (socket.destroyed || !socket.writable) throw new DesktopContinuationError(unavailable(), false);
    submitted = true;
    const reply = await client.request(startTurn, 2, {
      conversationId: input.sessionId,
      turnStart: {
        request: { ...turnStartParams(input.sessionId, [textInput(input.prompt), ...(input.images ?? []).map(path => localImageInput(path))],
          { model: input.model, reasoningEffort: input.reasoningEffort, serviceTier: input.serviceTier }), clientUserMessageId: input.messageId },
        context: { inheritThreadSettings: true },
      },
    }, 25_000, owner);
    if (reply.resultType === "error") throw rejected(reply.error);
    const turn = objectValue(objectValue(objectValue(reply.result).result).turn);
    if (reply.resultType !== "success" || reply.handledByClientId !== owner || reply.method !== startTurn ||
        typeof turn.id !== "string" || !/^[0-9a-f-]{36}$/i.test(turn.id)) {
      throw new DesktopContinuationError(unknownOutcome(), true);
    }
    return { turn_id: turn.id };
  } catch (error) {
    if (preflightFailed || error instanceof DesktopContinuationError) throw error;
    throw new DesktopContinuationError(submitted ? unknownOutcome() : unavailable(), submitted);
  } finally { socket?.destroy(); }
}
