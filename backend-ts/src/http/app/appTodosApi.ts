/**
 * 手机的待办面板（2026-11-23）：开着的和最近关掉的待办，可以完成 / 忽略 / 重新打开。
 *
 * | GET  | /api/app/todos?days=14            | app.todo_list.v1 |
 * | POST | /api/app/todos/:id/complete       | 完成（同网页「完成」） |
 * | POST | /api/app/todos/:id/dismiss        | 忽略 |
 * | POST | /api/app/todos/:id/reopen         | 重新打开，卡片回到动态 |
 *
 * 写操作都发 app.feed_changed，动态里的待办卡随 SSE 出现 / 消失。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { closeTodo, listTodos, reopenTodo, TodoError } from "../../pi/inbox/todos.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";

export function registerAppTodoRoutes(router: Router, db: RunnerDatabase, bus?: Pick<EventBus, "publish">, now?: () => Date): void {
  router.get("/api/app/todos", request => json(listTodos(db, { days: days(request), now: now?.() }), { headers: { "cache-control": "no-store" } }));
  for (const action of ["complete", "dismiss", "reopen"] as const) {
    router.post(`/api/app/todos/:id/${action}`, request => {
      const actor = requireAutonomyUser(request);
      const id = todoId(request);
      try {
        const todo = action === "reopen" ? reopenTodo(db, id, actor, now?.()) : closeTodo(db, id, action === "complete" ? "actioned" : "ignored", actor, now?.());
        bus?.publish({ type: "app.feed_changed" });
        return json(todo);
      } catch (error) {
        if (error instanceof TodoError) throw new HttpError(error.status, error.message);
        throw error;
      }
    });
  }
}

export function days(request: Request): number {
  const value = Number(new URL(request.url).searchParams.get("days") ?? 14);
  return Number.isFinite(value) ? value : 14;
}

export function todoId(request: Request): number {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const id = Number(parts[parts.indexOf("todos") + 1]);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid todo id");
  return id;
}
