import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { piChatPlaybook, PI_CHAT_PLAYBOOK_TOPICS, type PiChatPlaybookTopic } from "../runtime/chatPlaybooks.ts";

export const PLAYBOOK_READ_TOOL_NAME = "playbook_read";
export const PI_PLAYBOOK_TOOL_NAMES = [PLAYBOOK_READ_TOOL_NAME] as const;

const parameters = Type.Object({
  topic: Type.Union(PI_CHAT_PLAYBOOK_TOPICS.map((topic) => Type.Literal(topic)), {
    description: "Which playbook to read; the system prompt lists when each one applies."
  })
}, { additionalProperties: false });

/** 读对话手册（pi/runtime/chatPlaybooks.ts）。只读、不访问数据库，内容是固定规程。 */
export function createPlaybookTools(): ToolDefinition[] {
  const tool: ToolDefinition<typeof parameters> = {
    name: PLAYBOOK_READ_TOOL_NAME,
    label: "Read playbook",
    description: "Read the detailed procedure for one kind of work (Issue planning, Issue lifecycle, work control, local workspace, skills). Read it before doing that kind of work.",
    parameters,
    async execute(_id, params) {
      const topic = params.topic as PiChatPlaybookTopic;
      if (!PI_CHAT_PLAYBOOK_TOPICS.includes(topic)) throw new Error(`unknown playbook: ${String(params.topic)}`);
      const text = piChatPlaybook(topic);
      return { content: [{ type: "text", text: `Playbook ${topic}:\n${text}` }], details: { topic, chars: text.length } };
    }
  };
  return [tool as unknown as ToolDefinition];
}
