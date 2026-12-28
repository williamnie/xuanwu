import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { bt } from "../../i18n/text.ts";
import type { ProviderEvent } from "../types.ts";
import { herdrSessionSockets, type ExternalHerdrPane } from "../claude/herdrExternalSessions.ts";
import { herdrRequest, type HerdrRpc } from "../claude/herdrTransport.ts";
import { openersOf } from "../codex/writerLockHolder.ts";

/**
 * 主人自己开着的 agy 窗口。窗口开着的时候，另起一个进程往同一段会话里说话，窗口里看不到，
 * 他接着在窗口里打字，agy 也不记得那句（agy 1.6.4 实测）。所以开着就只能送进那个窗口，送不进去就不送。
 */
export type AgyWindowOptions = {
  /** 谁开着这个文件：null 没人，undefined 看不出来。 */
  openers?: typeof openersOf;
  sockets?: () => Promise<string[]>;
  rpc?: (socket: string) => HerdrRpc;
  pollMs?: number;
};
export type AgyWindow = { open: false } | { open: true; pane?: ExternalHerdrPane };

const TAIL = 256 * 1024;
const folder = (home = homedir()) => join(home, ".gemini", "antigravity-cli");
/** agy 把一段对话存在哪。full 那份没有截短过。 */
export const agyTranscript = (home: string | undefined, id: string) => join(folder(home), "brain", id, ".system_generated/logs/transcript_full.jsonl");

function tail(home: string | undefined, id: string): Array<Record<string, any>> {
  const file = agyTranscript(home, id);
  if (!existsSync(file)) return [];
  const size = statSync(file).size, buffer = Buffer.alloc(Math.min(size, TAIL)), fd = openSync(file, "r");
  try { readSync(fd, buffer, 0, buffer.length, size - buffer.length); } finally { closeSync(fd); }
  return buffer.toString("utf8").split("\n").flatMap(line => { try { return line.startsWith("{") ? [JSON.parse(line)] : []; } catch { return []; } });
}
/** 这段会话上次用的模型。恢复会话时 agy 报的是它自己默认的那个，不能信。 */
export function lastAgyModel(home: string | undefined, id: string): string {
  try { return String(tail(home, id).findLast(row => typeof row.model === "string" && row.model)?.model ?? ""); } catch { return ""; }
}

export async function findAgyWindow(home: string | undefined, id: string, options: AgyWindowOptions = {}): Promise<AgyWindow> {
  // agy 窗口开着一段会话，就一直开着这个文件；`agy acp` 不碰它。
  const pids = await (options.openers ?? openersOf)(join(folder(home), "presence", `${id}.lock`));
  if (!pids?.length) return { open: false };
  // 刚恢复、还没说过话的窗口，herdr 不知道是哪段会话。拿进程号对：正开着这段会话的，就是窗口里那个 agy。
  for (const socket of await (options.sockets?.() ?? herdrSessionSockets(""))) {
    const rpc = rpcOf(options, socket);
    try {
      for (const { agent, pane_id: pane, agent_status } of (await rpc("agent.list", {})).agents as Array<Record<string, any>>) {
        if (agent !== "agy" || typeof pane !== "string") continue;
        const running = (await rpc("pane.process_info", { pane_id: pane })).process_info?.foreground_processes as Array<{ pid: number }> | undefined;
        if (running?.some(one => pids.includes(one.pid))) return { open: true, pane: { socket, pane, busy: !free(agent_status) } };
      }
    } catch { /* 这个 herdr 没在跑，看下一个。 */ }
  }
  return { open: true };
}
const free = (status: unknown) => status === "idle" || status === "done";
const rpcOf = (options: AgyWindowOptions, socket: string): HerdrRpc => options.rpc?.(socket) ?? ((method, params) => herdrRequest(socket, method, params));

/** 把话打进那个窗口，然后守到它答完，把答复带回来。 */
export async function sayInAgyWindow(input: { home?: string; id: string; text: string; pane: ExternalHerdrPane; options: AgyWindowOptions; timeoutMs: number; stopped(): boolean; emit?: (event: ProviderEvent) => void }): Promise<void> {
  const { home, id, text, pane, options, emit } = input, rpc = rpcOf(options, pane.socket);
  const look = async () => {
    const agent = (await rpc("agent.get", { target: pane.pane })).agent;
    if (agent?.agent !== "agy" || agent.agent_session && agent.agent_session.value !== id) throw new Error(bt("b.providers.antigravity.window.moved"));
    return String(agent.agent_status);
  };
  if (!free(await look())) throw new Error(bt("b.providers.antigravity.window.busy"));
  const asked = () => { try { return tail(home, id).findLast(row => row.type === "USER_INPUT"); } catch { return undefined; } };
  const mark = (row?: Record<string, any>) => row ? `${row.step_index}:${row.created_at}` : "";
  const before = mark(asked());
  await rpc("agent.prompt", { target: pane.pane, text });
  const session = { provider: "antigravity" as const, sessionId: id }, base = { provider: "antigravity" as const, session };
  void (async () => {
    const deadline = Date.now() + input.timeoutMs;
    let blocked = false;
    try {
      while (!input.stopped() && Date.now() < deadline) {
        const status = await look();
        if ((status === "blocked") !== blocked) {
          blocked = !blocked;
          emit?.(blocked ? { ...base, type: "text", raw: { method: "herdr/permission_request" }, text: bt("b.providers.claude.herdrProvider.6") } : { ...base, type: "status", raw: { method: "approval/resolved" } });
        }
        // 刚打进去时窗口还显示空着。对话里有了这一句，又空下来，才是答完了。
        if (free(status) && mark(asked()) !== before) {
          const rows = tail(home, id), from = rows.findLastIndex(row => row.type === "USER_INPUT");
          const said = rows.slice(from + 1).filter(row => row.type === "PLANNER_RESPONSE" && String(row.content ?? "").trim()).map(row => String(row.content).trim());
          if (said.length) emit?.({ ...base, type: "text", text: said.join("\n\n") });
          emit?.({ ...base, type: "done" });
          return;
        }
        await Bun.sleep(options.pollMs ?? 1000);
      }
      throw new Error("timeout");
    } catch { emit?.({ ...base, type: "error", error: bt("b.providers.antigravity.window.lost") }); }
  })();
}
