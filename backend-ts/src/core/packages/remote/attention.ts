import { createHash } from "node:crypto";
import { DAY, MINUTE } from "../../clock.ts";
import type { AttentionJudge } from "./attentionModel.ts";

export interface Reply { key: string; at: number; request: string; reply: string }
export type AttentionCache = Record<string, { digest: string; needsOwner: boolean; at: number }>;
interface Task extends Reply {
  digest: string; running?: AbortController;
}
interface Options {
  judge?: AttentionJudge; attentionTimeoutMs?: number; now(): number;
  cache: AttentionCache; changed(): void;
  review?(task: Reply, signal: AbortSignal): boolean | Promise<boolean>;
}
const same = (a: Reply, b: Reply) => a.at === b.at && a.request === b.request && a.reply === b.reply;
const retryDelays = [15_000, MINUTE, 5 * MINUTE];

/** 只有新回复才排队。列表、未读和待办同步读取同一份结果，不能在绘制页面时发模型请求。 */
export function sessionAttention(o: Options) {
  const tasks = new Map<string, Task>();
  // 节点暂时从列表里消失时只留摘要和退避时间，重连不从头再试。
  const retries = new Map<string, { digest: string; failures: number; retry: number; at: number }>();
  let closed = false, active = 0;
  function backoff(task: Task) {
    const prior = retries.get(task.key);
    const failures = prior?.digest === task.digest ? prior.failures + 1 : 1;
    const delay = retryDelays[failures - 1];
    retries.set(task.key, { digest: task.digest, at: task.at, failures, retry: delay === undefined ? Infinity : o.now() + delay });
  }
  function update(replies: Reply[]) {
    if (closed || !o.judge) return;
    for (const [key, row] of retries) if (o.now() - row.at >= DAY) retries.delete(key);
    const current = new Map(replies.filter(row => row.reply.trim()).map(row => [row.key, row]));
    for (const [key, task] of tasks) {
      const next = current.get(key);
      if (next && same(task, next)) continue;
      tasks.delete(key);
      if (!next && task.running) backoff(task);
      task.running?.abort();
    }
    for (const [key, row] of current) {
      if (tasks.has(key)) continue;
      const digest = createHash("sha256").update(JSON.stringify(["review-1", row.at, row.request, row.reply])).digest("hex");
      if (retries.get(key)?.digest !== digest) retries.delete(key);
      tasks.set(key, { ...row, digest });
    }
    pump();
  }

  function get(row: Reply): boolean | undefined {
    if (!o.judge || !row.reply.trim()) return false;
    const task = tasks.get(row.key), saved = o.cache[row.key];
    return task && same(task, row) && saved?.digest === task.digest ? saved.needsOwner : undefined;
  }

  function pump() {
    if (closed || !o.judge) return;
    for (const task of tasks.values()) {
      if (active >= 2) break;
      if (task.running || get(task) !== undefined || (retries.get(task.key)?.retry ?? 0) > o.now() || o.now() - task.at >= DAY) continue;
      void run(task, o.judge);
    }
  }

  async function run(task: Task, judge: AttentionJudge) {
    const controller = task.running = new AbortController(), { signal } = controller;
    active++;
    const timer = setTimeout(() => controller.abort(), o.attentionTimeoutMs ?? 20_000);
    try {
      // 即使某个模型接口没有响应取消，也不能让它一直占着队列。
      const cancelled = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      const candidate = await Promise.race([judge(task.request, task.reply, signal), cancelled]);
      if (signal.aborted || closed || tasks.get(task.key) !== task) return;
      const review = candidate && (o.review?.(task, signal) ?? true);
      const needsOwner = typeof review === "boolean" ? review : await Promise.race([review, cancelled]);
      if (signal.aborted || closed || tasks.get(task.key) !== task || o.now() - task.at >= DAY) return;
      retries.delete(task.key);
      o.cache[task.key] = { digest: task.digest, needsOwner, at: task.at };
      o.changed();
    } catch {
      // 失败时只保留未读。延迟重试，避免每次刷新都重新花费额度。
      if (!closed && tasks.get(task.key) === task) backoff(task);
    } finally {
      clearTimeout(timer);
      task.running = undefined;
      active--;
      pump();
    }
  }
  function close() {
    closed = true;
    for (const task of tasks.values()) task.running?.abort();
    tasks.clear();
  }
  return { update, get, pump, close };
}
