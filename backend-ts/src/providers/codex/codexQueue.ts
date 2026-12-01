import { bt } from "../../i18n/text.ts";
/**
 * 官方 `codex queue`（app-server `thread/queue/add`）：把一句话排进已有会话的队列，不需要写锁。
 * 2026-11-30 在 ChatGPT 桌面版 26.1120 + codex 0.172 实测：App 开着、空闲的会话会自动取出并开一轮。
 * 旧的 `~/.codex/ipc/ipc.sock` 桌面 IPC 在这版已不再监听，App 开着时这是唯一不打断、不撞锁的投递方式。
 */
export type CodexCli = { path: string; env: Record<string, string> };
type Run = (cmd: string[], env: Record<string, string>, timeoutMs: number) => Promise<{ code: number | null; out: string; err: string; timedOut: boolean }>;

const run: Run = async (cmd, env, timeoutMs) => {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, ...env } });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill(); }, timeoutMs);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  clearTimeout(timer);
  return { code: timedOut ? null : code, out, err, timedOut };
};

export class CodexQueueError extends Error {
  constructor(message: string, readonly possibleInput: boolean) { super(message); }
}

const supported = new Map<string, Promise<boolean>>();

/** 这个 codex 有没有 `queue` 子命令。按可执行文件缓存，升级 codex 后重启玄武生效。 */
export function codexQueueSupported(cli: CodexCli | undefined, exec: Run = run): Promise<boolean> {
  if (!cli?.path) return Promise.resolve(false);
  let value = supported.get(cli.path);
  if (!value) {
    value = exec([cli.path, "queue", "--help"], cli.env, 10_000)
      .then(result => result.code === 0 && /--thread/.test(result.out) && /--message/.test(result.out))
      .catch(() => false);
    supported.set(cli.path, value);
  }
  return value;
}

export async function codexQueue(cli: CodexCli, input: { sessionId: string; text: string; codexHome?: string }, exec: Run = run): Promise<{ queued_id: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(input.sessionId)) throw new CodexQueueError(bt("b.providers.codex.codexQueue.1"), false);
  const env = input.codexHome ? { ...cli.env, CODEX_HOME: input.codexHome } : cli.env;
  let result;
  try { result = await exec([cli.path, "queue", "--thread", input.sessionId, `--message=${input.text}`], env, 30_000); }
  catch { throw new CodexQueueError(bt("b.providers.codex.codexQueue.2"), false); }
  if (result.timedOut) throw new CodexQueueError(bt("b.providers.codex.codexQueue.3"), true);
  const queued = /Queued message (\S+) for thread/.exec(result.out);
  if (result.code === 0 && queued) return { queued_id: queued[1]! };
  // 用 --message=… 让以 - 开头的内容也不会被当成参数。非零退出且没有入队回执：命令在入队前就失败了（参数、连接、版本不支持）。
  if (result.code !== 0) throw new CodexQueueError(bt("b.providers.codex.codexQueue.5", { value: (result.err || result.out).trim().split("\n").at(-1)?.slice(0, 120) || bt("b.providers.codex.codexQueue.4", { code: result.code }) }), false);
  throw new CodexQueueError(bt("b.providers.codex.codexQueue.6"), true);
}
