/** app.v1 的待办列表（2026-11-23 用户要求：待办能建，也要有地方看），由 appContract.ts 汇总导出。 */
import { Type, type Static } from "@sinclair/typebox";
const isoTime = Type.String({ format: "date-time" });

export const AppTodoSchema = Type.Object({
  id: Type.Integer({ minimum: 1 }),
  title: Type.String({ minLength: 1 }),
  summary: Type.String(),
  status: Type.Union([Type.Literal("open"), Type.Literal("done"), Type.Literal("dismissed")]),
  created_at: isoTime,
  closed_at: Type.Union([isoTime, Type.Null()]),
  /** you：你点的；reply：你回了对方后玄武关的；tell：你跟玄武说办完了；空：来源不明（旧数据）。 */
  closed_by: Type.Union([Type.Literal("you"), Type.Literal("reply"), Type.Literal("tell"), Type.Literal("")]),
  closed_why: Type.String(),
  due_at: Type.String(),
  chat: Type.Union([Type.Object({ id: Type.Integer(), label: Type.String(), source: Type.String() }, { additionalProperties: false }), Type.Null()])
}, { $id: "app.todo.v1", additionalProperties: false });

export const AppTodoListSchema = Type.Object({
  open: Type.Array(AppTodoSchema),
  closed: Type.Array(AppTodoSchema),
  closed_days: Type.Integer({ minimum: 1 })
}, { $id: "app.todo_list.v1", additionalProperties: false });

export type AppTodo = Static<typeof AppTodoSchema>;
export type AppTodoList = Static<typeof AppTodoListSchema>;
