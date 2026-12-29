import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellQuote } from "./herdrTransport.ts";

export type HookBody = Record<string, any>;

/**
 * 每个终端独立的 hooks，不修改用户或项目 settings.json。
 * hook 命令每次触发都会重新读取 curl.conf，因此服务重启后只要在同一目录重新监听、
 * 原子改写 curl.conf，运行中的 Claude 下一次 hook 即可接回；目录不存在时 curl 失败并拒绝工具。
 */
export class HerdrHooks {
  readonly directory: string;
  readonly settings: string;
  private readonly config: string;
  private server: ReturnType<typeof Bun.serve>;

  constructor(curl: string, sessionId: string, handle: (body: HookBody) => Promise<Record<string, unknown>>, directory?: string, native = false) {
    if (directory) mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.directory = directory ?? mkdtempSync(join(tmpdir(), "xuanwu-herdr-"));
    this.settings = join(this.directory, "settings.json");
    this.config = join(this.directory, "curl.conf");
    const token = crypto.randomUUID();
    this.server = Bun.serve({
      hostname: "127.0.0.1", port: 0, idleTimeout: 0, maxRequestBodySize: 1024 * 1024,
      fetch: async (request) => {
        if (request.method !== "POST" || request.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 403 });
        try {
          const body = await request.json() as HookBody;
          // 子代理有自己的生命周期，不能把其 Stop 当成主会话结束。
          if (body.session_id !== sessionId) return new Response(null, { status: 409 });
          if (body.agent_id && ["SessionStart", "UserPromptSubmit", "MessageDisplay", "Stop", "SessionEnd"].includes(body.hook_event_name)) return Response.json({});
          return Response.json(await handle(body));
        } catch { return new Response(null, { status: 500 }); }
      }
    });
    // 先写临时文件再 rename，避免运行中的 hook 读到半截配置。
    const pending = `${this.config}.${process.pid}.tmp`;
    writeFileSync(pending, `url = "http://127.0.0.1:${this.server.port}/"\nheader = "Authorization: Bearer ${token}"\nheader = "Content-Type: application/json"\n`, { mode: 0o600 });
    renameSync(pending, this.config);
    // curl -q 不读取用户 curlrc；禁用代理。失败返回 2，让 PreToolUse 拒绝执行，
    // 而不是在玄武掉线、审批超时后静默放行。token 仅保存在私有文件中。
    const send = `${shellQuote(curl)} -q --config ${shellQuote(this.config)} --noproxy '*' --silent --show-error --fail`;
    const command = `${send} --max-time 310 --data-binary @- || exit 2`;
    const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "Stop", "SessionEnd"];
    const hooks = Object.fromEntries(events.map(event => [event, [{ hooks: [{ type: "command", command, timeout: 315 }] }]]));
    // 终端等这个回调返回才显示正文。只旁听，不替换内容，掉线也不阻塞原会话。
    if (native) hooks.MessageDisplay = [{ hooks: [{ type: "command", command: `${send} --max-time 1 --data-binary @- || true`, timeout: 2 }] }];
    writeFileSync(this.settings, JSON.stringify({ hooks }), { mode: 0o600 });
  }

  /**
   * 停止监听。detach 时保留 settings 供重启后接回，但删除 curl.conf：
   * 旧端口可能被其他进程占用，不能让它收到带凭据的审批请求；配置缺失时 curl 失败，工具被拒。
   */
  dispose(options: { keepFiles?: boolean } = {}): void {
    this.server.stop(true);
    if (options.keepFiles) rmSync(this.config, { force: true });
    else rmSync(this.directory, { recursive: true, force: true });
  }
}
