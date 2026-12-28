import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { splitCommand } from "../../config/envSources.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { managedExecutionEnvironment } from "../managedExecution.ts";

/**
 * Antigravity CLI（agy）ACP transport：`agy acp` 是 Agent Client Protocol 的 JSON-RPC 2.0 stdio 服务。
 * - client → agent：initialize / session/new|resume|load|list|prompt|set_model|set_config_option；session/cancel 为通知；
 * - agent → client 通知：session/update（消息块、工具调用、用量、标题）；
 * - agent → client 请求：session/request_permission（需按 id 回 outcome）。
 * 一个进程可同时承载多个会话，会话 cwd 由 session/new|resume 指定。
 */

export type AcpNotification = { method: string; params: Record<string, unknown> };
export type AcpAgentRequest = { id: number | string; method: string; params: Record<string, unknown> };

type AcpNotificationSink = (message: AcpNotification) => void;
type AcpRequestHandler = (request: AcpAgentRequest) => Promise<unknown>;
type AcpExitSink = (reason: string) => void;

export class AcpRemoteError extends Error {
  constructor(readonly method: string, readonly code: number, message: string) {
    super(message);
    this.name = "AcpRemoteError";
  }
}

export type AcpTransportOptions = {
  args?: string[];
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  label?: string;
  maxFrameBytes?: number;
  requestTimeoutMs?: number;
};

