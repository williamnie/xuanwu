/** app.v1 里输入框打 @ 能点名的代码 AI，由 appContract.ts 汇总导出。发出去的仍是普通的一句话。 */
import { Type, type Static } from "@sinclair/typebox";

export const AppAgentListSchema = Type.Object({
  agents: Type.Array(Type.Object({
    /** @ 后面写的那个。 */
    id: Type.String({ minLength: 1 }),
    name: Type.String({ minLength: 1 }),
    /** 现在用不了的原因，空就是能用。 */
    problem: Type.Union([Type.String(), Type.Null()])
  }, { additionalProperties: false }))
}, { $id: "app.agent_list.v1", additionalProperties: false });

export type AppAgentList = Static<typeof AppAgentListSchema>;
