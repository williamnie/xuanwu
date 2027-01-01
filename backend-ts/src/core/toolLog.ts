import { AsyncLocalStorage } from "node:async_hooks";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Core } from "./core.ts";
import type { Receipt } from "./journal.ts";
import type { Turn } from "./turn.ts";
import { toolArgs, toolText } from "./toolPrivacy.ts";

export type ToolStatus = "success" | "failed" | "pending" | "running" | "cancelled" | "skipped" | "unknown";
export interface ToolSummary {
  id: number; name: string; at: number; status: ToolStatus; durationMs?: number; legacy?: boolean; job?: string;
}
export interface ToolDetail extends ToolSummary { args: unknown; result?: string; images?: number; receipt?: string; truncated?: boolean }
interface Call {
  id: number; name: string; turn: Turn; start: number; finished?: boolean; bind(id: number): void; skipped?: boolean;
}
type End = { status: ToolStatus; result: string; images?: number; durationMs?: number };
export type ToolAnswer = string | (Pick<Receipt, "text" | "images"> & { ok?: boolean; status?: ToolStatus });

const current = new AsyncLocalStorage<Call>();
/** 只绑定正在调用工具的这一条，不能用相邻时间或动作名称猜。 */
export function granted(turn: Turn, id?: number) {
  const call = current.getStore();
  if (!call || call.turn !== turn || call.finished) return;
  if (id === undefined) call.skipped = true;
  else call.bind(id);
}

/** 看板过期或无需重复提醒时，只有本次 tell_owner 或 ask_owner 记录为跳过。拒绝和异常仍按原样记录。 */
export function skippedReport(turn: Turn) {
  const call = current.getStore();
  if (call?.turn === turn && !call.finished && ["tell_owner", "ask_owner"].includes(call.name)) call.skipped = true;
}

export class ToolLog {
  private readonly pending = new WeakMap<Turn, Map<string, Call>>();
  constructor(private readonly core: Core) {}

  private start(turn: Turn, name: string, args: unknown): Call {
    const { store, journal } = this.core;
    const start = performance.now();
    const text = JSON.stringify(toolArgs(name, args)) ?? "null";
    const id = store.tx(() => {
      const id = journal.add("call", { turn: turn.id, status: name, text });
      store.insert("tool_results", { call_id: id, status: "running", job: turn.job });
      return id;
    });
    // 动作可能等待确认，先绑定再等返回。即使中途重启仍能查到回执。
    return { id, name, turn, start, bind(action) {
      store.run("update tool_results set action_id=? where call_id=?", action, id);
    } };
  }

  /** Pi 也会处理动态搜索、参数校验失败等未进入 execute 的调用。 */
  events(turnOf: () => Turn | undefined): ExtensionFactory {
    return pi => {
      const calls = new Map<string, Call>();
      pi.on("tool_execution_start", event => {
        const turn = turnOf();
        if (!turn || this.core.dead) return;
        const call = this.start(turn, event.toolName, event.args);
        calls.set(event.toolCallId, call);
        this.pending.set(turn, calls);
      });
      pi.on("tool_execution_end", event => {
        const call = calls.get(event.toolCallId);
        calls.delete(event.toolCallId);
        if (!call || call.finished || this.core.dead) return;
        const parts: Array<{ type: string; text?: string }> = event.result?.content ?? [];
        this.finish(call, {
          status: call.turn.void ? "cancelled" : event.isError ? "failed" : "success",
          result: parts.filter(p => p.type === "text").map(p => p.text).join("\n"),
          images: parts.filter(p => p.type === "image").length, durationMs: event.durationMs,
        });
      });
    };
  }

  async run(turn: Turn | undefined, id: string, name: string, args: unknown, work: () => Promise<ToolAnswer>, signal?: AbortSignal): Promise<ToolAnswer> {
    if (!turn || this.core.dead) return work();
    const active = this.pending.get(turn)?.get(id);
    const call = active?.name === name && !active.finished ? active : this.start(turn, name, args);
    try {
      const answer = await current.run(call, work);
      const info = typeof answer === "string" ? { text: answer } : answer;
      this.finish(call, { status: info.status ?? (info.ok === false ? "failed" : call.skipped ? "skipped" : "success"),
        result: info.text, images: info.images?.length });
      return answer;
    } catch (error) {
      this.finish(call, { status: signal?.aborted || turn.void ? "cancelled" : "failed",
        result: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  private finish(call: Call, end: End) {
    const { core } = this;
    if (call.finished || core.dead) return;
    call.finished = true;
    const duration = end.durationMs ?? performance.now() - call.start;
    core.store.run(`update tool_results set status=?, result=?, duration_ms=?, images=? where call_id=?`,
      end.status, toolText(call.name, end.result), Math.max(0, Math.round(duration)), end.images || null, call.id);
    // tell_owner 可能已先写好消息，结束后还需刷新这一条的状态。
    if (call.turn.from !== "owner") core.changed();
  }

  import(id: number, end: End) {
    const { store } = this.core;
    const row = store.get("select status from journal where id=? and kind='call'", id);
    if (!row?.status) return;
    store.run(`insert or ignore into tool_results(call_id,status,result,duration_ms,images) values (?,?,?,?,?)`,
      id, end.status, toolText(row.status, end.result), end.durationMs ?? null, end.images || null);
  }
}