export type AcpInitializeResult = {
  agentInfo?: { name?: string; version?: string };
  agentCapabilities?: Record<string, unknown>;
  protocolVersion?: number;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
/** prompt 请求的终态由 provider 的不活跃计时器负责，这里不设硬超时。 */
const NO_TIMEOUT = 0;

export class AcpTransport {
  private child?: ChildProcess;
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";
  private seq = 0;
  private startedAt = "";
  private starting?: Promise<AcpInitializeResult>;
  private initializeResult?: AcpInitializeResult;
  private readonly pending = new Map<number, {
    method: string;
    reject: (error: Error) => void;
    resolve: (value: unknown) => void;
    timer?: ReturnType<typeof setTimeout>;
  }>();
  private readonly notificationSinks = new Set<AcpNotificationSink>();
  private readonly exitSinks = new Set<AcpExitSink>();
  private requestHandler?: AcpRequestHandler;
  private stderrTail = "";

  constructor(private readonly options: AcpTransportOptions) {}

  get running(): boolean {
    return Boolean(this.child && this.child.exitCode === null && this.child.signalCode === null);
  }

  get agentVersion(): string {
    return cleanString(this.initializeResult?.agentInfo?.version);
  }

  onNotification(sink: AcpNotificationSink): () => void {
    this.notificationSinks.add(sink);
    return () => this.notificationSinks.delete(sink);
  }

  onExit(sink: AcpExitSink): () => void {
    this.exitSinks.add(sink);
    return () => this.exitSinks.delete(sink);
  }

  setRequestHandler(handler: AcpRequestHandler): void {
    this.requestHandler = handler;
  }

  /** 懒启动并完成 initialize；并发调用共享同一次启动。 */
  async ensureStarted(): Promise<AcpInitializeResult> {
    if (this.running && this.initializeResult) return this.initializeResult;
    if (this.starting) return await this.starting;
    this.starting = this.start().finally(() => { this.starting = undefined; });
    return await this.starting;
  }

  async request(method: string, params: Record<string, unknown>, timeoutMs = this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS): Promise<unknown> {
    if (method !== "initialize") await this.ensureStarted();
    return await this.rawRequest(method, params, timeoutMs);
  }

  async requestUntilSettled(method: string, params: Record<string, unknown>): Promise<unknown> {
    return await this.request(method, params, NO_TIMEOUT);
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (!this.running) return;
    this.write({ jsonrpc: "2.0", method, params });
  }

  async stop(graceMs = 2000): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.stdin?.end();
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, Math.max(0, graceMs));
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  processLease(owner: string): { commandLabel: string; invocationOwner: string; pid: number; startedAt: string } | undefined {
    const pid = this.child?.pid;
    if (!this.running || !pid) return undefined;
    return { commandLabel: this.options.label ?? "agy acp", invocationOwner: owner, pid, startedAt: this.startedAt };
  }

  private async start(): Promise<AcpInitializeResult> {
    if (!this.running) this.spawnProcess();
    const result = objectValue(await this.rawRequest("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
    }, this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)) as AcpInitializeResult;
    this.initializeResult = result;
    return result;
  }

  private spawnProcess(): void {
    const [command, ...baseArgs] = splitCommand(this.options.command);
    if (!command) throw new Error("Antigravity CLI command is empty");
    this.buffer = "";
    this.stderrTail = "";
    this.initializeResult = undefined;
    const child = spawn(command, [...baseArgs, ...(this.options.args ?? [])], {
      cwd: cleanString(this.options.cwd) || undefined,
      env: managedExecutionEnvironment({ ...process.env, ...(this.options.env ?? {}) }),
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.child = child;
    this.startedAt = new Date().toISOString();
    child.stdout!.on("data", (chunk: Buffer) => this.handleStdout(chunk));
    child.stderr!.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) => this.handleExit(child, `agy acp failed to start: ${error.message}`));
    child.on("exit", (code, signal) => {
      const tail = this.stderrTail.trim().split("\n").slice(-3).join(" | ");
      this.handleExit(child, `agy acp exited (code=${code ?? ""} signal=${signal ?? ""})${tail ? `: ${tail}` : ""}`);
    });
  }

  private handleExit(child: ChildProcess, reason: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.initializeResult = undefined;
    for (const [id, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pending.delete(id);
    }
    for (const sink of [...this.exitSinks]) sink(reason);
  }

  private rawRequest(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (!this.running) return Promise.reject(new Error("agy acp transport is not running"));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`agy acp ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs) : undefined;
      timer?.unref?.();
      this.pending.set(id, { method, resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private write(message: Record<string, unknown>): void {
    this.child?.stdin?.write(JSON.stringify(message) + "\n");
  }

  private handleStdout(chunk: Buffer): void {
    this.buffer += this.decoder.write(chunk);
    const limit = this.options.maxFrameBytes ?? 32 * 1024 * 1024;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.handleLine(line);
      newline = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > limit) {
      this.buffer = "";
      void this.stop(0);
    }
  }

  private handleLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = objectValue(JSON.parse(line));
    } catch {
      return;
    }
    const method = cleanString(message.method);
    const hasId = message.id !== undefined && message.id !== null;
    if (method && hasId) {
      void this.answerAgentRequest({ id: message.id as number | string, method, params: objectValue(message.params) });
      return;
    }
    if (method) {
      for (const sink of [...this.notificationSinks]) sink({ method, params: objectValue(message.params) });
      return;
    }
    if (!hasId) return;
    const pending = this.pending.get(Number(message.id));
    if (!pending) return;
    this.pending.delete(Number(message.id));
    if (pending.timer) clearTimeout(pending.timer);
    if (message.error !== undefined) {
      const error = objectValue(message.error);
      pending.reject(new AcpRemoteError(pending.method, Number(error.code) || 0, cleanString(error.message) || `agy acp ${pending.method} failed`));
    } else {
      pending.resolve(message.result);
    }
  }

  private async answerAgentRequest(request: AcpAgentRequest): Promise<void> {
    try {
      if (!this.requestHandler) throw new AcpRemoteError(request.method, -32601, `unsupported client method ${request.method}`);
      const result = await this.requestHandler(request);
      this.write({ jsonrpc: "2.0", id: request.id, result: result ?? null });
    } catch (error) {
      const code = error instanceof AcpRemoteError ? error.code : -32603;
      this.write({ jsonrpc: "2.0", id: request.id, error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  }
}
